// Compute for the tools worker; free of `self` so node tests call it directly. Each call gets a fresh Wasm instance
// (callMain is not re-entrant) with MEMFS only.
import createFpocket from '../../tools/build/fpocket.js';
import createReduce from '../../tools/build/reduce.js';
import { applyPkaStates, predictReceptorPka, type PkaReport } from '../prep/propka';
import type { DetectOptions, LigandFormat, LigandJob, LigandPrep, Pocket, PrepRequest, PrepResult, ReceptorFormat } from './types';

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

/** Adds hydrogens with Richardson-lab reduce (-BUILD: flips optimised) + PROPKA 3-inspired empirical microenvironment pKa shifts. */
export async function addHydrogensWithPka(text: string, format: ReceptorFormat, onProgress: Progress = none, ph = 7.4): Promise<{ pdb: string; pka: PkaReport }> {
  onProgress(0, 'predicting receptor pKa');
  const cleanPdb = toPdb(text, format).split('\n').filter((l) => !isH(l)).join('\n');
  const pka = predictReceptorPka(cleanPdb, ph);
  onProgress(0.15, 'loading reduce');
  const out: string[] = [], err: string[] = [];
  const m = await createReduce({ print: (l) => out.push(l), printErr: (l) => err.push(l) });
  m.FS.writeFile('/in.pdb', cleanPdb); // -Trim and -BUILD are mutually exclusive: drop input H here
  onProgress(0.3, 'running reduce');
  let rc: number | undefined;
  try { rc = m.callMain(['-BUILD', '-Quiet', '/in.pdb']); } catch (e) { rc = (e as { status?: number }).status ?? -1; }
  const rawPdb = out.join('\n') + '\n';
  if (rc || countH(rawPdb) === 0) throw new Error(`reduce failed (rc=${rc}): ${err.slice(-3).join(' | ') || 'no hydrogens produced'}`);
  onProgress(0.85, 'applying shifted pKa states');
  const pdb = applyPkaStates(rawPdb, pka);
  onProgress(1, 'done');
  return { pdb, pka };
}

