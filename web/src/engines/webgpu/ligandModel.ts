// Host-side ligand preprocessing for the WebGPU engine: Vina XS typing, bond graph, torsion-tree frames,
// intramolecular pair list. Mirrors scip-qvina model.cpp (assign_bonds / assign_types / initialize_pairs)
// and tree.h (frames). Pure TS, no WebGPU dependency, so the harness can reuse it for a CPU reference.
import type { GridSet, Ligand } from '../../core/types';

export const XS_NAMES = ['C_H', 'C_P', 'N_P', 'N_D', 'N_A', 'N_DA', 'O_P', 'O_D', 'O_A', 'O_DA', 'S_P', 'P_P', 'F_H', 'Cl_H', 'Br_H', 'I_H', 'Met_D'] as const;
const XS_RADIUS: Record<string, number> = { C_H: 1.9, C_P: 1.9, N_P: 1.8, N_D: 1.8, N_A: 1.8, N_DA: 1.8, O_P: 1.7, O_D: 1.7, O_A: 1.7, O_DA: 1.7, S_P: 2.0, P_P: 2.1, F_H: 1.5, Cl_H: 1.8, Br_H: 2.0, I_H: 2.2, Met_D: 1.2 };
const COVALENT: Record<string, number> = { C: 0.77, N: 0.75, O: 0.73, S: 1.02, P: 1.06, H: 0.37, F: 0.71, I: 1.33, Cl: 0.99, Br: 1.14, Met: 1.75 };
const METALS = new Set(['Mg', 'Mn', 'Zn', 'Ca', 'Fe']);

export const FLAG_HYDROPHOBIC = 1, FLAG_DONOR = 2, FLAG_ACCEPTOR = 4;

/** Element class of an AD4 type ("A","NA","HD","Zn"...) or an XS name ("C_H"). */
function element(type: string): string {
  if (type.includes('_')) return type.split('_')[0];
  if (type === 'A') return 'C';
  if (type === 'NA') return 'N';
  if (type === 'OA') return 'O';
  if (type === 'SA') return 'S';
  if (type === 'HD') return 'H';
  if (METALS.has(type)) return 'Met';
  return type;
}

export interface TypedAtoms {
  el: string[];
  /** XS type name per atom, '' for hydrogens (never scored, like Vina). */
  xs: string[];
  bonds: number[][];
}

/** Bond detection + XS typing for any atom list (ligand or receptor). `type` may be AD4 or XS names. */
export function assignTypes(
  atoms: { x: number; y: number; z: number; type: string }[],
  fixedPair: (i: number, j: number) => boolean = () => true,
): TypedAtoms {
  const n = atoms.length;
  const el = atoms.map(a => element(a.type));
  const bonds: number[][] = Array.from({ length: n }, () => []);
  const cr = el.map(e => (Object.hasOwn(COVALENT, e) ? COVALENT[e] : 1.75));
  const d2 = (i: number, j: number) => (atoms[i].x - atoms[j].x) ** 2 + (atoms[i].y - atoms[j].y) ** 2 + (atoms[i].z - atoms[j].z) ** 2;
  // cell list: bonds are < 1.1 * (2 * 1.75) = 3.85 A (mirrors model::assign_bonds with fixedPair & triangle screen)
  const cell = 4, cells = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  atoms.forEach((a, i) => { const k = key(a.x, a.y, a.z); (cells.get(k) ?? cells.set(k, []).get(k)!).push(i); });
  for (let i = 0; i < n; i++) {
    const a = atoms[i];
    const cx = Math.floor(a.x / cell), cy = Math.floor(a.y / cell), cz = Math.floor(a.z / cell);
    const reach2 = (1.1 * (cr[i] + 1.75)) ** 2;
    const relevant: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of cells.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
        if (j !== i && fixedPair(i, j) && d2(i, j) < reach2) relevant.push(j);
      }
    }
    for (const j of relevant) {
      if (j <= i) continue;
      const r2 = d2(i, j);
      if (r2 >= (1.1 * (cr[i] + cr[j])) ** 2) continue;
      if (relevant.some((c) => c !== j && fixedPair(j, c) && d2(i, c) < r2 && d2(j, c) < r2)) continue;
      bonds[i].push(j); bonds[j].push(i);
    }
  }
  const xs = atoms.map((a, i) => {
    if (Object.hasOwn(XS_RADIUS, a.type)) return a.type;
    if (a.type.includes('_')) throw new Error(`webgpu: unsupported XS atom type '${a.type}'`);
    const e = el[i];
    const bondedHD = bonds[i].some(j => atoms[j].type === 'HD');
    const hetero = bonds[i].some(j => !['C', 'H'].includes(el[j]) );
    const acceptor = a.type === 'OA' || a.type === 'NA';
    const donor = e === 'Met' || bondedHD;
    switch (e) {
      case 'H': return '';
      case 'C': return hetero ? 'C_P' : 'C_H';
      case 'N': return acceptor && donor ? 'N_DA' : acceptor ? 'N_A' : donor ? 'N_D' : 'N_P';
      case 'O': return acceptor && donor ? 'O_DA' : acceptor ? 'O_A' : donor ? 'O_D' : 'O_P';
      case 'S': return 'S_P';
      case 'P': return 'P_P';
      case 'F': return 'F_H';
      case 'Cl': return 'Cl_H';
      case 'Br': return 'Br_H';
      case 'I': return 'I_H';
      case 'Met': return 'Met_D';
      default: throw new Error(`webgpu: unsupported atom type '${a.type}'`);
    }
  });
  return { el, xs, bonds };
}

