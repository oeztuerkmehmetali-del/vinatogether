// Intramolecular ligand pair energy, following model::initialize_pairs / eval_intramolecular (qvina):
// pairs (i<j) that move relative to each other (different torsion-tree segments, except an axis atom vs its child
// segment), not within 3 bonds of each other along the bond graph (1-2, 1-3, 1-4 excluded), both typed (hydrogens
// never score), r < 8 A, same Vina terms and weights as the grid, no curl.
import type { Ligand } from '../core/types';
import { XS_NAMES } from './atomTypes';
import { CUTOFF, pairEnergy, pairEnergyQvinaTable, softCap } from './grid';

export interface IntraPairs { a: Int32Array; b: Int32Array; ta: Int8Array; tb: Int8Array }

export function buildIntraPairs(ligand: Ligand, neighbors: number[][]): IntraPairs {
  const n = ligand.atoms.length;
  // A pair moves relative to each other iff some torsion separates them; both axis atoms (a, b) lie on the rotation axis
  // and remain strictly rigid relative to the parent segment (model::initialize_pairs / parse_pdbqt.cpp).
  const moveSets = ligand.rotatableBonds.map((rb) => {
    const s = new Uint8Array(n);
    for (const m of rb.moves) s[m] = 1;
    return { a: rb.a, b: rb.b, s };
  });
  const movesRelative = (i: number, j: number): boolean =>
    moveSets.some(({ a, b, s }) => i !== a && i !== b && j !== a && j !== b && s[i] !== s[j]);
  const xs = ligand.atoms.map((a) => XS_NAMES.indexOf(a.type as (typeof XS_NAMES)[number]));
  const A: number[] = [], B: number[] = [];
  for (let i = 0; i < n; i++) {
    if (xs[i] < 0) continue;
    const near = new Set<number>([i]);                       // bonded_to(i, 3)
    let frontier = [i];
    for (let d = 0; d < 3; d++) {
      const next: number[] = [];
      for (const f of frontier) for (const g of neighbors[f]) if (!near.has(g)) { near.add(g); next.push(g); }
      frontier = next;
    }
    for (let j = i + 1; j < n; j++) if (xs[j] >= 0 && !near.has(j) && movesRelative(i, j)) { A.push(i); B.push(j); }
  }
  return {
    a: Int32Array.from(A), b: Int32Array.from(B),
    ta: Int8Array.from(A, (i) => xs[i]), tb: Int8Array.from(B, (j) => xs[j]),
  };
}

/** Sum of weighted Vina pair energies over the intramolecular pairs; xyz is 3*n Angstrom. `v` is qvina's per-pair cap (1000 in score_only, Infinity = none); `qvinaTable` uses qvina's r^2 step table. */
export function intraEnergy(p: IntraPairs, xyz: ArrayLike<number>, v = Infinity, qvinaTable = false): number {
  let e = 0;
  for (let k = 0; k < p.a.length; k++) {
    const i = 3 * p.a[k], j = 3 * p.b[k];
    const r = Math.hypot(xyz[i] - xyz[j], xyz[i + 1] - xyz[j + 1], xyz[i + 2] - xyz[j + 2]);
    if (r < CUTOFF) e += softCap(qvinaTable ? pairEnergyQvinaTable(p.ta[k], p.tb[k], r * r) : pairEnergy(p.ta[k], p.tb[k], r), v);
  }
  return e;
}