/** Adds hydrogens with reduce (-BUILD) + PROPKA 3 microenvironment pKa shifts. Returns PDB text. */
export async function addHydrogens(text: string, format: ReceptorFormat, onProgress: Progress = none, ph = 7.4): Promise<string> {
  return (await addHydrogensWithPka(text, format, onProgress, ph)).pdb;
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
  // fpocket shells out to mkdir (no shell in Wasm), so pre-create its output tree.
  m.FS.mkdir('/in_out'); m.FS.mkdir('/in_out/pockets');
  onProgress(0.2, 'running fpocket');
  try { m.callMain(['-f', '/in.pdb']); } catch (e) { throw new Error(`fpocket failed: ${(e as Error).message ?? e}`); }
  m._fflush!(0);
  onProgress(0.8, 'parsing pockets');
  let info: string;
  try { info = m.FS.readFile('/in_out/in_info.txt', { encoding: 'utf8' }); } catch { return []; } // no pockets found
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

// ---- ligand preparation (Open Babel Wasm) -----------------------------------------------------------------

/** First molecule's coordinates (SMILES has none). */
function coords(text: string, format: LigandFormat): number[][] {
  if (format === 'smi') return [];
  if (format === 'sdf') {
    const L = text.split(/\r?\n/);
    return L.slice(4, 4 + counts(L)[0]).map((l) => [+l.slice(0, 10), +l.slice(10, 20), +l.slice(20, 30)]);
  }
  if (format === 'mol2') {
    const L = text.split(/\r?\n/);
    const start = L.findIndex((l) => /^@<TRIPOS>ATOM\b/.test(l.trim()));
    if (start < 0) return [];
    const pts: number[][] = [];
    for (let i = start + 1; i < L.length; i++) {
      const s = L[i].trim();
      if (s.startsWith('@<TRIPOS>')) break;
      if (!/^\d+\s/.test(s)) continue;
      const t = s.split(/\s+/);
      const p = [Number(t[2]), Number(t[3]), Number(t[4])];
      if (p.every(Number.isFinite)) pts.push(p);
    }
    return pts;
  }
  return text.split('\n').filter((l) => /^(ATOM  |HETATM)/.test(l)).map((l) => [+l.slice(30, 38), +l.slice(38, 46), +l.slice(46, 54)]);
}

/** One obabel run (fresh instance: callMain is not re-entrant): `input` in format `fmt` -> MDL molfile text. */
async function obabel(input: string, fmt: string, args: string[]): Promise<string> {
  if (!/^[a-z0-9]{1,8}$/i.test(fmt)) throw new Error(`Unsupported ligand format: ${fmt}`);
  // dynamic import (static would do at author time) so reduce/fpocket never load or wait for the obabel module
  const { default: createObabel } = await import('../../tools/build/obabel.js');
  const err: string[] = [];
  const m = await createObabel({ print: () => {}, printErr: (l) => err.push(l) });
  m.FS.writeFile('/in', input);
  let rc: number | undefined;
  try { rc = m.callMain(['-i' + fmt, '/in', '-omol', '-O', '/out.mol', ...args]); } catch (e) { rc = (e as { status?: number }).status ?? -1; }
  let mol = '';
  try { mol = m.FS.readFile('/out.mol', { encoding: 'utf8' }); } catch { /* no molecule written */ }
  if (rc || !mol) throw new Error(err.filter((l) => /error|fail|cannot|unknown|not found/i.test(l)).slice(-2).join(' | ') || `Open Babel failed (rc=${rc})`);
  return mol;
}

/**
 * Protonates a ligand for pH `ph` (Open Babel -p: its phmodel rules, formal charges) and builds 3D when the input has
 * no coordinates (--gen3d). Returns an MDL molfile with explicit hydrogens.
 */
export async function prepareLigand(text: string, format: LigandFormat, ph = 7.4): Promise<{ mol: string; gen3d: boolean }> {
  if (!Number.isFinite(ph) || ph < 0 || ph > 14) throw new Error(`Invalid pH: ${ph}`);
  // -r keeps the largest fragment (salts/counter-ions have no place in a docked ligand); -d re-derives hydrogens from the pH model
  const mol = await obabel(text, format, ['-r', '-d', '-p', String(ph)]);
  // Validate post-protonation valence on all formats (catches bad SMILES and malformed phmodel transforms)
  checkValence(mol);
  // all-zero z = flat 2D depiction (SDF/MOL2/PDB): needs 3D embedding like a SMILES does
  const has3d = coords(text, format).some((p) => Number.isFinite(p[2]) && Math.abs(p[2]) > 1e-4);
  return has3d ? { mol, gen3d: false } : { mol: await obabel(mol, 'mol', ['--gen3d']), gen3d: true };
}

const VALENCE: Record<string, number> = { H: 1, B: 3, C: 4, N: 3, O: 2, F: 1, Si: 4, P: 5, S: 6, Se: 6, Cl: 1, Br: 1, I: 1 };

/** Atom and bond counts of an MDL V2000 counts line: fixed 3-character fields (at 100+ atoms they touch, `100105`). */
const counts = (L: string[]): [number, number] => [parseInt(L[3]?.slice(0, 3) ?? '', 10) || 0, parseInt(L[3]?.slice(3, 6) ?? '', 10) || 0];

/** Throws naming the first atom whose bond-order sum exceeds its element- and charge-appropriate valence. */
export function checkValence(mol: string): void {
  const L = mol.split(/\r?\n/);
  if (L.length < 5 || /V3000/i.test(L[3] ?? '')) throw new Error('Unsupported or truncated MDL molfile (V2000 required)');
  const [n, nb] = counts(L);
  if (n <= 0 || n > 999 || nb < 0 || nb > 2000 || L.length < 4 + n + nb) {
    throw new Error(`Invalid MDL V2000 counts (atoms=${n}, bonds=${nb})`);
  }
  const order = new Array<number>(n).fill(0);
  const dblO = new Array<number>(n).fill(0);
  const els = L.slice(4, 4 + n).map((l) => l.slice(31, 34).trim());
  for (let i = 4 + n; i < 4 + n + nb; i++) {
    const a = parseInt(L[i].slice(0, 3), 10) - 1, b = parseInt(L[i].slice(3, 6), 10) - 1, o = parseInt(L[i].slice(6, 9), 10);
    if (!(a >= 0 && a < n && b >= 0 && b < n && a !== b && o >= 1 && o <= 4)) {
      throw new Error(`Invalid MDL V2000 bond record at line ${i + 1}`);
    }
    const bo = o === 4 ? 1.5 : o;
    order[a] += bo; order[b] += bo;
    if (o === 2) {
      if (els[b] === 'O') dblO[a]++;
      if (els[a] === 'O') dblO[b]++;
    }
  }
  const charge = formalCharges(L, n);
  els.forEach((el, i) => {
    const q = charge[i];
    let max: number;
    if (el === 'C') max = 4 - Math.abs(q);
    else if (el === 'N') max = q === 0 && dblO[i] >= 2 ? 5 : 3 + q; // pentavalent N(=O)=O allowed; N+ <= 4, N- <= 2
    else if (el === 'O') max = 2 + q;
    else max = (Object.hasOwn(VALENCE, el) ? VALENCE[el] : 8) + Math.max(0, q);
    if (order[i] > max + 1e-6) throw new Error(`invalid SMILES: atom ${i + 1} (${el}) has ${order[i]} bonds, at most ${max} allowed`);
  });
}

/** Formal charge per atom of an MDL molfile (0 where M CHG has no entry). */
function formalCharges(L: string[], n: number): number[] {
  const q = new Array<number>(n).fill(0);
  for (let i = 4 + n; i < L.length && !L[i].startsWith('M  END'); i++) {
    if (!L[i].startsWith('M  CHG')) continue;
    const t = L[i].trim().split(/\s+/).slice(3).map(Number);
    for (let k = 0; k + 1 < t.length; k += 2) {
      const idx = t[k] - 1, chg = t[k + 1];
      if (Number.isInteger(idx) && idx >= 0 && idx < n && Number.isFinite(chg) && Math.abs(chg) <= 15) q[idx] = chg;
    }
  }
  return q;
}

/** Atom, hydrogen and formal-charge counts of an MDL molfile. */
export function molCounts(mol: string): { atoms: number; hydrogens: number; charge: number } {
  const L = mol.split(/\r?\n/), [n] = counts(L);
  const hydrogens = L.slice(4, 4 + n).filter((l) => l.slice(31, 34).trim() === 'H').length;
  const charge = formalCharges(L, n).reduce((a, b) => a + b, 0);
  return { atoms: n, hydrogens, charge };
}

/**
 * Enumerates distinct physiologically relevant protomers across [ph, ph - phWindow, ph + phWindow]
 * (Dimorphite-DL / MolScrub style pH-window enumeration), deduplicated by (charge, hydrogens).
 * Always returns the dominant `ph` state first.
 */
export async function enumerateProtomers(
  text: string, format: LigandFormat, ph = 7.4, phWindow = 1.0,
): Promise<{ mol: string; gen3d: boolean; protomers: { ph: number; charge: number; hydrogens: number; mol: string }[] }> {
  const main = await prepareLigand(text, format, ph);
  const mc = molCounts(main.mol);
  const protomers: { ph: number; charge: number; hydrogens: number; mol: string }[] = [
    { ph, charge: mc.charge, hydrogens: mc.hydrogens, mol: main.mol },
  ];
  const seen = new Set([`${mc.charge}:${mc.hydrogens}`]);
  if (phWindow > 0) {
    const has3d = coords(text, format).some((p) => Number.isFinite(p[2]) && Math.abs(p[2]) > 1e-4);
    for (const altPh of [Number((ph - phWindow).toFixed(2)), Number((ph + phWindow).toFixed(2))]) {
      if (altPh <= 0 || altPh >= 14) continue;
      try {
        // Re-evaluate from the original input so lower-pH states are not stuck with higher-pH formal charges
        let altMol = await obabel(text, format, ['-r', '-d', '-p', String(altPh)]);
        checkValence(altMol);
        const ac = molCounts(altMol);
        const sig = `${ac.charge}:${ac.hydrogens}`;
        if (!seen.has(sig)) {
          seen.add(sig);
          if (!has3d) altMol = await obabel(altMol, 'mol', ['--gen3d']);
          protomers.push({ ph: altPh, charge: ac.charge, hydrogens: ac.hydrogens, mol: altMol });
        }
      } catch { /* ignore invalid alternate state */ }
    }
  }
  return { ...main, protomers };
}

/**
 * Prepare (default pH 7.4): receptor PDB -> PROPKA 3 pKa + reduce hydrogens (PDBQT passes through unchanged),
 * every ligand -> pH-protonated 3D molfile (with optional pH-window protomer enumeration).
 */
export async function prepareAll(req: PrepRequest, onProgress: Progress = none): Promise<PrepResult> {
  const ph = req.ph ?? 7.4;
  const phWindow = req.phWindow ?? 0;
  const pdbqt = req.receptor.format === 'pdbqt';
  const map = (f: number, s: string) => onProgress(f / 2, s);
  let text = req.receptor.text;
  let pkaShifted: { residue: string; state: string; pka: number }[] | undefined;
  if (!pdbqt) {
    const out = await addHydrogensWithPka(req.receptor.text, 'pdb', map, ph);
    text = out.pdb;
    pkaShifted = out.pka.shifted.map((r) => ({ residue: `${r.chain}:${r.resName}${r.resSeq}`, state: r.state, pka: r.pka }));
  }
  const receptor = {
    text, format: req.receptor.format,
    hydrogens: countH(text),
    added: pdbqt ? 0 : countH(text) - countH(req.receptor.text),
    ...(pkaShifted ? { pkaShifted } : {}),
  };
  const ligands: LigandPrep[] = [];
  const jobs: LigandJob[] = req.ligands;
  for (const [i, job] of jobs.entries()) {
    const stage = `ligand ${i + 1} of ${jobs.length}: ${job.name}`;
    onProgress(0.5 + i / (2 * jobs.length), stage);
    const base = { name: job.name, smiles: job.smiles, atoms: 0, hydrogens: 0, charge: 0, gen3d: false };
    try {
      if (job.format === 'pdbqt') ligands.push({ ...base, ok: true, mol: job.text });
      else if (phWindow > 0) {
        const { mol, gen3d, protomers } = await enumerateProtomers(job.text, job.format, ph, phWindow);
        ligands.push({ ...base, ...molCounts(mol), ok: true, mol, gen3d, protomers });
      } else {
        const { mol, gen3d } = await prepareLigand(job.text, job.format, ph);
        ligands.push({ ...base, ...molCounts(mol), ok: true, mol, gen3d });
      }
    } catch (e) {
      ligands.push({ ...base, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  onProgress(1, 'done');
  return { receptor, ligands };
}
