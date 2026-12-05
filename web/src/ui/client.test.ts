// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerDockingClient } from './client';

/** Worker stand-in that answers every request and records what the client posted. */
function stubWorkers(hold = false) {
  const posted: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const open: Array<() => void> = []; // with `hold`, a dock request stays unanswered until released
  let made = 0, inflight = 0, peak = 0;
  class FakeWorker {
    constructor() { made++; }
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror = null;
    postMessage(m: { id: number; kind: string; payload: Record<string, unknown> }) {
      posted.push({ kind: m.kind, payload: m.payload });
      const payload = m.kind === 'prepare' ? { grids: { maps: [] }, ligand: { atoms: [] }, receptor: {} } : {};
      const answer = () => { if (m.kind === 'dock') inflight--; this.onmessage?.({ data: { id: m.id, ok: true, payload } } as MessageEvent); };
      if (m.kind === 'dock') { inflight++; peak = Math.max(peak, inflight); }
      if (hold && m.kind === 'dock') open.push(answer); else queueMicrotask(answer);
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', FakeWorker);
  return Object.assign(posted, { release: () => { while (open.length) open.shift()!(); }, workers: () => made, peak: () => peak });
}
const coarse = (on: boolean) => Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: on }) });
afterEach(() => { vi.unstubAllGlobals(); Reflect.deleteProperty(window, 'matchMedia'); });

const dock = async () => {
  const c = new WorkerDockingClient(), mol = { name: 'x', format: 'pdb', text: '' };
  await c.run(mol, mol, { box: { center: [0, 0, 0], size: [20, 20, 20] }, exhaustiveness: 1, seed: 1, numModes: 1 }, 'wasm-mt', () => {});
  c.dispose();
};

describe('WorkerDockingClient init', () => {
  it('a touch screen asks the dock worker for a 4-thread pool', async () => {
    const posted = stubWorkers(); coarse(true);
    await dock();
    expect(posted.find((p) => p.kind === 'init')!.payload.maxThreads).toBe(4);
  });
  it('a desktop sends no maxThreads at all', async () => {
    const posted = stubWorkers(); coarse(false);
    await dock();
    expect('maxThreads' in posted.find((p) => p.kind === 'init')!.payload).toBe(false);
  });
});

describe('WorkerDockingClient lanes', () => {
  const mol = { name: 'x', format: 'pdb', text: '' }, p = { box: { center: [0, 0, 0] as [number, number, number], size: [20, 20, 20] as [number, number, number] }, exhaustiveness: 1, seed: 1, numModes: 1 };
  const tick = () => new Promise<void>((r) => setTimeout(r, 5));

  it('a GPU search and a CPU search run at the same time, each on its own worker', async () => {
    const w = stubWorkers(true); coarse(false);
    const c = new WorkerDockingClient();
    const a = c.run(mol, mol, p, 'webgpu', () => {}), b = c.run(mol, mol, p, 'wasm-mt', () => {});
    await vi.waitFor(() => expect(w.peak()).toBe(2)); // both dock requests are in flight together
    expect(w.workers()).toBe(3); // prepare + one dock worker per kind
    w.release(); await Promise.all([a, b]); c.dispose();
  });

  it('two searches of the same kind take turns', async () => {
    const w = stubWorkers(true); coarse(false);
    const c = new WorkerDockingClient();
    const a = c.run(mol, mol, p, 'wasm-mt', () => {}), b = c.run(mol, mol, p, 'wasm-mt', () => {});
    await tick(); await tick();
    expect(w.peak()).toBe(1);
    w.release(); await tick(); w.release(); await Promise.all([a, b]); c.dispose();
    expect(w.peak()).toBe(1);
  });

  it('CPU searches on different slots run at the same time, and cancel stops only its slot', async () => {
    const w = stubWorkers(true); coarse(false);
    const c = new WorkerDockingClient();
    const a = c.run(mol, mol, p, 'wasm-mt', () => {}), b = c.run(mol, mol, { ...p, cpuSlot: 1 }, 'wasm-mt', () => {});
    await vi.waitFor(() => expect(w.peak()).toBe(2));
    expect(w.filter((x) => x.kind === 'dock').every((x) => !('cpuSlot' in x.payload))).toBe(true); // the slot never reaches the engine
    c.cancel('wasm-mt', 1);
    await expect(b).rejects.toThrow('cancelled');
    w.release(); await a; c.dispose(); // slot 0 finished untouched
  });

  it('the CPU cap reaches the worker, and the smaller of it and the phone cap wins', async () => {
    const posted = stubWorkers(); coarse(false);
    const c = new WorkerDockingClient();
    await c.run(mol, mol, { ...p, cpuThreads: 6 }, 'wasm-mt', () => {});
    await c.run(mol, mol, { ...p, cpuThreads: 6 }, 'wasm-mt', () => {}); // same cap: no new worker
    expect(posted.filter((q) => q.kind === 'init').map((q) => q.payload.maxThreads)).toEqual([6]);
    coarse(true);
    await c.run(mol, mol, { ...p, cpuThreads: 6 }, 'wasm-mt', () => {});
    expect(posted.filter((q) => q.kind === 'init').map((q) => q.payload.maxThreads)).toEqual([6, 4]);
    c.dispose();
  });
});

describe('WorkerDockingClient dispose', () => {
  it('rejects a search in flight instead of leaving it pending forever', async () => {
    stubWorkers(true); coarse(false);
    const c = new WorkerDockingClient(), mol = { name: 'x', format: 'pdb', text: '' };
    const r = c.run(mol, mol, { box: { center: [0, 0, 0], size: [20, 20, 20] }, exhaustiveness: 1, seed: 1, numModes: 1 }, 'wasm-mt', () => {});
    const out = expect(r).rejects.toThrow('disposed');
    await new Promise<void>((ok) => setTimeout(ok, 5)); // prepare + init answered, dock held
    c.dispose();
    await out;
  });
});

