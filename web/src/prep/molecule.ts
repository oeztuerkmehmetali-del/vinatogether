// Ligand preparation from .sdf (V2000), .mol2 and .pdb: AutoDock/Vina atom typing, Gasteiger charges, torsion tree.
// Native TS on purpose (see PREP.md decision in the worker header): RDKit.js reads neither mol2 nor pdb and
// exports no Gasteiger; Open Babel has no npm/wasm package. Input must carry explicit hydrogens (no protonation).
import type { Ligand, RotatableBond } from '../core/types';
import { adIsHydrogen, assignXs, XS_NAMES } from './atomTypes';
import { vinaNumTors, type ParsedLigand } from './pdbqt';

export type MolFormat = 'sdf' | 'mol2' | 'pdb';
interface MAtom { el: string; x: number; y: number; z: number; chg: number; arom: boolean }
interface MBond { a: number; b: number; order: number } // order 1,2,3, 1.5 = aromatic
interface Mol { name: string; atoms: MAtom[]; bonds: MBond[]; hasBondOrders: boolean }

const cap = (s: string) => (s.length > 1 ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s.toUpperCase());

const MAX_LIGAND_ATOMS = 2000;
const MAX_ROTATABLE_BONDS = 128;
const checkCoord = (x: number, y: number, z: number, fmt: string) => {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || Math.abs(x) > 99999 || Math.abs(y) > 99999 || Math.abs(z) > 99999) {
    throw new Error(`${fmt}: invalid atom coordinates`);
  }
};

function parseSdf(text: string): Mol {
  const L = text.split(/\r?\n/);
  const counts = L[3] ?? '';
  if (counts.includes('V3000')) throw new Error('V3000 molfiles are not supported');
  const na = parseInt(counts.slice(0, 3), 10), nb = parseInt(counts.slice(3, 6), 10);
  if (!(na > 0 && na <= 999 && nb >= 0 && nb <= 2000 && L.length >= 4 + na + nb)) throw new Error('SDF: bad counts line');
  const atoms: MAtom[] = [], bonds: MBond[] = [];
  const chgMap = [0, 3, 2, 1, 0, -1, -2, -3];
  for (let i = 0; i < na; i++) {
    const l = L[4 + i];
    const x = Number(l.slice(0, 10)), y = Number(l.slice(10, 20)), z = Number(l.slice(20, 30));
    if (l.slice(0, 10).trim() === '' || l.slice(10, 20).trim() === '' || l.slice(20, 30).trim() === '') throw new Error('SDF: missing coordinates');
    checkCoord(x, y, z, 'SDF');
    const el0 = cap(l.slice(31, 34).trim());
    const el = el0 === 'D' ? 'H' : el0;
    if (!el) throw new Error('SDF: missing element');
    atoms.push({ x, y, z, el, chg: chgMap[parseInt(l.slice(36, 39), 10) || 0] ?? 0, arom: false });
  }
  for (let i = 0; i < nb; i++) {
    const l = L[4 + na + i];
    const a = parseInt(l.slice(0, 3), 10) - 1, b = parseInt(l.slice(3, 6), 10) - 1, o = parseInt(l.slice(6, 9), 10);
    if (!(a >= 0 && a < na && b >= 0 && b < na && a !== b && o >= 1 && o <= 4)) throw new Error('SDF: bad bond record');
    bonds.push({ a, b, order: o === 4 ? 1.5 : o });
  }
  let sawMChg = false;
  for (let i = 4 + na + nb; i < L.length && !L[i].startsWith('$$$$'); i++) {
    if (L[i].startsWith('M  CHG')) { // CTfile V2000 spec: M CHG overrides all atom-block charge codes
      if (!sawMChg) { sawMChg = true; for (const a of atoms) a.chg = 0; }
      const t = L[i].trim().split(/\s+/).slice(3).map(Number);
      for (let k = 0; k + 1 < t.length; k += 2) {
        const idx = t[k] - 1, chg = t[k + 1];
        if (Number.isInteger(idx) && idx >= 0 && idx < na && Number.isFinite(chg) && Math.abs(chg) <= 15) atoms[idx].chg = chg;
      }
    }
  }
  return { name: L[0].trim() || 'ligand', atoms, bonds, hasBondOrders: true };
}

