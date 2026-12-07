// Vina/qvina atom typing. Tables copied from scip-qvina src/lib/atom_constants.h; XS assignment mirrors
// model::assign_types / model::assign_bonds in model.cpp.

/** AutoDock4 types accepted in .pdbqt (index = AD_TYPE_*), with covalent radius (A) and element class. */
const AD_TABLE: Record<string, { cov: number; el: string }> = {
  C: { cov: 0.77, el: 'C' }, A: { cov: 0.77, el: 'C' }, N: { cov: 0.75, el: 'N' }, O: { cov: 0.73, el: 'O' },
  P: { cov: 1.06, el: 'P' }, S: { cov: 1.02, el: 'S' }, H: { cov: 0.37, el: 'H' }, F: { cov: 0.71, el: 'F' },
  I: { cov: 1.33, el: 'I' }, NA: { cov: 0.75, el: 'N' }, OA: { cov: 0.73, el: 'O' }, SA: { cov: 1.02, el: 'S' },
  HD: { cov: 0.37, el: 'H' }, Mg: { cov: 1.3, el: 'Met' }, Mn: { cov: 1.39, el: 'Met' }, Zn: { cov: 1.31, el: 'Met' },
  Ca: { cov: 1.74, el: 'Met' }, Fe: { cov: 1.25, el: 'Met' }, Cl: { cov: 0.99, el: 'Cl' }, Br: { cov: 1.14, el: 'Br' },
};
const NON_AD_METALS = new Set(['Cu', 'Na', 'K', 'Hg', 'Co', 'U', 'Cd', 'Ni']);
export const METAL_COVALENT_RADIUS = 1.75;
export const MAX_COVALENT_RADIUS = 1.74;

/** XS type names, order = XS_TYPE_* in atom_constants.h. `H` (hydrogens) has no XS type and never scores. */
export const XS_NAMES = ['C_H', 'C_P', 'N_P', 'N_D', 'N_A', 'N_DA', 'O_P', 'O_D', 'O_A', 'O_DA', 'S_P', 'P_P', 'F_H', 'Cl_H', 'Br_H', 'I_H', 'Met_D'] as const;
export const XS_RADII = [1.9, 1.9, 1.8, 1.8, 1.8, 1.8, 1.7, 1.7, 1.7, 1.7, 2.0, 2.1, 1.5, 1.8, 2.0, 2.2, 1.2];
const HYDROPHOBIC = new Set([0, 12, 13, 14, 15]);
const DONOR = new Set([3, 5, 7, 9, 16]);
const ACCEPTOR = new Set([4, 5, 8, 9]);
export const xsIsHydrophobic = (t: number) => HYDROPHOBIC.has(t);
export const xsHBondPossible = (a: number, b: number) =>
  (DONOR.has(a) && ACCEPTOR.has(b)) || (DONOR.has(b) && ACCEPTOR.has(a));
export const xsIsPolar = (t: number) => DONOR.has(t) || ACCEPTOR.has(t);

export interface AdInfo { cov: number; el: string; metalXs: boolean }

/** Throws on a type qvina would reject ("not a valid AutoDock type"). */
export function adInfo(name: string): AdInfo {
  const n = name === 'Se' ? 'S' : name;
  const t = Object.hasOwn(AD_TABLE, n) ? AD_TABLE[n] : undefined;
  if (t) return { ...t, metalXs: t.el === 'Met' };
  if (NON_AD_METALS.has(name)) return { cov: METAL_COVALENT_RADIUS, el: 'Met', metalXs: true };
  throw new Error(`"${name}" is not a valid AutoDock atom type (case-sensitive)`);
}

export const adIsHydrogen = (ad: string) => ad === 'H' || ad === 'HD';
// ad_is_heteroatom: everything except A, C, H, HD; metals count too (xs == Met_D)
const adIsHetero = (ad: string) => !(ad === 'A' || ad === 'C' || ad === 'H' || ad === 'HD');

/**
 * XS index per atom (-1 for hydrogens), from AD types and the bond graph (model::assign_types).
 * `neighbors[i]` lists bonded atom indices.
 */
export function assignXs(ad: string[], neighbors: number[][]): Int8Array {
  const xs = new Int8Array(ad.length).fill(-1);
  for (let i = 0; i < ad.length; i++) {
    const a = ad[i];
    const info = adInfo(a);
    const nb = neighbors[i];
    const acceptor = a === 'OA' || a === 'NA';
    const donor = info.el === 'Met' || nb.some((j) => ad[j] === 'HD');
    const pick = (p: number, d: number, acc: number, da: number) => (acceptor && donor ? da : acceptor ? acc : donor ? d : p);
    switch (info.el) {
      case 'C': xs[i] = nb.some((j) => adIsHetero(ad[j]) || adInfo(ad[j]).el === 'Met') ? 1 : 0; break;
      case 'N': xs[i] = pick(2, 3, 4, 5); break;
      case 'O': xs[i] = pick(6, 7, 8, 9); break;
      case 'S': xs[i] = 10; break;
      case 'P': xs[i] = 11; break;
      case 'F': xs[i] = 12; break;
      case 'Cl': xs[i] = 13; break;
      case 'Br': xs[i] = 14; break;
      case 'I': xs[i] = 15; break;
      case 'Met': xs[i] = 16; break;
    }
  }
  return xs;
}

/**
 * Bonds from geometry exactly as model::assign_bonds: i-j bonded when r < 1.1*(cov_i+cov_j) and no third atom c
 * (itself within reach of i) is closer to both than they are to each other. `fixedPair(i,j)` is false for atom
 * pairs that move relative to each other (different torsion-tree segments); those are never bonded.
 */
export function bondsByDistance(
  ad: string[], xyz: Float64Array, fixedPair: (i: number, j: number) => boolean = () => true,
): number[][] {
  const n = ad.length;
  const cov = ad.map((a) => adInfo(a).cov);
  const cell = 1.1 * (MAX_COVALENT_RADIUS + MAX_COVALENT_RADIUS);
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const cells = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const k = key(xyz[3 * i], xyz[3 * i + 1], xyz[3 * i + 2]);
    (cells.get(k) ?? cells.set(k, []).get(k)!).push(i);
  }
  const d2 = (i: number, j: number) => {
    const dx = xyz[3 * i] - xyz[3 * j], dy = xyz[3 * i + 1] - xyz[3 * j + 1], dz = xyz[3 * i + 2] - xyz[3 * j + 2];
    return dx * dx + dy * dy + dz * dz;
  };
  const nb: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const cx = Math.floor(xyz[3 * i] / cell), cy = Math.floor(xyz[3 * i + 1] / cell), cz = Math.floor(xyz[3 * i + 2] / cell);
    const reach2 = (1.1 * (cov[i] + MAX_COVALENT_RADIUS)) ** 2;
    const relevant: number[] = [];
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) for (let z = cz - 1; z <= cz + 1; z++)
      for (const j of cells.get(`${x},${y},${z}`) ?? [])
        if (j !== i && fixedPair(i, j) && d2(i, j) < reach2) relevant.push(j);
    for (const j of relevant) {
      if (j <= i) continue;
      const r2 = d2(i, j);
      if (r2 >= (1.1 * (cov[i] + cov[j])) ** 2) continue;
      if (relevant.some((c) => c !== j && fixedPair(j, c) && d2(i, c) < r2 && d2(j, c) < r2)) continue;
      nb[i].push(j); nb[j].push(i);
    }
  }
  return nb;
}
