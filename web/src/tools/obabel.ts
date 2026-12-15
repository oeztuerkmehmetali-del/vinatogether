// Standalone ligand preparation wrapper around Open Babel CLI Wasm (GPL-2.0-only).
// Runs in its own isolated Web Worker (obabel.worker.ts) communicating strictly via plain-text postMessage IPC;
// contains zero Apache-2.0 imports. Wrapper code is MIT (GPL-2.0-compatible) and included in the GPL source archive.
import phmodelRaw from '../../tools/dict/phmodel.txt?raw';
import type { LigandFormat, LigandJob, LigandPrep } from './types';

export type Progress = (frac: number, stage: string) => void;
const none: Progress = () => {};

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

/** One obabel CLI run (fresh instance: callMain is not re-entrant): `input` in format `fmt` -> `outFmt` text. */
async function obabel(input: string, fmt: string, args: string[], outFmt = 'mol'): Promise<string> {
  if (!/^[a-z0-9]{1,8}$/i.test(fmt)) throw new Error(`Unsupported ligand format: ${fmt}`);
  const { default: createObabel } = await import('../../tools/build/obabel.js');
  const err: string[] = [];
  const m = await createObabel({ print: () => {}, printErr: (l) => err.push(l) });
  m.FS.writeFile('/babel/3.1.0/phmodel.txt', phmodelRaw);
  m.FS.writeFile('/in', input);
  const outPath = `/out.${outFmt}`;
  let rc: number | undefined;
  try { rc = m.callMain(['-i' + fmt, '/in', '-o' + outFmt, '-O', outPath, ...args]); } catch (e) { rc = (e as { status?: number }).status ?? -1; }
  let out = '';
  try { out = m.FS.readFile(outPath, { encoding: 'utf8' }); } catch { /* no molecule written */ }
  if (rc || !out) throw new Error(err.filter((l) => /error|fail|cannot|unknown|not found/i.test(l)).slice(-2).join(' | ') || `Open Babel failed (rc=${rc})`);
  return out;
}

/**
 * Protonates a ligand at `ph` using Dimorphite-DL-aligned phmodel rules and validates valence.
 * Returns `{ mol, gen3d: false }` immediately when input already has 3D coordinates, or `{ phSmiles, gen3d: true }`
 * (preserving 100% of R/S & E/Z stereochemistry + formal charges) so a 3D embedder (RDKit ETKDGv3) can build 3D.
 */
export async function protonateLigand(
  text: string, format: LigandFormat, ph = 7.4,
): Promise<{ mol?: string; phSmiles?: string; gen3d: boolean }> {
  if (!Number.isFinite(ph) || ph < 0 || ph > 14) throw new Error(`Invalid pH: ${ph}`);
  const has3d = coords(text, format).some((p) => Number.isFinite(p[2]) && Math.abs(p[2]) > 1e-4);
  const mol = await obabel(text, format, ['-r', '-d', '-p', String(ph)]);
  checkValence(mol);
  if (has3d) return { mol, gen3d: false };
  const smiLine = await obabel(text, format, ['-r', '-d', '-p', String(ph)], 'smi');
  const phSmiles = smiLine.trim().split(/\s+/)[0] ?? '';
  if (!phSmiles) throw new Error('Failed to serialize protonated SMILES');
  return { phSmiles, gen3d: true };
}

/** Verifies an MDL V2000 molfile has non-zero finite 3D coordinates and physical covalent bond lengths (0.5–3.0 Å). */
function hasValid3d(mol: string): boolean {
  const L = mol.split(/\r?\n/);
  const [n, nb] = counts(L);
  if (n <= 0 || L.length < 4 + n + nb) return false;
  const pts = L.slice(4, 4 + n).map((l) => [+l.slice(0, 10), +l.slice(10, 20), +l.slice(20, 30)]);
  if (!pts.every((p) => p.every(Number.isFinite))) return false;
  if (!pts.some((p) => Math.abs(p[2]) > 1e-4)) return false;
  for (let i = 4 + n; i < 4 + n + nb; i++) {
    const a = parseInt(L[i].slice(0, 3), 10) - 1, b = parseInt(L[i].slice(3, 6), 10) - 1;
    if (a < 0 || a >= n || b < 0 || b >= n) return false;
    const d = Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1], pts[a][2] - pts[b][2]);
    if (!Number.isFinite(d) || d <= 0.5 || d >= 3.0) return false;
  }
  return true;
}

/**
 * Protonates a ligand for pH `ph` (Open Babel -p: its phmodel rules, formal charges) and builds 3D when the input has
 * no coordinates (--gen3d). Returns an MDL molfile with explicit hydrogens.
 */
