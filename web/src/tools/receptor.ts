// Receptor pocket detection (fpocket, MIT/Qhull/UIUC) and pH-aware protonation (PROPKA 3 equations, MIT + reduce, Apache-2.0).
// Kept in a dedicated module/worker with zero GPL-2.0 imports so Apache-2.0 and GPL-2.0-only tools run in separate processes.
import createFpocket from '../../tools/build/fpocket.js';
import createReduce from '../../tools/build/reduce.js';
import reduceHetRaw from '../../tools/dict/reduce_het_min.txt?raw';
import { applyPkaStates, predictReceptorPka, type PkaReport } from '../prep/propka';
import type { DetectOptions, Pocket, PrepResult, ReceptorFormat } from './types';

export type Progress = (frac: number, stage: string) => void;
const none: Progress = () => {};

/** PDBQT type -> element (AutoDock types: A aromatic C, OA/NA/SA acceptors, HD polar H). */
const ELEM: Record<string, string> = { A: 'C', OA: 'O', NA: 'N', SA: 'S', HD: 'H', HS: 'H' };

/** Fixed-column PDB text (ATOM/HETATM only, element in cols 77-78) from pdb or pdbqt. */
export function toPdb(text: string, format: ReceptorFormat): string {
  const out: string[] = [];
  for (const l of text.split('\n')) {
    if (!/^(ATOM  |HETATM)/.test(l)) continue;
    if (format === 'pdb') { out.push(l.trimEnd()); continue; }
    const t = l.slice(77, 79).trim();
    const el = (Object.hasOwn(ELEM, t) ? ELEM[t] : t).toUpperCase();
    out.push(l.slice(0, 54).padEnd(54) + '  1.00  0.00          ' + el.padStart(2));
  }
  out.push('END');
  return out.join('\n') + '\n';
}

const isH = (l: string) => /^(ATOM  |HETATM)/.test(l) && (l.slice(76, 78).trim() === 'H' || l.slice(76, 78).trim() === 'D');
export const countH = (pdb: string) => pdb.split('\n').filter(isH).length;

/** Adds hydrogens with Richardson-lab reduce (-BUILD: flips optimised) + empirical microenvironment pKa shifts. */
export async function addHydrogensWithPka(text: string, format: ReceptorFormat, onProgress: Progress = none, ph = 7.4): Promise<{ pdb: string; pka: PkaReport }> {
  onProgress(0, 'predicting receptor pKa');
  const cleanPdb = toPdb(text, format).split('\n').filter((l) => !isH(l)).join('\n');
  const pka = predictReceptorPka(cleanPdb, ph);
  onProgress(0.15, 'loading reduce');
  const out: string[] = [], err: string[] = [];
  const m = await createReduce({ print: (l) => out.push(l), printErr: (l) => err.push(l) });
  m.FS.writeFile('/reduce_wwPDB_het_dict.txt', reduceHetRaw);
  m.FS.writeFile('/in.pdb', cleanPdb); // -Trim and -BUILD are mutually exclusive: drop input H here
  onProgress(0.3, 'running reduce');
  let rc: number | undefined;
  try { rc = m.callMain(['-BUILD', '-Quiet', '/in.pdb']); } catch (e) { rc = (e as { status?: number }).status ?? -1; }
  const rawPdb = out.join('\n') + '\n';
  if (rc || countH(rawPdb) === 0) throw new Error(`reduce failed (rc=${rc}): ${err.slice(-3).join(' | ') || 'no hydrogens produced'}`);
  onProgress(0.80, 'applying shifted pKa states');
  let pdb = applyPkaStates(rawPdb, pka);
  // Re-optimize surrounding Asn/Gln/His/OH H-bond orientations around shifted protonation states while preserving added/removed protons
  if (pka.shifted.length > 0) {
    onProgress(0.90, 're-optimising H-bond network');
    const out2: string[] = [];
    const m2 = await createReduce({ print: (l) => out2.push(l), printErr: () => {} });
    m2.FS.writeFile('/reduce_wwPDB_het_dict.txt', reduceHetRaw);
    m2.FS.writeFile('/in.pdb', pdb);
    let rc2: number | undefined;
    try { rc2 = m2.callMain(['-Flip', '-Quiet', '/in.pdb']); } catch (e) { rc2 = (e as { status?: number }).status ?? -1; }
    const refined = out2.join('\n') + '\n';
    if (!rc2 && countH(refined) > 0) pdb = refined;
  }
  onProgress(1, 'done');
  return { pdb, pka };
}

