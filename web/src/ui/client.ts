import { isCoarse } from './keepalive';
import type { Backend, DockRequest, DockResult, GridSet, Ligand, ReceptorAtoms, WorkerReply, WorkerRequest } from '../core/types';

export interface MolInput { name: string; format: string; text: string; puckers?: string[] }
export type Box = DockRequest['box'];

/** prep.worker: kind 'prepare'. Receptor+ligand text -> grid maps + parsed ligand. */
export interface PrepRequest { receptor: MolInput; ligand: MolInput; box: Box; spacing?: number }
export interface PrepResult { grids: GridSet; ligand: Ligand; receptor: ReceptorAtoms }
/** dock.worker: kind 'init' selects the engine, kind 'dock' runs it. Progress is a reply with payload {progress}. */
export interface InitRequest { backend: Backend; receptor?: ReceptorAtoms; maxThreads?: number }
export interface Progress { progress: number }

/** `cpuThreads` caps the WebAssembly thread pool (the CPU's share of the cores when the GPU works alongside or several ligands dock at once);
 *  `cpuSlot` names the CPU worker (0 by default): searches on different slots run at the same time. Neither is part of the docking request. */
export interface DockParams { box: Box; exhaustiveness: number; seed: number; numModes: number; quickShare?: number; wideMode?: boolean; spacing?: number; cpuThreads?: number; cpuSlot?: number }
export interface DockOutcome { result: DockResult; ligand: Ligand }

export interface DockingClient {
  run(receptor: MolInput, ligand: MolInput, p: DockParams, backend: Backend, onProgress: (frac: number, stage: string) => void): Promise<DockOutcome>;
  /** Stops the search running on this engine's hardware, for the CPU on worker `cpuSlot` (its run() rejects); the next run() there starts a fresh worker. */
  cancel?(backend: Backend, cpuSlot?: number): void;
  dispose(): void;
}

export const PHONE_THREADS = 4;
// Idle watchdog: a call is failed only after this long with NO message from its worker (progress counts), so a slow healthy dock is never cut.
// init: engine load/compile/shader build posts nothing, healthy ones finish well inside a minute.
const INIT_SILENCE_MS = 60_000;
// dock on webgpu/webgl/wasm-mt: these post every dispatch/slice (~100 ms) or every 40 ms, so 5 minutes of silence means a dead worker.
const DOCK_SILENCE_MS = 300_000;
// wasm-st dock (one chain = one uninterruptible wasm call, a message only between chains) and prepare (one synchronous call per ligand, no
// messages): healthy silence grows with ligand/receptor size and device speed, and wasm-st is the last ladder step, so this only stops a forever hang.
const SLOW_SILENCE_MS = 30 * 60_000;

interface Pending { ok: (v: unknown) => void; err: (e: Error) => void; progress?: (f: number) => void; ms: number; kind: string; timer?: number }

class Rpc {
  private n = 0;
  private pending = new Map<number, Pending>();
  /** set once the worker errored, went silent or was terminated: the owner must build a fresh Rpc before the next call */
  dead = false;
  constructor(private w: Worker) {
    w.onmessage = (ev: MessageEvent<WorkerReply>) => {
      if (this.dead) return;
      for (const q of this.pending.values()) this.arm(q); // any message proves the worker is alive
      const r = ev.data, p = this.pending.get(r.id);
      if (!p) return;
      const pr = r.payload as Partial<Progress> | undefined;
      if (r.ok && pr && typeof pr.progress === 'number') return p.progress?.(pr.progress);
      this.pending.delete(r.id);
      window.clearTimeout(p.timer);
      if (r.ok) p.ok(r.payload); else p.err(new Error(r.error ?? 'worker error'));
    };
    w.onerror = (e) => this.fail(new Error(e.message));
  }
  private arm(p: Pending) {
    window.clearTimeout(p.timer);
    p.timer = window.setTimeout(() => this.fail(new Error(`${p.kind} worker silent for ${p.ms / 1000} s`)), p.ms);
  }
  private fail(e: Error) { this.terminate(e); }
  call<T>(kind: string, payload: unknown, transfer: Transferable[] = [], progress?: (f: number) => void, silenceMs = DOCK_SILENCE_MS): Promise<T> {
    const id = ++this.n;
    const msg: WorkerRequest = { id, kind, payload };
    return new Promise<T>((ok, err) => {
      const p: Pending = { ok: ok as (v: unknown) => void, err, progress, kind, ms: silenceMs };
      this.pending.set(id, p);
      this.arm(p);
      this.w.postMessage(msg, transfer);
    });
  }
  /** Kill the worker and reject every pending call (a late reply is ignored; the next call needs a fresh worker). */
  terminate(e = new Error('disposed')) {
    this.dead = true;
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const p of all) window.clearTimeout(p.timer);
    this.w.terminate();
    for (const p of all) p.err(e);
  }
}