export async function prepareLigand(text: string, format: LigandFormat, ph = 7.4): Promise<{ mol: string; gen3d: boolean }> {
  if (!Number.isFinite(ph) || ph < 0 || ph > 14) throw new Error(`Invalid pH: ${ph}`);
  const has3d = (t: string, f: LigandFormat) => coords(t, f).some((p) => Number.isFinite(p[2]) && Math.abs(p[2]) > 1e-4);
  if (has3d(text, format)) {
    const mol = await obabel(text, format, ['-r', '-d', '-p', String(ph)]);
    checkValence(mol);
    return { mol, gen3d: false };
  }
  // Validate input topology/valence before expensive 3D embedding so invalid SMILES fail fast.
  checkValence(await obabel(text, format, ['-r', '-d', '-p', String(ph)]));
  // Embed the heavy-atom graph without -d (keeps chiral implicit H intact and lets Eigen distance geometry solve complex rings),
  // then apply pH protonation onto the verified 3D coordinates.
  const gen = await obabel(text, format, ['-r', '--gen3d']);
  if (!hasValid3d(gen)) throw new Error('3D conformer generation failed for this ring topology; provide a 3D SDF or MOL2 structure');
  const mol = await obabel(gen, 'mol', ['-r', '-d', '-p', String(ph)]);
  checkValence(mol);
  if (!hasValid3d(mol)) throw new Error('3D conformer generation failed for this ring topology; provide a 3D SDF or MOL2 structure');
  return { mol, gen3d: true };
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
    else if (el === 'B' && q < 0) max = 3 - q;
    else if (el === 'N') max = q === 0 && dblO[i] >= 2 ? 5 : 3 + q;
    else if (el === 'O') max = 2 + q;
    else max = (Object.hasOwn(VALENCE, el) ? VALENCE[el] : 8) + Math.max(0, q);
    if (order[i] > max + 1e-6) throw new Error(`invalid SMILES: atom ${i + 1} (${el}) has ${order[i]} bonds, at most ${max} allowed`);
  });
}

/** Formal charge per atom of an MDL molfile (M CHG overrides V2000 atom-block charge codes in cols 36-39). */
function formalCharges(L: string[], n: number): number[] {
  const chgMap = [0, 3, 2, 1, 0, -1, -2, -3];
  const q = Array.from({ length: n }, (_, i) => chgMap[parseInt(L[4 + i]?.slice(36, 39) ?? '', 10) || 0] ?? 0);
  let sawMChg = false;
  for (let i = 4 + n; i < L.length && !L[i].startsWith('M  END'); i++) {
    if (!L[i].startsWith('M  CHG')) continue;
    if (!sawMChg) { sawMChg = true; q.fill(0); }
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
 * Enumerates distinct physiologically relevant protomers across [ph, ph - phWindow, ph + phWindow],
 * deduplicated by (charge, hydrogens). Always returns the dominant `ph` state first.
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

/** Prepares a batch of ligands in the isolated Open Babel worker. When `defer3d` is true, 0D/2D inputs return `phSmiles` for lazy RDKit ETKDGv3 embedding. */
export async function prepareLigandBatch(
  jobs: LigandJob[], ph = 7.4, phWindow = 0, onProgress: Progress = none, defer3d = false,
): Promise<LigandPrep[]> {
  const ligands: LigandPrep[] = [];
  for (const [i, job] of jobs.entries()) {
    onProgress(i / Math.max(jobs.length, 1), `ligand ${i + 1} of ${jobs.length}: ${job.name}`);
    const base = { name: job.name, smiles: job.smiles, atoms: 0, hydrogens: 0, charge: 0, gen3d: false };
    try {
      if (job.format === 'pdbqt') ligands.push({ ...base, ok: true, mol: job.text });
      else if (phWindow > 0) {
        const { mol, gen3d, protomers } = await enumerateProtomers(job.text, job.format, ph, phWindow);
        ligands.push({ ...base, ...molCounts(mol), ok: true, mol, gen3d, protomers });
      } else if (defer3d) {
        const p = await protonateLigand(job.text, job.format, ph);
        if (p.mol) ligands.push({ ...base, ...molCounts(p.mol), ok: true, mol: p.mol, gen3d: false });
        else ligands.push({ ...base, ok: true, phSmiles: p.phSmiles, gen3d: true });
      } else {
        const { mol, gen3d } = await prepareLigand(job.text, job.format, ph);
        ligands.push({ ...base, ...molCounts(mol), ok: true, mol, gen3d });
      }
    } catch (e) {
      ligands.push({ ...base, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  onProgress(1, 'done');
  return ligands;
}