export function xsRadius(xs: string): number { return XS_RADIUS[xs]; }
export function xsFlags(xs: string): number {
  let f = 0;
  if (['C_H', 'F_H', 'Cl_H', 'Br_H', 'I_H'].includes(xs)) f |= FLAG_HYDROPHOBIC;
  if (['N_D', 'N_DA', 'O_D', 'O_DA', 'Met_D'].includes(xs)) f |= FLAG_DONOR;
  if (['N_A', 'N_DA', 'O_A', 'O_DA'].includes(xs)) f |= FLAG_ACCEPTOR;
  return f;
}

export const MAX_TORSIONS = 32; // per-atom frame membership is one u32 bitmask
export const MAX_ATOMS = 256;   // larger macromolecular ligands fall back cleanly to CPU WebAssembly
export const MAX_PAIRS = 16384;

export interface LigandTables {
  natoms: number;
  ntors: number;
  /** qvina's fractional num_tors used by the conf-independent divisor (differs from ntors). */
  numTors: number;
  /** Per atom: local coords relative to the owning frame origin (3), owner frame (root = ntors). */
  local: Float32Array;
  owner: Uint32Array;
  mask: Uint32Array;
  /** grid map index, -1 = not scored against the grid (hydrogens). */
  gtype: Int32Array;
  radius: Float32Array;
  flags: Uint32Array;
  /** Per torsion k (sorted parents first): parent frame (-1 = root), origin relative to parent origin, axis relative to parent. */
  parent: Int32Array;
  relOrigin: Float32Array;
  relAxis: Float32Array;
  /** Intramolecular pairs (i, j) flattened. */
  pairs: Uint32Array;
  /** Input geometry -> identity conf: [pos(3), quat(4), tors(ntors)]. */
  initialConf: Float32Array;
  rootOrigin: [number, number, number];
  /** sqrt(mean |x - rootOrigin|^2) over heavy atoms (Vina gyration_radius). */
  gyration: number;
  xs: string[];
  /** Torsion index per input rotatableBond (sorted order), for tests. */
  order: number[];
}

