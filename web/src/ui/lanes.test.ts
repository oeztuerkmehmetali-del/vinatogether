import { describe, expect, it, vi } from 'vitest';
import { cpuWidth, runLanes, splitLanes } from './lanes';

const ids = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('lanes', () => {
  it('deals the ligands evenly through the list', () => {
    expect(splitLanes(ids(10), 30)).toEqual({ gpu: [3, 6, 9], cpu: [0, 1, 2, 4, 5, 7, 8] });
    expect(splitLanes(ids(4), 50)).toEqual({ gpu: [1, 3], cpu: [0, 2] });
    expect(splitLanes(ids(4), 100).cpu).toEqual([]);
    expect(splitLanes(ids(4), 0).gpu).toEqual([]);
  });

  it('both lanes work at the same time, and a lane that runs dry takes over from the other', async () => {
    const log: string[] = [], gate = new Map<string, () => void>();
    const flush = async () => { for (let k = 0; k < 20; k++) await Promise.resolve(); };
    const done = runLanes(ids(4), 50, (i, lane, _n, rescue) => { log.push(`${lane}${i}${rescue ? '!' : ''}`); return new Promise<void>((r) => gate.set(`${lane}${i}`, r)); });
    await flush();
    expect(log).toEqual(['gpu1', 'cpu0']); // one ligand on each lane, both waiting
    gate.get('gpu1')!(); await flush();
    expect(log).toEqual(['gpu1', 'cpu0', 'gpu3']); // the GPU lane goes on with its own second ligand
    gate.get('gpu3')!(); await flush();
    expect(log).toEqual(['gpu1', 'cpu0', 'gpu3', 'gpu2']); // nothing of its own left: the GPU takes the CPU lane's last ligand
    gate.get('cpu0')!(); await flush();
    expect(log).toEqual(['gpu1', 'cpu0', 'gpu3', 'gpu2', 'cpu2!']); // the CPU is idle and the GPU still holds a ligand: the CPU docks it too, once
    gate.get('cpu2')!(); gate.get('gpu2')!(); await done;
    expect(log).toHaveLength(5);
    void runLanes([], 50, async () => {}); // nothing left: both lanes return at once
  });

  it('the CPU docks as many ligands at once as the device holds, each on its own slot', async () => {
    expect(cpuWidth(24, 8, 8)).toBe(3);  // 24 cores, 8 threads per search
    expect(cpuWidth(12, 8)).toBe(2);     // 6 threads each beats 4 idle cores
    expect(cpuWidth(4, 8, 8)).toBe(1);
    expect(cpuWidth(24, 8, 4)).toBe(3);  // 4 GB allows up to four at once, the cores set three
    expect(cpuWidth(24, 8, 2)).toBe(2);  // held by the memory reported
    expect(cpuWidth(8, 4, 8)).toBe(2);   // a phone: four threads per search, so two searches fill eight cores
    expect(cpuWidth(8, 8, 0.5)).toBe(1);
    expect(cpuWidth(64, 1, 8)).toBe(8);  // single-thread engine: one search per core, held by the memory reported
    const live = new Set<number>(), slots = new Set<number>(), seen: number[] = [];
    let peak = 0;
    await runLanes(ids(7), 0, async (i, lane, _n, _r, slot) => {
      expect(lane).toBe('cpu'); expect(live.has(slot!)).toBe(false); // a slot holds one search at a time
      live.add(slot!); slots.add(slot!); peak = Math.max(peak, live.size); seen.push(i);
      await new Promise((r) => setTimeout(r, 1));
      live.delete(slot!);
    }, undefined, 3);
    expect(peak).toBe(3);
    expect([...slots].sort()).toEqual([0, 1, 2]);
    expect(seen.sort((a, b) => a - b)).toEqual(ids(7)); // every ligand once
  });

  it('at 0 or 100 percent only one lane runs, in order', async () => {
    const seen: Array<[string, number]> = [];
    await runLanes(ids(3), 100, async (i, lane) => { seen.push([lane, i]); });
    expect(seen).toEqual([['gpu', 0], ['gpu', 1], ['gpu', 2]]);
    seen.length = 0;
    await runLanes(ids(3), 0, async (i, lane) => { seen.push([lane, i]); });
    expect(seen).toEqual([['cpu', 0], ['cpu', 1], ['cpu', 2]]);
  });

  it('a ligand stuck on the GPU goes to the CPU ahead of the CPU list, once; the limit is per ligand', async () => {
    vi.useFakeTimers();
    try {
      const log: string[] = [], gate = new Map<string, () => void>();
      const work = (i: number, lane: string, _n: number, rescue?: string) => { log.push(`${lane}${i}${rescue === 'stuck' ? '!' : ''}`); return new Promise<void>((r) => gate.set(`${lane}${i}`, r)); };
      const two = runLanes(ids(6), 50, work, (i) => (i === 1 ? 20000 : 1e9)); // gpu 1,3,5  cpu 0,2,4
      await vi.advanceTimersByTimeAsync(21000);
      gate.get('cpu0')!(); await vi.advanceTimersByTimeAsync(0);
      expect(log).toEqual(['gpu1', 'cpu0', 'cpu1!']); // not cpu2: the stuck one first
      gate.get('cpu1')!(); gate.get('gpu1')!(); await vi.advanceTimersByTimeAsync(0);
      expect(log.slice(3)).toEqual(['cpu2', 'gpu3']); // both lanes go on; ligand 1 is not rescued twice
      for (const k of ['cpu2', 'gpu3']) gate.get(k)!();
      await vi.advanceTimersByTimeAsync(0);
      for (const k of ['gpu5', 'cpu4']) gate.get(k)!(); // GPU first: an idle CPU would otherwise take ligand 5 as well
      await two;
    } finally { vi.useRealTimers(); }
  });

  it('a lane that fails reports the error after the other lane has finished', async () => {
    let finished = false;
    const p = runLanes(ids(2), 50, async (i) => { if (i === 1) throw new Error('engine exploded'); await Promise.resolve(); finished = true; });
    await expect(p).rejects.toThrow('engine exploded');
    expect(finished).toBe(true);
  });
});