function parseMol2(text: string): Mol {
  const L = text.split(/\r?\n/);
  const sec = (name: string) => {
    const s = L.findIndex((l) => l.startsWith('@<TRIPOS>' + name));
    if (s < 0) throw new Error(`MOL2: missing ${name} section`);
    const out: string[] = [];
    for (let i = s + 1; i < L.length && !L[i].startsWith('@<TRIPOS>'); i++) if (L[i].trim()) out.push(L[i]);
    return out;
  };
  const molSec = sec('MOLECULE');
  const name = (molSec[0] ?? '').trim() || 'ligand';
  const atoms: MAtom[] = [];
  const sybyls: string[] = [];
  const idToIdx = new Map<number, number>();
  for (const l of sec('ATOM')) {
    if (atoms.length >= MAX_LIGAND_ATOMS) throw new Error(`MOL2: ligand exceeds ${MAX_LIGAND_ATOMS} atoms`);
    const t = l.trim().split(/\s+/);
    if (t.length < 6) throw new Error('MOL2: truncated ATOM record');
    const sybyl = t[5] ?? '';
    const el0 = cap((sybyl.split('.')[0] || t[1].replace(/[^A-Za-z].*$/, '')).replace(/[^A-Za-z]/g, ''));
    const rawEl = el0 === 'Du' ? cap(t[1].replace(/[^A-Za-z].*$/, '')) : el0;
    const el = rawEl === 'D' ? 'H' : rawEl;
    const x = Number(t[2]), y = Number(t[3]), z = Number(t[4]);
    checkCoord(x, y, z, 'MOL2');
    idToIdx.set(Number(t[0]), atoms.length);
    sybyls.push(sybyl);
    atoms.push({ x, y, z, el, chg: 0, arom: /\.ar$/.test(sybyl) });
  }
  if (!atoms.length) throw new Error('MOL2: no atoms');
  const bonds: MBond[] = sec('BOND').map((l) => {
    const t = l.trim().split(/\s+/);
    const a = idToIdx.get(Number(t[1])), b = idToIdx.get(Number(t[2]));
    if (a === undefined || b === undefined || a === b) throw new Error('MOL2: invalid BOND atom reference');
    const o = t[3];
    return { a, b, order: o === 'ar' ? 1.5 : o === '2' ? 2 : o === '3' ? 3 : 1 };
  });
  // Infer formal charges from SYBYL types and bond-order sums (MOL2 column 9 stores partial charges, not formal)
  const deg = new Int32Array(atoms.length), boSum = new Float64Array(atoms.length), hasAr = new Uint8Array(atoms.length);
  for (const b of bonds) {
    deg[b.a]++; deg[b.b]++; boSum[b.a] += b.order; boSum[b.b] += b.order;
    if (b.order === 1.5) { hasAr[b.a] = 1; hasAr[b.b] = 1; }
  }
  atoms.forEach((a, i) => {
    const sy = sybyls[i], bo = Math.round(boSum[i] * 2) / 2;
    if (a.el === 'N') {
      if ((sy === 'N.4' && deg[i] === 4) || (!hasAr[i] && deg[i] >= 3 && bo === 4)) a.chg = 1;
    } else if (a.el === 'C' && sy === 'C.cat') {
      a.chg = 1;
    } else if (a.el === 'O') {
      if (deg[i] === 1 && bo === 1) a.chg = -1;
      else if (sy === 'O.co2' && deg[i] === 1 && bo === 1.5) a.chg = -0.5;
    } else if (a.el === 'S' && deg[i] === 1 && bo === 1) {
      a.chg = -1;
    } else if (a.el === 'B' && deg[i] === 4 && bo === 4) {
      a.chg = -1;
    }
  });
  return { name, atoms, bonds, hasBondOrders: true };
}