export function buildLigandTables(lig: Ligand, grids: GridSet): LigandTables {
  const n = lig.atoms.length;
  if (n < 1 || n > MAX_ATOMS) throw new Error(`webgpu: ligand has ${n} atoms (supported 1..${MAX_ATOMS})`);
  for (let i = 0; i < n; i++) {
    const a = lig.atoms[i];
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z))
      throw new Error(`webgpu: non-finite coordinates on atom ${i}`);
  }
  const T = lig.rotatableBonds.length;
  if (T > MAX_TORSIONS) throw new Error(`webgpu: ligand has ${T} torsions, max ${MAX_TORSIONS}`);
  for (let k = 0; k < T; k++) {
    const rb = lig.rotatableBonds[k];
    if (!Number.isInteger(rb.a) || rb.a < 0 || rb.a >= n || !Number.isInteger(rb.b) || rb.b < 0 || rb.b >= n || rb.a === rb.b)
      throw new Error(`webgpu: rotatable bond ${k} has invalid axis indices`);
    for (let m = 0; m < rb.moves.length; m++) {
      const idx = rb.moves[m];
      if (!Number.isInteger(idx) || idx < 0 || idx >= n) throw new Error(`webgpu: rotatable bond ${k} moves index out of bounds`);
    }
  }
  // mobility: a pair varies iff some torsion separates it; axis atoms a,b never change distance to anything
  const moveSets = lig.rotatableBonds.map(rb => new Set<number>(rb.moves));
  const mobile = (i: number, j: number) => {
    for (let k = 0; k < T; k++) {
      const rb = lig.rotatableBonds[k];
      if (i === rb.a || i === rb.b || j === rb.a || j === rb.b) continue;
      if (moveSets[k].has(i) !== moveSets[k].has(j)) return true;
    }
    return false;
  };
  const { xs, bonds, el } = assignTypes(lig.atoms, (i, j) => !mobile(i, j));
  if (!el.some((e) => e !== 'H')) throw new Error('webgpu: ligand has no heavy atoms');
  const P = lig.atoms.map(a => [a.x, a.y, a.z]);

  // frames: child side sets including the axis-child atom b; parents have strictly larger sets
  const sets = lig.rotatableBonds.map(rb => { const s = new Set<number>(rb.moves); s.add(rb.b); return s; });
  const order = [...sets.keys()].sort((p, q) => sets[q].size - sets[p].size || p - q);
  const owner = new Array<number>(n).fill(T);
  for (let k = 0; k < T; k++) // order is descending by branch size => nested child (smaller) overwrites parent last
    for (const i of sets[order[k]]) owner[i] = k;
  const rootAtom = Math.max(0, owner.indexOf(T));
  const origin = (f: number) => (f === T ? P[rootAtom] : P[lig.rotatableBonds[order[f]].b]);

  const parent = new Int32Array(T), relOrigin = new Float32Array(3 * T), relAxis = new Float32Array(3 * T);
  for (let k = 0; k < T; k++) {
    const rb = lig.rotatableBonds[order[k]];
    const pf = owner[rb.a];
    if (pf !== T && pf >= k) throw new Error('webgpu: torsion tree is not nested');
    parent[k] = pf === T ? -1 : pf;
    const po = origin(pf), ob = P[rb.b];
    const ax = [ob[0] - P[rb.a][0], ob[1] - P[rb.a][1], ob[2] - P[rb.a][2]];
    const len = Math.hypot(ax[0], ax[1], ax[2]);
    if (!(len >= 1e-6)) throw new Error(`webgpu: zero-length rotatable bond axis (${rb.a}-${rb.b})`);
    for (let d = 0; d < 3; d++) { relOrigin[3 * k + d] = ob[d] - po[d]; relAxis[3 * k + d] = ax[d] / len; }
  }
  const local = new Float32Array(3 * n), mask = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const o = origin(owner[i]);
    for (let d = 0; d < 3; d++) local[3 * i + d] = P[i][d] - o[d];
    for (let k = 0; k < T; k++) if (sets[order[k]].has(i)) mask[i] |= 1 << k;
  }
  const near = (i: number) => { // atoms within 3 bonds (Vina bonded_to(i, 3))
    const seen = new Set([i]); let fr = [i];
    for (let d = 0; d < 3; d++) { const nx: number[] = []; for (const a of fr) for (const b of bonds[a]) if (!seen.has(b)) { seen.add(b); nx.push(b); } fr = nx; }
    return seen;
  };
  const pairs: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!xs[i]) continue;
    const nb = near(i);
    for (let j = i + 1; j < n; j++) if (xs[j] && !nb.has(j) && mobile(i, j)) pairs.push(i, j);
  }
  if (pairs.length / 2 > MAX_PAIRS) throw new Error(`webgpu: ligand has ${pairs.length / 2} mobile pairs, max ${MAX_PAIRS}`);

  const gtype = new Int32Array(n), radius = new Float32Array(n), flags = new Uint32Array(n);
  xs.forEach((t, i) => {
    if (!t) { gtype[i] = -1; return; }
    const g = grids.types.indexOf(t);
    if (g < 0) throw new Error(`webgpu: grid has no map for ligand atom type ${t} (atom ${i}); grid types: ${grids.types.join(',')}`);
    gtype[i] = g; radius[i] = xsRadius(t); flags[i] = xsFlags(t);
  });
  let acc = 0, cnt = 0;
  for (let i = 0; i < n; i++) if (el[i] !== 'H') { acc += (P[i][0] - P[rootAtom][0]) ** 2 + (P[i][1] - P[rootAtom][1]) ** 2 + (P[i][2] - P[rootAtom][2]) ** 2; cnt++; }

  // qvina conf_independent_inputs::num_tors: 0.5 per heavy end of each rotatable bond whose far end is heavy with > 1 heavy neighbours
  const heavyN = (i: number) => bonds[i].filter(j => el[j] !== 'H').length;
  let numTors = 0;
  for (const rb of lig.rotatableBonds)
    for (const [x, y] of [[rb.a, rb.b], [rb.b, rb.a]])
      if (el[x] !== 'H' && el[y] !== 'H' && heavyN(y) > 1) numTors += 0.5;
  const initialConf = new Float32Array(7 + T);
  initialConf.set(P[rootAtom], 0); initialConf[3] = 1;
  return {
    natoms: n, ntors: T, numTors, local, owner: Uint32Array.from(owner), mask, gtype, radius, flags, parent, relOrigin, relAxis,
    pairs: Uint32Array.from(pairs), initialConf, rootOrigin: P[rootAtom] as [number, number, number],
    gyration: cnt ? Math.sqrt(acc / cnt) : 0, xs, order,
  };
}

/** Vina conf-independent term: e / (1 + w * ntors / 5), w = 0.1 * (1.923 + 1). */
export const torsionDivisor = (ntors: number) => 1 + (0.1 * (1.923 + 1) * ntors) / 5;
