// Main-thread IPC client for structure preparation.
// Strict process & license isolation (GPL-2.0 § 2 mere aggregation):
//   - Receptor/pockets (reduce [Apache-2.0], fpocket [MIT/Qhull/UIUC], propka [MIT]) run in tools.worker.ts.
//   - Ligand 3D/pH preparation (Open Babel [GPL-2.0-only]) runs in a separate OS-thread obabel.worker.ts,
//     communicating solely via serialized plain-text postMessage IPC.
import type { WorkerReply } from '../core/types';
import type { DetectOptions, LigandPrep, Pocket, PrepRequest, PrepResult, ReceptorFormat } from './types';

export type { DetectOptions, Pocket, PrepResult, ReceptorFormat };
export type OnProgress = (frac: number, stage: string) => void;

/** Open Babel/reduce Wasm instances are recycled after this many ligands to bound linear memory. */
export const RECYCLE_AFTER = 50;
export const DEFAULT_WORKER_TIMEOUT_MS = 60_000;

export class WorkerTimeoutError extends Error {
  constructor(message: string) { super(message); this.name = 'WorkerTimeoutError'; }
}

interface Slot { w: Worker; used: number; busy: number; retired: boolean }
interface Pool { slot: Slot | null; make: () => Worker }

const defaultToolsMake = (): Worker => new Worker(new URL('../workers/tools.worker.ts', import.meta.url), { type: 'module' });
const defaultObabelMake = (): Worker => new Worker(new URL('../workers/obabel.worker.ts', import.meta.url), { type: 'module' });

const toolsPool: Pool = { slot: null, make: defaultToolsMake };
const obabelPool: Pool = { slot: null, make: defaultObabelMake };
let hasCustomSingleMock = false;
let seq = 0;
let workerTimeoutMs = DEFAULT_WORKER_TIMEOUT_MS;

/** Test hook: replace worker factories (null restores real isolated workers) and terminate active workers. */
export function setWorkerFactory(obabelFactory: (() => Worker) | null, toolsFactory?: (() => Worker) | null): void {
  toolsPool.slot?.w.terminate();
  obabelPool.slot?.w.terminate();
  toolsPool.slot = null;
  obabelPool.slot = null;
  hasCustomSingleMock = obabelFactory !== null && toolsFactory === undefined;
  obabelPool.make = obabelFactory ?? defaultObabelMake;
  toolsPool.make = toolsFactory ?? obabelFactory ?? defaultToolsMake;
}

/** Test hook: configure idle watchdog timeout (0 restores DEFAULT_WORKER_TIMEOUT_MS). */
export function setWorkerTimeout(ms: number): void {
  workerTimeoutMs = ms > 0 ? ms : DEFAULT_WORKER_TIMEOUT_MS;
}

function callPool<T>(pool: Pool, kind: string, payload: unknown, onProgress?: OnProgress, cost = 0): Promise<T> {
  if (pool.slot && pool.slot.used >= RECYCLE_AFTER) {
    pool.slot.retired = true;
    if (!pool.slot.busy) pool.slot.w.terminate();
    pool.slot = null;
  }
  const s = (pool.slot ??= { w: pool.make(), used: 0, busy: 0, retired: false });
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
        if (pool.slot === s) pool.slot = null;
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
      if (pool.slot === s) pool.slot = null;
      done();
      w.terminate();
      reject(new Error(e.message || `${kind} worker failed to load or crashed (see console)`));
    };
    w.addEventListener('message', onMsg); w.addEventListener('error', onErr);
    armWatchdog();
    w.postMessage({ id, kind, payload });
  });
}

const isHLine = (l: string) => /^(ATOM  |HETATM)/.test(l) && (l.slice(76, 78).trim() === 'H' || l.slice(76, 78).trim() === 'D');