function parsePdb(text: string): Mol {
  const atoms: MAtom[] = [], serial = new Map<number, number>(), bonds: MBond[] = [];
  let name = 'ligand';
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('ENDMDL')) break;
    if (l.startsWith('COMPND') && name === 'ligand') name = l.slice(10).trim() || name;
    if (l.startsWith('ATOM') || l.startsWith('HETATM')) {
      if (atoms.length >= MAX_LIGAND_ATOMS) throw new Error(`PDB: ligand exceeds ${MAX_LIGAND_ATOMS} atoms`);
      const el0 = cap(l.slice(76, 78).trim() || l.slice(12, 16).replace(/[^A-Za-z]/g, '').slice(0, 1));
      const el = el0 === 'D' ? 'H' : el0;
      const x = Number(l.slice(30, 38)), y = Number(l.slice(38, 46)), z = Number(l.slice(46, 54));
      if (l.slice(30, 38).trim() === '' || l.slice(38, 46).trim() === '' || l.slice(46, 54).trim() === '') throw new Error('PDB: missing coordinates');
      checkCoord(x, y, z, 'PDB');
      serial.set(Number(l.slice(6, 11)), atoms.length);
      atoms.push({ x, y, z, el, chg: 0, arom: false });
    } else if (l.startsWith('CONECT')) {
      const chunks = l.slice(6).match(/.{1,5}/g);
      if (!chunks) continue;
      const t = chunks.map((s) => s.trim()).filter(Boolean).map(Number);
      for (const o of t.slice(1)) {
        const a = serial.get(t[0]), b = serial.get(o);
        if (a !== undefined && b !== undefined && a < b) bonds.push({ a, b, order: 1 });
      }
    }
  }
  if (!atoms.length) throw new Error('PDB: no atoms');
  if (!bonds.length) { // no CONECT: bonds from covalent radii
    const cov: Record<string, number> = { H: 0.37, C: 0.77, N: 0.75, O: 0.73, S: 1.02, P: 1.06, F: 0.71, Cl: 0.99, Br: 1.14, I: 1.33 };
    for (let i = 0; i < atoms.length; i++) for (let j = i + 1; j < atoms.length; j++) {
      const A = atoms[i], B = atoms[j], d = Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z);
      const ra = Object.hasOwn(cov, A.el) ? cov[A.el] : 1.5;
      const rb = Object.hasOwn(cov, B.el) ? cov[B.el] : 1.5;
      if (d < 1.1 * (ra + rb) && d > 0.4) bonds.push({ a: i, b: j, order: 1 });
    }
  }
  return { name, atoms, bonds, hasBondOrders: false };
}

// ---- perception -------------------------------------------------------------------------------------------

/** Smallest rings (<=6) through each bond, deduplicated; used solely for 5/6-membered Hückel aromaticity. */
function findSmallRings(n: number, adj: number[][]): number[][] {
  const rings = new Map<string, number[]>();
  for (let u = 0; u < n; u++) for (const v of adj[u]) {
    if (v < u) continue;
    const prev = new Int32Array(n).fill(-2), depth = new Int32Array(n);
    prev[u] = -1;
    const q = [u];
    let found = false;
    for (let h = 0; h < q.length && !found; h++) {
      const x = q[h];
      if (depth[x] >= 5) continue;
      for (const y of adj[x]) {
        if (x === u && y === v) continue;
        if (prev[y] !== -2) continue;
        prev[y] = x; depth[y] = depth[x] + 1;
        if (y === v) { found = true; break; }
        q.push(y);
      }
    }
    if (!found) continue;
    const ring: number[] = [];
    for (let x = v; x !== -1; x = prev[x]) ring.push(x);
    rings.set([...ring].sort((a, b) => a - b).join(','), ring);
  }
  return [...rings.values()];
}

