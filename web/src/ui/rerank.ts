import type { Ligand } from '../core/types';

/** Size corrections applied after docking, to re-rank the ligands of one receptor. View only: the docked affinities are never changed.
 *  Lower is better, as for the raw affinity (kcal/mol, negative). */
export interface Correction { id: string; label: string; hint: string }

export const CORRECTIONS: Correction[] = [
  { id: 'N0', label: 'N0 raw (as docked)', hint: 'No correction: the docked affinity.' },
  { id: 'N1', label: 'N1 LE', hint: 'Ligand efficiency: affinity / heavy atoms (Pan 2003; Hopkins 2004; lower is better).' },
  { id: 'N2', label: 'N2 SILE', hint: 'Affinity / heavy atoms^0.3 (Nissink 2009; lower is better).' },
  { id: 'N3', label: 'N3 sqrt-N', hint: 'Affinity / heavy atoms^0.5 (Jacobsson & Karlen 2006; lower is better).' },
  { id: 'N4', label: 'N4 cbrt-N', hint: 'Affinity / heavy atoms^(1/3) (Jacobsson & Karlen 2006; lower is better).' },
  { id: 'N5', label: 'N5 FQ', hint: 'Fit quality: LE / size-dependent LE scale (Reynolds 2007, 2008); not defined below 10 heavy atoms (lower is better).' },
  { id: 'N6', label: 'N6 NoC-eff', hint: 'Affinity / carbon atoms (Garcia-Sosa 2010; lower is better).' },
  { id: 'N7', label: 'N7 HA-resid', hint: 'Residual of an ordinary-least-squares fit of affinity on heavy atoms across all docked ligands (lower is better; needs 3 ligands of at least 2 sizes).' },
];

/** Heavy atoms and carbons of a docked ligand (polar hydrogens are the H / HD types and do not count). */
export function sizes(l: Ligand): { heavy: number; carbon: number } {
  let heavy = 0, carbon = 0;
  for (const a of l.atoms) {
    const t = a.ad ?? a.type;
    if (t === 'H' || t === 'HD' || t === 'HS') continue;
    heavy++;
    if (t === 'C' || t === 'A' || t === 'C_H' || t === 'C_P') carbon++;
  }
  return { heavy, carbon };
}

const leScale = (n: number) => 0.0715 + 7.5328 / n + 25.7079 / n ** 2 - 361.4722 / n ** 3;

export interface Item { affinity: number; heavy: number; carbon: number }

/** Corrected value per item (null = not defined for it: it ranks last). Throws on an unknown id or an N7 fit that cannot be made.
 *  `fit`: the items the N7 line is fitted on (the best pose of each ligand) when `items` also holds the other poses. */
export function correct(id: string, items: Item[], fit: Item[] = items): Array<number | null> {
  const safe = (f: (i: Item) => number): Array<number | null> => items.map((i) => {
    // Non-negative clashing scores cannot be meaningfully normalised by size: dividing positive energy by larger N_HA would make clashes look better.
    if (!Number.isFinite(i.affinity) || i.affinity >= 0) return null;
    const v = f(i);
    return Number.isFinite(v) ? v : null;
  });
  switch (id) {
    case 'N0': return items.map((i) => i.affinity);
    case 'N1': return safe((i) => i.affinity / i.heavy);
    case 'N2': return safe((i) => i.affinity / i.heavy ** 0.3);
    case 'N3': return safe((i) => i.affinity / i.heavy ** 0.5);
    case 'N4': return safe((i) => i.affinity / i.heavy ** (1 / 3));
    case 'N5': return safe((i) => { if (i.heavy < 10) return NaN; const s = leScale(i.heavy); return s > 0 ? i.affinity / i.heavy / s : NaN; });
    case 'N6': return safe((i) => i.affinity / i.carbon);
    case 'N7': {
      const n = fit.length, mx = fit.reduce((s, i) => s + i.heavy, 0) / n, my = fit.reduce((s, i) => s + i.affinity, 0) / n;
      const sxx = fit.reduce((s, i) => s + (i.heavy - mx) ** 2, 0);
      if (n < 3 || sxx === 0) throw new Error('N7 needs at least 3 docked ligands of at least 2 different sizes');
      const b = fit.reduce((s, i) => s + (i.heavy - mx) * (i.affinity - my), 0) / sxx;
      return items.map((i) => i.affinity - (my + b * (i.heavy - mx)));
    }
    default: throw new Error(`unknown correction ${id}`);
  }
}
