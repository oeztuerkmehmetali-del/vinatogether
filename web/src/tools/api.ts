// Main-thread client for tools.worker.ts. All compute runs in the worker.
import type { WorkerReply } from '../core/types';
import type { DetectOptions, Pocket, PrepRequest, PrepResult, ReceptorFormat } from './types';

export type { DetectOptions, Pocket, PrepResult, ReceptorFormat };
export type OnProgress = (frac: number, stage: string) => void;

/** Open Babel/reduce instances are never freed inside a worker, so the worker is replaced after this many ligands. */
export const RECYCLE_AFTER = 50;
export const DEFAULT_WORKER_TIMEOUT_MS = 60_000;

export class WorkerTimeoutError extends Error {
  constructor(message: string) { super(message); this.name = 'WorkerTimeoutError'; }
}

interface Slot { w: Worker; used: number; busy: number; retired: boolean }
let slot: Slot | null = null;
let seq = 0;
let workerTimeoutMs = DEFAULT_WORKER_TIMEOUT_MS;
let make = (): Worker => new Worker(new URL('../workers/tools.worker.ts', import.meta.url), { type: 'module' });

/** Test hook: replace the worker factory (null restores the real one) and drop the current worker. */
export function setWorkerFactory(f: (() => Worker) | null): void {
  slot?.w.terminate();
  slot = null;
  make = f ?? (() => new Worker(new URL('../workers/tools.worker.ts', import.meta.url), { type: 'module' }));
}

/** Test hook: configure idle watchdog timeout (0 restores DEFAULT_WORKER_TIMEOUT_MS). */
export function setWorkerTimeout(ms: number): void {
  workerTimeoutMs = ms > 0 ? ms : DEFAULT_WORKER_TIMEOUT_MS;
}

/** `cost` = ligands this call prepares; a full worker is retired and ends once its in-flight calls finish. */
function call<T>(kind: string, payload: unknown, onProgress?: OnProgress, cost = 0): Promise<T> {
  if (slot && slot.used >= RECYCLE_AFTER) { slot.retired = true; if (!slot.busy) slot.w.terminate(); slot = null; }
  const s = (slot ??= { w: make(), used: 0, busy: 0, retired: false });
  const w = s.w, id = ++seq;
  s.used += cost; s.busy++;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr);
      if (--s.busy === 0 && s.retired) w.terminate();
    };
    const armWatchdog = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        if (settled) return;
        s.retired = true;
        if (slot === s) slot = null;
        done();
        w.terminate();
        reject(new WorkerTimeoutError(`${kind} timed out after ${Math.max(1, Math.round(workerTimeoutMs / 1000))}s`));
      }, workerTimeoutMs);
    };
    const onMsg = (e: MessageEvent<WorkerReply>) => {
      if (e.data.id !== id) return;
      const r = e.data;
      if (!r.ok) { done(); reject(new Error(r.error)); return; }
      const pl = r.payload as { progress?: number; stage?: string } | null;
      if (pl && typeof pl === 'object' && !Array.isArray(pl) && 'progress' in pl) {
        armWatchdog();
        onProgress?.(pl.progress!, pl.stage ?? '');
      } else { done(); resolve(r.payload as T); }
    };
    const onErr = (e: ErrorEvent) => {
      s.retired = true;
      if (slot === s) slot = null;
      done();
      w.terminate();
      reject(new Error(e.message || 'tools worker failed to load or crashed (see console)'));
    };
    w.addEventListener('message', onMsg); w.addEventListener('error', onErr);
    armWatchdog();
    w.postMessage({ id, kind, payload });
  });
}

/** Adds hydrogens (reduce, Wasm). Returns PDB text. */
export const addHydrogens = (text: string, format: ReceptorFormat, onProgress?: OnProgress) =>
  call<string>('addHydrogens', { text, format }, onProgress);

/** Detects pockets (fpocket, Wasm), best first, each with a suggested docking box. */
export const detectPockets = (text: string, format: ReceptorFormat, opts?: DetectOptions, onProgress?: OnProgress) =>
  call<Pocket[]>('detectPockets', { text, format, opts }, onProgress);

/**
 * Prepare (pH 7.4): receptor hydrogens (reduce) + every ligand protonated and in 3D (Open Babel).
 * Ligands go in batches of RECYCLE_AFTER, one worker each, so memory stays bounded for large libraries.
 * If a multi-ligand batch hangs on a pathological molecule, it isolates ligands individually so valid ones still succeed.
 */
export async function prepareAll(req: PrepRequest, onProgress?: OnProgress): Promise<PrepResult> {
  const n = req.ligands.length;
  const rest = { ph: req.ph, phWindow: req.phWindow };
  let out: PrepResult | undefined;
  for (let i = 0; i === 0 || i < n; i += RECYCLE_AFTER) {
    const ligands = req.ligands.slice(i, i + RECYCLE_AFTER);
    // later batches skip reduce: an empty pdbqt receptor passes through untouched
    const receptor = out ? { text: '', format: 'pdbqt' as const } : req.receptor;
    try {
      const part = await call<PrepResult>('prepare', { ...rest, receptor, ligands }, onProgress && ((f, st) => onProgress((i + f * ligands.length) / Math.max(n, 1), st)), ligands.length);
      if (out) out.ligands.push(...part.ligands); else out = part;
    } catch (err) {
      if (!(err instanceof WorkerTimeoutError) || ligands.length <= 1) throw err;
      if (!out) out = await call<PrepResult>('prepare', { ...rest, receptor, ligands: [] }, undefined, 0);
      for (const [k, job] of ligands.entries()) {
        onProgress?.((i + k) / Math.max(n, 1), `isolating ligand ${i + k + 1} of ${n}: ${job.name}`);
        try {
          const single = await call<PrepResult>('prepare', { ...rest, receptor: { text: '', format: 'pdbqt' }, ligands: [job] }, undefined, 1);
          out.ligands.push(...single.ligands);
        } catch (e) {
          out.ligands.push({ name: job.name, smiles: job.smiles, atoms: 0, hydrogens: 0, charge: 0, gen3d: false, ok: false, error: e instanceof Error ? e.message : String(e) });
        }
      }
    }
  }
  return out!;
}