/** Tarjan O(V+E) bridge-finding: every non-bridge edge belongs to a cycle of ANY size (fixes macrocycles >= 8). */
function findAllRingBonds(n: number, adj: number[][]): { ringAtom: boolean[]; ringBond: Set<string> } {
  const disc = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const bridges = new Set<string>();
  let timer = 0;
  // Iterative DFS avoids call-stack limits on large molecules
  for (let start = 0; start < n; start++) {
    if (disc[start] !== -1) continue;
    const stack: { u: number; p: number; idx: number }[] = [{ u: start, p: -1, idx: 0 }];
    disc[start] = low[start] = timer++;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const { u, p } = top;
      if (top.idx < adj[u].length) {
        const v = adj[u][top.idx++];
        if (v === p) continue;
        if (disc[v] === -1) {
          disc[v] = low[v] = timer++;
          stack.push({ u: v, p: u, idx: 0 });
        } else {
          if (disc[v] < low[u]) low[u] = disc[v];
        }
      } else {
        stack.pop();
        if (p !== -1) {
          if (low[u] < low[p]) low[p] = low[u];
          if (low[u] > disc[p]) bridges.add(bk(u, p));
        }
      }
    }
  }
  const ringAtom = Array<boolean>(n).fill(false);
  const ringBond = new Set<string>();
  for (let u = 0; u < n; u++) for (const v of adj[u]) {
    if (v <= u) continue;
    const k = bk(u, v);
    if (!bridges.has(k)) { ringBond.add(k); ringAtom[u] = true; ringAtom[v] = true; }
  }
  return { ringAtom, ringBond };
}

const LONE_PAIR = new Set(['N', 'O', 'S']);

interface Perceived { adj: number[][]; hyb: number[]; arom: boolean[]; ringAtom: boolean[]; ringBond: Set<string>; bondOrder: Map<string, number> }
const bk = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);

function dedupBonds(raw: MBond[]): MBond[] {
  const seen = new Map<string, MBond>();
  for (const b of raw) {
    const k = b.a < b.b ? `${b.a}_${b.b}` : `${b.b}_${b.a}`;
    const prev = seen.get(k);
    if (!prev || b.order > prev.order) seen.set(k, b);
  }
  return [...seen.values()];
}

function perceive(m: Mol): Perceived {
  const n = m.atoms.length;
  m.bonds = dedupBonds(m.bonds);
  const adj: number[][] = Array.from({ length: n }, () => []);
  const bondOrder = new Map<string, number>();
  for (const b of m.bonds) { adj[b.a].push(b.b); adj[b.b].push(b.a); bondOrder.set(bk(b.a, b.b), b.order); }
  const ord = (a: number, b: number) => bondOrder.get(bk(a, b))!;
  const heavyDeg = (i: number) => adj[i].length;
  const rings = findSmallRings(n, adj);
  const { ringAtom, ringBond } = findAllRingBonds(n, adj);

  // hybridization
  const hyb = m.atoms.map((a, i) => {
    const orders = adj[i].map((j) => ord(i, j));
    if (m.hasBondOrders) {
      // Only second-row C/N with triple or cumulated double bonds are linear sp (hyb=1); tetrahedral S(=O)2 / P(=O) are sp3.
      if ((a.el === 'C' || a.el === 'N') && (orders.includes(3) || orders.filter((o) => o === 2).length >= 2)) return 1;
      if ((a.el === 'C' || a.el === 'N' || a.el === 'O') && orders.some((o) => o === 2 || o === 1.5)) return 2;
      return 3; // conjugated lone-pair atoms are promoted below
    }
    const d = heavyDeg(i);
    if (a.el === 'C') return d >= 4 ? 3 : d === 3 ? 2 : 1;
    if (a.el === 'N') return d >= 4 ? 3 : d === 2 ? 2 : d === 1 ? 1 : 3;
    if (a.el === 'O') return d === 1 ? 2 : 3;
    return 3;
  });
  const sp2like = (j: number) =>
    hyb[j] <= 2 || ((m.atoms[j].el === 'S' || m.atoms[j].el === 'P') && adj[j].some((k) => m.atoms[k].el === 'O' && ord(j, k) === 2));
  if (m.hasBondOrders) m.atoms.forEach((a, i) => {
    if ((a.el === 'N' || a.el === 'O') && hyb[i] === 3 && adj[i].some(sp2like)) hyb[i] = 2; // conjugated lone pair (incl. sulfonamides/phosphoramides)
  });

  // aromaticity
  const arom = m.atoms.map((a) => a.arom);
  for (const r of rings) {
    if (r.length !== 5 && r.length !== 6) continue;
    let ok: boolean;
    if (m.hasBondOrders) {
      if (r.every((i, k) => ord(i, r[(k + 1) % r.length]) === 1.5)) ok = true;
      else {
        let e = 0;
        ok = r.every((i) => {
          const dbl = adj[i].find((j) => ord(i, j) === 2 || ord(i, j) === 1.5);
          if (dbl !== undefined) { if (ringAtom[dbl]) { e += 1; return true; } return m.atoms[i].el === 'C'; } // exocyclic C=X adds 0 pi electrons
          if ((LONE_PAIR.has(m.atoms[i].el) && !m.atoms[i].chg) || (m.atoms[i].el === 'N' && m.atoms[i].chg < 0 && adj[i].length === 2)) { e += 2; return true; }
          return false;
        }) && e === 6;
      }
    } else ok = r.every((i) => m.atoms[i].el !== 'H' && hyb[i] === 2 || (LONE_PAIR.has(m.atoms[i].el) && r.length === 5 && heavyDeg(i) >= 2));
    if (ok) for (const i of r) arom[i] = true;
  }
  return { adj, hyb, arom, ringAtom, ringBond, bondOrder };
}