const newPrep = () => new Rpc(new Worker(new URL('../workers/prep.worker.ts', import.meta.url), { type: 'module' }));

export class WorkerDockingClient implements DockingClient {
  private prep = newPrep();
  // one dock worker for the GPU and one per CPU slot, so a GPU search and several CPU searches can run at the same time
  private docks: Record<string, { rpc: Rpc; backend: Backend; threads?: number } | null> = {};
  private tail: Record<string, Promise<unknown>> = {};
  private gen: Record<string, number> = {}; // bumped by cancel(): a run() that has not reached its worker yet stops too

  /** One search at a time per worker (the engine in a dock worker holds one job); different workers do not wait for each other. */
  private inLane<T>(lane: string, job: () => Promise<T>): Promise<T> {
    const r = (this.tail[lane] ?? Promise.resolve()).then(job);
    this.tail[lane] = r.catch(() => {});
    return r;
  }

  async run(receptor: MolInput, ligand: MolInput, p: DockParams, backend: Backend, onProgress: (f: number, s: string) => void): Promise<DockOutcome> {
    onProgress(0, 'preparing grids');
    if (this.prep.dead) this.prep = newPrep();
    const { cpuThreads, cpuSlot, spacing, ...dp } = p, kind = laneOf(backend), lane = slotOf(backend, cpuSlot), gen = this.gen[lane];
    const prep = await this.prep.call<PrepResult>('prepare', { receptor, ligand, box: p.box, ...(spacing !== undefined && { spacing }) } satisfies PrepRequest, [], undefined, SLOW_SILENCE_MS);
    // phones: a small thread pool (a worker cannot read matchMedia); desktop sends nothing unless the CPU only gets part of the cores
    const threads = kind === 'cpu' ? [isCoarse() ? PHONE_THREADS : undefined, cpuThreads].reduce((a, b) => (a === undefined ? b : b === undefined ? a : Math.min(a, b))) : undefined;
    const result = await this.inLane(lane, async () => {
      if (gen !== this.gen[lane]) throw new Error('cancelled');
      let d = this.docks[lane];
      const fresh = !d || d.rpc.dead || d.backend !== backend || d.threads !== threads;
      if (fresh) {
        d?.rpc.terminate();
        d = this.docks[lane] = { rpc: new Rpc(new Worker(new URL('../workers/dock.worker.ts', import.meta.url), { type: 'module' })), backend, threads };
      }
      const cur = d!;
      try {
        if (fresh) await cur.rpc.call('init', { backend, receptor: prep.receptor, ...(threads !== undefined && { maxThreads: threads }) } satisfies InitRequest, [], undefined, INIT_SILENCE_MS);
        const req: DockRequest = { grids: prep.grids, ligand: prep.ligand, receptor: prep.receptor, ...dp };
        const transfer = prep.grids.maps.map((m) => m.buffer);
        return await cur.rpc.call<DockResult>('dock', req, transfer, (f) => onProgress(f, 'docking'), backend === 'wasm-st' ? SLOW_SILENCE_MS : DOCK_SILENCE_MS);
      } catch (e) {
        // a failed init leaves an uninitialised engine and a failed dock an unknown one: drop the worker so the next ligand gets a fresh, initialised one
        cur.rpc.terminate();
        if (this.docks[lane] === cur) this.docks[lane] = null;
        throw e;
      }
    });
    return { result, ligand: prep.ligand };
  }

  cancel(backend: Backend, cpuSlot?: number) { const lane = slotOf(backend, cpuSlot); this.gen[lane] = (this.gen[lane] ?? 0) + 1; this.docks[lane]?.rpc.terminate(new Error('cancelled')); this.docks[lane] = null; }

  dispose() { this.prep.terminate(); for (const d of Object.values(this.docks)) d?.rpc.terminate(); }
}

const laneOf = (b: Backend): 'gpu' | 'cpu' => (b === 'webgpu' || b === 'webgl' ? 'gpu' : 'cpu');
const slotOf = (b: Backend, cpuSlot = 0): string => (laneOf(b) === 'gpu' ? 'gpu' : `cpu${cpuSlot}`);