/** Atom, hydrogen, and net formal charge counts of an MDL V2000 molblock (zero GPL imports). */
function v2kCounts(mol: string): { atoms: number; hydrogens: number; charge: number } {
  const L = mol.split(/\r?\n/);
  const n = parseInt(L[3]?.slice(0, 3) ?? '', 10) || 0;
  let hydrogens = 0;
  const chgMap = [0, 3, 2, 1, 0, -1, -2, -3];
  const q = new Array<number>(n).fill(0);
  for (let i = 0; i < n && 4 + i < L.length; i++) {
    if (L[4 + i].slice(31, 34).trim() === 'H') hydrogens++;
    q[i] = chgMap[parseInt(L[4 + i].slice(36, 39), 10) || 0] ?? 0;
  }
  let sawMChg = false;
  for (let i = 4 + n; i < L.length && !L[i].startsWith('M  END'); i++) {
    if (!L[i].startsWith('M  CHG')) continue;
    if (!sawMChg) { sawMChg = true; q.fill(0); }
    const t = L[i].trim().split(/\s+/).slice(3).map(Number);
    for (let k = 0; k + 1 < t.length; k += 2) {
      const idx = t[k] - 1, chg = t[k + 1];
      if (Number.isInteger(idx) && idx >= 0 && idx < n && Number.isFinite(chg)) q[idx] = chg;
    }
  }
  return { atoms: n, hydrogens, charge: q.reduce((s, x) => s + x, 0) };
}

/** Adds hydrogens (reduce, Wasm in tools.worker.ts). Returns PDB text. */
export const addHydrogens = (text: string, format: ReceptorFormat, onProgress?: OnProgress) =>
  callPool<string>(toolsPool, 'addHydrogens', { text, format }, onProgress, 10);

/** Detects pockets (fpocket, Wasm in tools.worker.ts), best first, each with a suggested docking box. */
export const detectPockets = (text: string, format: ReceptorFormat, opts?: DetectOptions, onProgress?: OnProgress) =>
  callPool<Pocket[]>(toolsPool, 'detectPockets', { text, format, opts }, onProgress, 10);

/**
 * Prepare (pH 7.4):
 *   1. Receptor hydrogens + pKa shifts run in tools.worker.ts (reduce [Apache-2.0] + propka [MIT]).
 *   2. Ligand 3D + pH protonation batches run in isolated obabel.worker.ts (Open Babel [GPL-2.0-only]),
 *      recycled every RECYCLE_AFTER ligands with single-ligand watchdog isolation on hangs.
 */