// ---- Gasteiger-Marsili ----------------------------------------------------------------------------------------

// chi(q) = a + b q + c q^2, standard Gasteiger-Marsili (1980) parameters as used in OpenBabel/RDKit
const GP: Record<string, [number, number, number]> = {
  H: [7.17, 6.24, -0.56], C3: [7.98, 9.18, 1.88], C2: [8.79, 9.32, 1.51], C1: [10.39, 9.45, 0.73],
  N3: [11.54, 10.82, 1.36], N2: [12.87, 11.15, 0.85], N1: [15.68, 11.7, -0.27], O3: [14.18, 12.92, 1.39],
  O2: [17.07, 13.79, 0.47], F: [14.66, 13.85, 2.31], Cl: [11.0, 9.69, 1.35], Br: [10.08, 8.47, 1.16],
  I: [9.9, 7.96, 0.96], S: [10.14, 9.13, 1.38], P: [8.9, 8.24, 0.96],
};
export function gasteiger(els: string[], chg: number[], hyb: number[], adj: number[][], iters = 12): number[] {
  const par = els.map((e, i) => {
    const key = e === 'H' || e === 'F' || e === 'Cl' || e === 'Br' || e === 'I' || e === 'S' || e === 'P' ? e : e + hyb[i];
    return Object.hasOwn(GP, key) ? GP[key] : null;
  });
  const q = [...chg];
  let damp = 1;
  for (let it = 0; it < iters; it++) {
    damp *= 0.5;
    const chi = q.map((v, i) => (par[i] ? par[i]![0] + par[i]![1] * v + par[i]![2] * v * v : 0));
    const dq = new Array(q.length).fill(0);
    adj.forEach((nbs, i) => {
      if (!par[i]) return;
      for (const j of nbs) {
        if (j < i || !par[j]) continue;
        const [lo, hi] = chi[i] < chi[j] ? [i, j] : [j, i]; // lo = less electronegative, gives electrons
        const denom = els[lo] === 'H' ? 20.02 : par[lo]![0] + par[lo]![1] + par[lo]![2];
        const t = damp * (chi[hi] - chi[lo]) / denom;
        dq[hi] -= t; dq[lo] += t;
      }
    });
    for (let i = 0; i < q.length; i++) q[i] += dq[i];
  }
  return q;
}

// ---- typing + torsion tree ----------------------------------------------------------------------------------

