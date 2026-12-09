export type Lane = 'gpu' | 'cpu';

/** Ligands are dealt out so that `gpuShare` percent of them (rounded evenly through the list) start on the GPU lane, the rest on the CPU lane. */
export function splitLanes<T>(items: T[], gpuShare: number): Record<Lane, T[]> {
  const g = Math.min(100, Math.max(0, gpuShare)) / 100, out: Record<Lane, T[]> = { gpu: [], cpu: [] };
  items.forEach((it, i) => (Math.floor((i + 1) * g + 1e-9) > Math.floor(i * g + 1e-9) ? out.gpu : out.cpu).push(it));
  return out;
}

/** Ligands the CPU docks at once: the cores divided by the threads one search uses (`perDock`), at most one per GB of reported memory. */
export function cpuWidth(cores: number, perDock: number, memGB?: number): number {
  // shortcut: browsers report at most 8 GB (or nothing), so this stops at 8 at once; ask the engine for its real heap use if bigger machines need more
  return Math.max(1, Math.min(Math.round(cores / Math.max(1, perDock)), memGB ?? 8));
}

/**
 * Runs `work` on a GPU lane and a CPU lane at the same time. Each lane takes its own share first; a lane that runs dry takes
 * ligands from the end of the other lane's list, so neither side idles while work is left. At 0 or 100 percent only one lane runs.
 * `work` must not throw (record the failure on the item); a throw stops that lane only after the other lane has finished.
 * `stuckMs` (ms a ligand may stay on the GPU) turns on the stuck rule in hybrid runs (0 < gpuShare < 100): a ligand held longer goes
 * to the CPU (`rescue` = 'stuck'), ahead of the CPU's own list; `work` then stops the GPU search so the GPU moves on to its next ligand.
 * `rescue` = 'idle': the CPU ran out of work and docks the GPU's current ligand alongside it; `work` keeps the first result.
 * `cpuJobs` CPU lanes work side by side; `work` gets the number of its CPU lane as `slot` (0 on the GPU lane).
 */
export async function runLanes<T>(items: T[], gpuShare: number, work: (item: T, lane: Lane, index: number, rescue?: 'idle' | 'stuck', slot?: number) => Promise<void>, stuckMs?: (item: T) => number, cpuJobs = 1): Promise<void> {
  const own = splitLanes(items.map((it, index) => ({ it, index })), gpuShare);
  const both = own.gpu.length > 0 && own.cpu.length > 0;
  let held: { it: T; index: number } | undefined, since = 0; // the ligand the GPU lane is on, and from when
  const stuck = () => !!held && !!stuckMs && Date.now() - since > stuckMs(held.it);
  const rescue = (why: 'idle' | 'stuck', slot: number) => { const h = held!; held = undefined; return work(h.it, 'cpu', h.index, why, slot); }; // once per ligand
  const lane = async (me: Lane, other: Lane, slot = 0) => {
    for (;;) {
      if (me === 'cpu' && stuck()) { await rescue('stuck', slot); continue; } // a stuck GPU ligand goes ahead of the CPU's own list
      const next = own[me].shift() ?? (both ? own[other].pop() : undefined); // shift/pop are synchronous: two lanes never take the same ligand
      if (next) {
        if (me === 'gpu') { held = next; since = Date.now(); }
        await work(next.it, me, next.index, undefined, slot);
        if (held === next) held = undefined;
        continue;
      }
      // The CPU has nothing left while the GPU is still on a ligand: it docks that one too, without waiting for the stuck limit.
      if (!both || me !== 'cpu' || !held) return;
      await rescue('idle', slot);
    }
  };
  const settled = await Promise.allSettled([lane('gpu', 'cpu'), ...Array.from({ length: Math.max(1, cpuJobs) }, (_, k) => lane('cpu', 'gpu', k))]);
  const bad = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
  if (bad) throw bad.reason;
}