export async function prepareAll(req: PrepRequest, onProgress?: OnProgress): Promise<PrepResult> {
  const n = req.ligands.length;
  const defer3d = !hasCustomSingleMock && !(req.phWindow && req.phWindow > 0);
  const maxPuckers = req.maxPuckers ?? 4;
  const rest = { ph: req.ph, phWindow: req.phWindow, defer3d };

  let receptor: PrepResult['receptor'] | undefined;
  if (!hasCustomSingleMock) {
    if (req.receptor.format === 'pdbqt') {
      receptor = {
        text: req.receptor.text,
        format: 'pdbqt',
        hydrogens: req.receptor.text.split('\n').filter(isHLine).length,
        added: 0,
      };
    } else {
      receptor = await callPool<PrepResult['receptor']>(
        toolsPool, 'prepareReceptor', { receptor: req.receptor, ph: req.ph },
        onProgress && ((f, st) => onProgress(f * (n > 0 ? 0.25 : 1), st)),
        10,
      );
    }
  }

  const allLigands: LigandPrep[] = [];
  const unpackLigands = (res: LigandPrep[] | PrepResult): LigandPrep[] => {
    if (Array.isArray(res)) return res;
    if (!receptor && res.receptor) receptor = res.receptor;
    return res.ligands;
  };

  if (n > 0 || hasCustomSingleMock) {
    for (let i = 0; i === 0 || i < n; i += RECYCLE_AFTER) {
      const ligands = req.ligands.slice(i, i + RECYCLE_AFTER);
      const recArg = i === 0 && hasCustomSingleMock ? req.receptor : { text: '', format: 'pdbqt' as const };
      const baseFrac = receptor ? 0.25 : 0;
      const spanFrac = 1 - baseFrac;
      try {
        const part = await callPool<LigandPrep[] | PrepResult>(
          obabelPool, 'prepareLigands', { ...rest, receptor: recArg, ligands },
          onProgress && ((f, st) => onProgress(baseFrac + spanFrac * ((i + f * ligands.length) / Math.max(n, 1)), st)),
          ligands.length,
        );
        allLigands.push(...unpackLigands(part));
      } catch (err) {
        if (!(err instanceof WorkerTimeoutError) || ligands.length <= 1) throw err;
        if (!receptor && hasCustomSingleMock) {
          const recOnly = await callPool<LigandPrep[] | PrepResult>(obabelPool, 'prepareLigands', { ...rest, receptor: req.receptor, ligands: [] }, undefined, 0);
          unpackLigands(recOnly);
        }
        for (const [k, job] of ligands.entries()) {
          onProgress?.(baseFrac + spanFrac * ((i + k) / Math.max(n, 1)), `isolating ligand ${i + k + 1} of ${n}: ${job.name}`);
          try {
            const single = await callPool<LigandPrep[] | PrepResult>(
              obabelPool, 'prepareLigands', { ...rest, receptor: { text: '', format: 'pdbqt' }, ligands: [job] }, undefined, 1,
            );
            allLigands.push(...unpackLigands(single));
          } catch (e) {
            allLigands.push({ name: job.name, smiles: job.smiles, atoms: 0, hydrogens: 0, charge: 0, gen3d: false, ok: false, error: e instanceof Error ? e.message : String(e) });
          }
        }
      }
    }
  } else {
    onProgress?.(1, 'done');
  }

  if (defer3d && allLigands.some((l) => l.ok && l.phSmiles)) {
    const needIdx = allLigands.map((l, idx) => (l.ok && l.phSmiles ? idx : -1)).filter((idx) => idx >= 0);
    for (const [k, idx] of needIdx.entries()) {
      const l = allLigands[idx], job = req.ligands[idx];
      onProgress?.(0.65 + 0.35 * (k / Math.max(needIdx.length, 1)), `3D conformers ${k + 1} of ${needIdx.length}: ${l.name}`);
      try {
        const puckers = await callPool<string[]>(toolsPool, 'embedPuckers', { smiles: l.phSmiles!, maxPuckers, seed: 20260101 }, undefined, 1);
        const mol = puckers[0];
        allLigands[idx] = { ...l, ...v2kCounts(mol), mol, puckers: puckers.length > 1 ? puckers : undefined, phSmiles: undefined, gen3d: true };
      } catch (rdkitErr) {
        // Fallback to Eigen-enabled Open Babel --gen3d if RDKit rejects an exotic atom/valence.
        console.warn('[VinaTogether] RDKit ETKDGv3 fallback to Open Babel:', rdkitErr);
        try {
          const fb = await callPool<LigandPrep[] | PrepResult>(
            obabelPool, 'prepareLigands', { ph: req.ph, phWindow: 0, defer3d: false, receptor: { text: '', format: 'pdbqt' }, ligands: [job] }, undefined, 1,
          );
          const got = unpackLigands(fb)[0];
          allLigands[idx] = got ?? { ...l, ok: false, phSmiles: undefined, error: '3D conformer generation failed' };
        } catch (e) {
          allLigands[idx] = { ...l, ok: false, phSmiles: undefined, error: e instanceof Error ? e.message : String(e) };
        }
      }
    }
    onProgress?.(1, 'done');
  }

  return {
    receptor: receptor ?? { text: req.receptor.text, format: req.receptor.format, hydrogens: 0, added: 0 },
    ligands: allLigands,
  };
}