function adType(m: Mol, p: Perceived, i: number, warnings?: string[]): string {
  const a = m.atoms[i], el = a.el;
  const nbs = p.adj[i], ord = (j: number) => p.bondOrder.get(bk(i, j))!;
  switch (el) {
    case 'C': return p.arom[i] ? 'A' : 'C';
    case 'N': {
      const hasH = nbs.some((j) => m.atoms[j].el === 'H');
      const nitrile = nbs.some((j) => ord(j) === 3);
      const anionicAcceptor = a.chg < 0 && !hasH && nbs.length <= 2;
      const imineLike = nbs.length === 2 && !hasH && a.chg <= 0 && nbs.some((j) => ord(j) === 2);
      const aromN = p.arom[i] && nbs.length === 2 && !hasH && a.chg <= 0;
      // Neutral aliphatic sp3 amines (R3N, R2NH, RNH2) retain an unconjugated lone pair -> H-bond acceptor (NA);
      // quaternary/protonated N+ (deg >= 4 or chg > 0) and conjugated amides/anilines/sulfonamides (hyb <= 2) stay N.
      const neutralSp3Amine = !a.chg && p.hyb[i] === 3 && nbs.length <= 3 && !p.arom[i];
      return nitrile || anionicAcceptor || imineLike || aromN || neutralSp3Amine ? 'NA' : 'N';
    }
    case 'O': return 'OA';
    case 'S': return p.arom[i] || (nbs.length === 1 && ord(nbs[0]) === 2) ? 'SA' : 'S';
    case 'Se': return 'S';
    case 'B':
    case 'Si':
      warnings?.push(`${el} approximated as C (AutoDock Vina has no ${el} parameter)`);
      return 'C';
    case 'H': return nbs.length && ['N', 'O', 'S', 'Se'].includes(m.atoms[nbs[0]].el) ? 'HD' : 'H';
    case 'P': case 'F': case 'Cl': case 'Br': case 'I': return el;
    case 'Mg': case 'Mn': case 'Zn': case 'Ca': case 'Fe': return el;
    default: throw new Error(`unsupported element ${el} in ligand`);
  }
}