/** Adds hydrogens with reduce (-BUILD) + microenvironment pKa shifts. Returns PDB text. */
export async function addHydrogens(text: string, format: ReceptorFormat, onProgress: Progress = none, ph = 7.4): Promise<string> {
  return (await addHydrogensWithPka(text, format, onProgress, ph)).pdb;
}

/** Prepares receptor record for PrepResult (PDB -> pKa + reduce hydrogens; PDBQT passes through unchanged). */
export async function prepareReceptor(
  rec: { text: string; format: ReceptorFormat }, onProgress: Progress = none, ph = 7.4,
): Promise<PrepResult['receptor']> {
  const pdbqt = rec.format === 'pdbqt';
  let text = rec.text;
  let pkaShifted: { residue: string; state: string; pka: number }[] | undefined;
  if (!pdbqt) {
    const out = await addHydrogensWithPka(rec.text, 'pdb', onProgress, ph);
    text = out.pdb;
    pkaShifted = out.pka.shifted.map((r) => ({ residue: `${r.chain}:${r.resName}${r.resSeq}`, state: r.state, pka: r.pka }));
  }
  return {
    text, format: rec.format,
    hydrogens: countH(text),
    added: pdbqt ? 0 : countH(text) - countH(rec.text),
    ...(pkaShifted ? { pkaShifted } : {}),
  };
}

const num = (info: string, key: string) => {
  const m = new RegExp(`${key}\\s*:\\s*([-\\d.+eE]+)`).exec(info);
  return m ? parseFloat(m[1]) : 0;
};

/** Runs fpocket (default params) and returns pockets best-first with a suggested box each. */
export async function detectPockets(text: string, format: ReceptorFormat, opts: DetectOptions = {}, onProgress: Progress = none): Promise<Pocket[]> {
  const pad = opts.padding ?? 4;
  onProgress(0, 'loading fpocket');
  const err: string[] = [];
  const m = await createFpocket({ print: () => {}, printErr: (l) => err.push(l) });
  m.FS.writeFile('/in.pdb', toPdb(text, format));
  m.FS.mkdir('/in_out'); m.FS.mkdir('/in_out/pockets');
  onProgress(0.2, 'running fpocket');
  try { m.callMain(['-f', '/in.pdb']); } catch (e) { throw new Error(`fpocket failed: ${(e as Error).message ?? e}`); }
  m._fflush!(0);
  onProgress(0.8, 'parsing pockets');
  let info: string;
  try { info = m.FS.readFile('/in_out/in_info.txt', { encoding: 'utf8' }); } catch { return []; }
  const pockets: Pocket[] = [];
  const blocks = info.split(/^Pocket\s+\d+\s*:/m).slice(1);
  for (let idx = 0; idx < blocks.length; idx++) {
    const blk = blocks[idx];
    const fileRank = idx + 1;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const l of m.FS.readFile(`/in_out/pockets/pocket${fileRank}_vert.pqr`, { encoding: 'utf8' }).split('\n')) {
      if (!l.startsWith('ATOM')) continue;
      for (let a = 0; a < 3; a++) {
        const v = parseFloat(l.slice(30 + 8 * a, 38 + 8 * a));
        if (Number.isFinite(v)) { lo[a] = Math.min(lo[a], v); hi[a] = Math.max(hi[a], v); }
      }
    }
    if (!lo.every(Number.isFinite) || !hi.every(Number.isFinite)) continue;
    const res = new Set<string>();
    for (const l of m.FS.readFile(`/in_out/pockets/pocket${fileRank}_atm.pdb`, { encoding: 'utf8' }).split('\n'))
      if (l.startsWith('ATOM') || l.startsWith('HETATM')) res.add(`${l.slice(21, 22).trim()}:${l.slice(17, 20).trim()}${l.slice(22, 26).trim()}`);
    const rank = pockets.length + 1;
    pockets.push({
      rank, score: num(blk, 'Score'), volume: num(blk, 'Volume'),
      center: lo.map((v, a) => (v + hi[a]) / 2) as Pocket['center'],
      size: lo.map((v, a) => hi[a] - v + 2 * pad) as Pocket['size'],
      residues: [...res],
    });
  }
  onProgress(1, 'done');
  return pockets;
}