describe('WorkerDockingClient idle watchdog', () => {
  const mol = { name: 'x', format: 'pdb', text: '' }, p = { box: { center: [0, 0, 0] as [number, number, number], size: [20, 20, 20] as [number, number, number] }, exhaustiveness: 1, seed: 1, numModes: 1 };
  const LIMIT = 300_000;
  /** Workers answer everything, except the first dock worker, which swallows its dock request and never says anything. */
  function silentFirstDock() {
    const docks: Array<{ terminated: boolean; dockId: number; send(payload: unknown): void; fail(error: string): void; init: number }> = [];
    class FakeWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror = null;
      terminated = false; dockId = 0; init = 0;
      private isDock: boolean;
      constructor(url: URL) { this.isDock = String(url).includes('dock.worker'); if (this.isDock) docks.push(this); }
      send(payload: unknown) { this.onmessage?.({ data: { id: this.dockId, ok: true, payload } } as MessageEvent); }
      fail(error: string) { this.onmessage?.({ data: { id: this.dockId, ok: false, error } } as MessageEvent); }
      postMessage(m: { id: number; kind: string }) {
        if (m.kind === 'dock' && this === docks[0]) { this.dockId = m.id; return; }
        if (m.kind === 'init') this.init++;
        const payload = m.kind === 'prepare' ? { grids: { maps: [] }, ligand: { atoms: [] }, receptor: {} } : {};
        queueMicrotask(() => this.onmessage?.({ data: { id: m.id, ok: true, payload } } as MessageEvent));
      }
      terminate() { this.terminated = true; }
    }
    vi.stubGlobal('Worker', FakeWorker);
    return docks;
  }
  const setup = () => { vi.useFakeTimers(); coarse(false); return silentFirstDock(); };
  afterEach(() => { vi.useRealTimers(); });

  it('silence past the limit rejects the call and terminates the worker', async () => {
    const docks = setup(), c = new WorkerDockingClient();
    const r = c.run(mol, mol, p, 'wasm-mt', () => {}), out = expect(r).rejects.toThrow(/dock worker silent/);
    await vi.advanceTimersByTimeAsync(LIMIT - 1000);
    expect(docks[0].terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    await out;
    expect(docks[0].terminated).toBe(true);
    c.dispose();
  });

  it('periodic progress keeps a long call alive past the limit', async () => {
    const docks = setup(), c = new WorkerDockingClient(), seen: number[] = [];
    const r = c.run(mol, mol, p, 'wasm-mt', (f, s) => { if (s === 'docking') seen.push(f); });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 1; i <= 4; i++) { await vi.advanceTimersByTimeAsync(LIMIT - 1000); docks[0].send({ progress: i / 5 }); }
    expect(docks[0].terminated).toBe(false);
    docks[0].send({ poses: [] });
    await expect(r).resolves.toBeDefined();
    expect(seen).toEqual([0.2, 0.4, 0.6, 0.8]);
    c.dispose();
  });

  it('a late reply after rejection is ignored', async () => {
    const docks = setup(), c = new WorkerDockingClient(), seen: number[] = [];
    const r = c.run(mol, mol, p, 'wasm-mt', (f, s) => { if (s === 'docking') seen.push(f); }), out = expect(r).rejects.toThrow(/silent/);
    await vi.advanceTimersByTimeAsync(LIMIT + 1);
    await out;
    docks[0].send({ progress: 0.5 });
    docks[0].send({ poses: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([]);
    await expect(r).rejects.toThrow(/silent/); // still the rejection
    c.dispose();
  });

  it('dispose() leaves no timer behind', async () => {
    setup();
    const c = new WorkerDockingClient();
    const r = c.run(mol, mol, p, 'wasm-mt', () => {}); r.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    c.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('after a watchdog rejection the next call on the same client gets a fresh, re-initialised worker', async () => {
    const docks = setup(), c = new WorkerDockingClient();
    const r1 = c.run(mol, mol, p, 'wasm-mt', () => {}), out = expect(r1).rejects.toThrow(/silent/);
    await vi.advanceTimersByTimeAsync(LIMIT + 1);
    await out;
    await expect(c.run(mol, mol, p, 'wasm-mt', () => {})).resolves.toBeDefined();
    expect(docks).toHaveLength(2);
    expect(docks[1].init).toBe(1);
    c.dispose();
  });

  it('wasm-st stays alive past 5 minutes of silence and is rejected past 30 minutes', async () => {
    const docks = setup(), c = new WorkerDockingClient();
    const r = c.run(mol, mol, p, 'wasm-st', () => {}), out = expect(r).rejects.toThrow(/silent for 1800 s/);
    await vi.advanceTimersByTimeAsync(LIMIT * 2);
    expect(docks[0].terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(30 * 60_000 - LIMIT * 2 + 1);
    await out;
    expect(docks[0].terminated).toBe(true);
    c.dispose();
  });

  it('a dock that fails with an error reply drops the worker; the next call builds and initialises a new one', async () => {
    const docks = setup(), c = new WorkerDockingClient();
    const r = c.run(mol, mol, p, 'wasm-mt', () => {}), out = expect(r).rejects.toThrow(/boom/);
    await vi.advanceTimersByTimeAsync(0);
    docks[0].fail('boom');
    await out;
    expect(docks[0].terminated).toBe(true);
    await expect(c.run(mol, mol, p, 'wasm-mt', () => {})).resolves.toBeDefined();
    expect(docks).toHaveLength(2);
    expect(docks[1].init).toBe(1);
    c.dispose();
  });
});