export function prepareMolecule(text: string, format: MolFormat): ParsedLigand & { warnings: string[]; ad: string[] } {
  const m = format === 'sdf' ? parseSdf(text) : format === 'mol2' ? parseMol2(text) : parsePdb(text);
  const warnings: string[] = [];
  if (!m.atoms.some((a) => a.el === 'H')) warnings.push('input has no hydrogens: no donors (HD) and degraded Gasteiger charges; add hydrogens first');
  if (format === 'pdb') warnings.push('PDB has no bond orders: hybridization/aromaticity estimated from connectivity only');
  const p = perceive(m);
  const ad0 = m.atoms.map((_, i) => adType(m, p, i, warnings));
  const q0 = gasteiger(m.atoms.map((a) => a.el), m.atoms.map((a) => a.chg), p.hyb, p.adj);

  // merge non-polar hydrogens (charge goes to the parent carbon), as AutoDockTools does
  const keep = ad0.map((t) => t !== 'H');
  const charge = [...q0];
  ad0.forEach((t, i) => { if (t === 'H' && p.adj[i].length) charge[p.adj[i][0]] += q0[i]; });
  const newIdx = new Int32Array(ad0.length).fill(-1);
  let c = 0; keep.forEach((k, i) => { if (k) newIdx[i] = c++; });
  const idx = keep.map((k, i) => (k ? i : -1)).filter((i) => i >= 0);
  const N = idx.length;
  const adj = idx.map((i) => p.adj[i].filter((j) => keep[j]).map((j) => newIdx[j]));
  const ad = idx.map((i) => ad0[i]);
  if (!ad.some((t) => !adIsHydrogen(t))) throw new Error('ligand has no heavy atoms');
  const el = idx.map((i) => m.atoms[i].el);

  // rotatable bonds
  const heavyDeg = (i: number) => adj[i].filter((j) => !adIsHydrogen(ad[j])).length;
  const cand: [number, number][] = [];
  for (const b of m.bonds) {
    const a = newIdx[b.a], bb = newIdx[b.b];
    if (a < 0 || bb < 0 || b.order !== 1 || p.ringBond.has(bk(b.a, b.b))) continue;
    if (heavyDeg(a) < 2 || heavyDeg(bb) < 2) continue;
    if (p.hyb[b.a] === 1 || p.hyb[b.b] === 1) continue;
    if (!m.hasBondOrders && p.hyb[b.a] === 2 && p.hyb[b.b] === 2 && !(p.arom[b.a] && p.arom[b.b])) continue;
    // Freeze amides C(=O)-N, thioamides C(=S)-N, conjugated amidines/guanidines C(=N)-N, and PDB-format amides (C bonded to terminal O/S)
    const amideLike = (x: number, y: number) => {
      if (el[x] !== 'C' || el[y] !== 'N') return false;
      const cxIdx = idx[x], cyIdx = idx[y];
      if (m.hasBondOrders) {
        return p.adj[cxIdx].some((o) => {
          if (o === cyIdx) return false;
          const oel = m.atoms[o].el;
          const bo = p.bondOrder.get(bk(cxIdx, o));
          if ((oel === 'O' || oel === 'S') && bo === 2) return true;
          if (oel === 'N' && bo === 2 && p.hyb[cyIdx] === 2) return true; // amidine/guanidine
          return false;
        });
      }
      // PDB fallback (no bond orders): terminal O/S on sp2-like C indicates carbonyl/thiocarbonyl amide
      return p.hyb[cxIdx] === 2 && p.adj[cxIdx].some((o) => o !== cyIdx && (m.atoms[o].el === 'O' || m.atoms[o].el === 'S') && p.adj[o].length === 1);
    };
    if (amideLike(a, bb) || amideLike(bb, a)) continue;
    if (cand.length >= MAX_ROTATABLE_BONDS) throw new Error(`ligand exceeds ${MAX_ROTATABLE_BONDS} rotatable bonds`);
    cand.push([a, bb]);
  }
  // root = heavy atom nearest the centroid; child side of each bond = the side without the root
  const cx = idx.map((i) => m.atoms[i]);
  const cen = [0, 1, 2].map((k) => cx.reduce((s, a) => s + [a.x, a.y, a.z][k], 0) / N);
  let root = 0, best = Infinity;
  cx.forEach((a, i) => { const d = Math.hypot(a.x - cen[0], a.y - cen[1], a.z - cen[2]); if (!adIsHydrogen(ad[i]) && d < best) { best = d; root = i; } });
  const bonds: { a: number; b: number; moves: number[] }[] = [];
  for (const [u, v] of cand) {
    // BFS from v without crossing u-v
    const seen = new Set([v]); const st = [v];
    while (st.length) { const x = st.pop()!; for (const y of adj[x]) if (!seen.has(y) && !(x === v && y === u)) { seen.add(y); st.push(y); } }
    const [a, b, moves] = seen.has(root) ? [v, u, side2(adj, u, v)] : [u, v, [...seen]];
    bonds.push({ a, b, moves: moves.sort((x, y) => x - y) });
  }
  bonds.sort((x, y) => y.moves.length - x.moves.length); // larger subtree first = parent before child
  const xs = assignXs(ad, adj);
  const rot: RotatableBond[] = bonds.map((b) => ({ a: b.a, b: b.b, moves: Uint32Array.from(b.moves) }));
  const ligand: Ligand = {
    name: m.name,
    atoms: idx.map((i, k) => ({ x: m.atoms[i].x, y: m.atoms[i].y, z: m.atoms[i].z, charge: charge[i], ad: ad[k], type: xs[k] < 0 ? 'H' : XS_NAMES[xs[k]] })),
    rotatableBonds: rot,
  };
  return { ligand, numTors: vinaNumTors(ad, adj, bonds), neighbors: adj, warnings, ad };
}

/** Atoms reachable from `from` without crossing the bond from-other. */
function side2(adj: number[][], from: number, other: number): number[] {
  const seen = new Set([from]); const st = [from];
  while (st.length) { const x = st.pop()!; for (const y of adj[x]) if (!seen.has(y) && !(x === from && y === other)) { seen.add(y); st.push(y); } }
  return [...seen];
}

/** Per-atom Gasteiger charges and AD types before hydrogen merging (file atom order); used for validation. */
export function rawTyping(text: string, format: MolFormat) {
  const m = format === 'sdf' ? parseSdf(text) : format === 'mol2' ? parseMol2(text) : parsePdb(text);
  const p = perceive(m);
  return {
    els: m.atoms.map((a) => a.el), ad: m.atoms.map((_, i) => adType(m, p, i)), arom: p.arom,
    q: gasteiger(m.atoms.map((a) => a.el), m.atoms.map((a) => a.chg), p.hyb, p.adj),
  };
}
