import { afterEach, describe, expect, it } from 'vitest';
import { prepareAll, RECYCLE_AFTER, setWorkerFactory } from './api';
import type { LigandJob, LigandPrep, PrepRequest } from './types';

type Listener = (e: unknown) => void;
class FakeWorker {
  static made: FakeWorker[] = [];
  terminated = false;
  handled = 0;
  private ls = new Set<Listener>(); // message listeners only
  constructor() { FakeWorker.made.push(this); }
  addEventListener(t: string, l: Listener) { if (t === 'message') this.ls.add(l); }
  removeEventListener(_t: string, l: Listener) { this.ls.delete(l); }
  terminate() { this.terminated = true; }
  postMessage(m: { id: number; payload: PrepRequest }) {
    this.handled += m.payload.ligands.length;
    const ligands: LigandPrep[] = m.payload.ligands.map((j) => ({ name: j.name, smiles: j.smiles, ok: true, atoms: 1, hydrogens: 0, charge: 0, gen3d: true }));
    const reply = { id: m.id, ok: true, payload: { receptor: { text: m.payload.receptor.text, format: m.payload.receptor.format, hydrogens: 0, added: 0 }, ligands } };
    setTimeout(() => this.ls.forEach((l) => l({ data: reply })), 0);
  }
}
const jobs = (n: number): LigandJob[] => Array.from({ length: n }, (_, i) => ({ name: `l${i}`, smiles: 'C', text: 'C', format: 'smi' as const }));
const req = (n: number): PrepRequest => ({ receptor: { text: 'R', format: 'pdb' }, ligands: jobs(n) });

afterEach(() => { setWorkerFactory(null); FakeWorker.made = []; });

describe('tools worker recycling', () => {
  it('replaces the worker every RECYCLE_AFTER ligands and keeps every result in order', async () => {
    setWorkerFactory(() => new FakeWorker() as unknown as Worker);
    const r = await prepareAll(req(2 * RECYCLE_AFTER + 1));
    expect(r.ligands.map((l) => l.name)).toEqual(jobs(2 * RECYCLE_AFTER + 1).map((j) => j.name));
    expect(r.receptor.text).toBe('R'); // first batch carries the receptor
    expect(FakeWorker.made.length).toBe(3);
    expect(FakeWorker.made.map((w) => w.handled)).toEqual([RECYCLE_AFTER, RECYCLE_AFTER, 1]);
    expect(FakeWorker.made.slice(0, 2).every((w) => w.terminated)).toBe(true);
  });
  it('does not terminate a retired worker while a call is in flight', async () => {
    setWorkerFactory(() => new FakeWorker() as unknown as Worker);
    const a = prepareAll(req(RECYCLE_AFTER)); // fills worker 0
    const b = prepareAll(req(1)); // concurrent: same worker, still busy
    const c = prepareAll(req(1)); // worker 0 is full -> retired, worker 1 created
    expect(FakeWorker.made.length).toBe(2);
    expect(FakeWorker.made[0].terminated).toBe(false);
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect([ra.ligands.length, rb.ligands.length, rc.ligands.length]).toEqual([RECYCLE_AFTER, 1, 1]);
    expect(FakeWorker.made[0].terminated).toBe(true);
  });
});
