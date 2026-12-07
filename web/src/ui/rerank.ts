import type { Ligand } from '../core/types';

/** Size corrections applied after docking, to re-rank the ligands of one receptor. View only: the docked affinities are never changed.
 *  Formulas and sources: c11c21c61 scripts/helix_c1/normalize.py. Lower is better, as for the raw affinity (kcal/mol, negative).
 *  Not offered: N07 W-eff (needs the bond graph; the docked ligand does not carry it), N08 MASC (z across several receptors; one receptor here),
 *  N10 LLE (needs clogP). */
export interface Correction { id: string; label: string; hint: string }

export const CORRECTIONS: Correction[] = [
  { id: 'N00', label: 'N00 raw (as docked)', hint: 'No correction: the docked affinity.' },
  { id: 'N01', label: 'N01 LE', hint: 'Ligand efficiency: affinity / heavy atoms (Pan 2003).' },
  { id: 'N02', label: 'N02 SILE', hint: 'Affinity / heavy atoms^0.3 (Nissink 2009).' },
  { id: 'N03', label: 'N03 sqrt-N', hint: 'Affinity / heavy atoms^0.5 (Jacobsson & Karlen 2006).' },
  { id: 'N04', label: 'N04 cbrt-N', hint: 'Affinity / heavy atoms^(1/3) (Jacobsson & Karlen 2006).' },
  { id: 'N05', label: 'N05 FQ', hint: 'Fit quality: LE / size-dependent LE scale (Reynolds 2007); not defined below about 10 heavy atoms.' },
  { id: 'N06', label: 'N06 NoC-eff', hint: 'Affinity / carbon atoms (Garcia-Sosa 2010).' },
  { id: 'N09', label: 'N09 HA-resid', hint: 'Residual of a straight-line fit of affinity on heavy atoms across all docked ligands (Carta 2007); needs 3 ligands of at least 2 sizes.' },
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

/** Corrected value per item (null = not defined for it: it ranks last). Throws on an unknown id or an N09 fit that cannot be made.
 *  `fit`: the items the N09 line is fitted on (the best pose of each ligand) when `items` also holds the other poses. */
export function correct(id: string, items: Item[], fit: Item[] = items): Array<number | null> {
  const safe = (f: (i: Item) => number): Array<number | null> => items.map((i) => { const v = f(i); return Number.isFinite(v) ? v : null; });
  switch (id) {
    case 'N00': return items.map((i) => i.affinity);
    case 'N01': return safe((i) => i.affinity / i.heavy);
    case 'N02': return safe((i) => i.affinity / i.heavy ** 0.3);
    case 'N03': return safe((i) => i.affinity / i.heavy ** 0.5);
    case 'N04': return safe((i) => i.affinity / i.heavy ** (1 / 3));
    case 'N05': return safe((i) => { const s = leScale(i.heavy); return s > 0 ? i.affinity / i.heavy / s : NaN; });
    case 'N06': return safe((i) => i.affinity / i.carbon);
    case 'N09': {
      const n = fit.length, mx = fit.reduce((s, i) => s + i.heavy, 0) / n, my = fit.reduce((s, i) => s + i.affinity, 0) / n;
      const sxx = fit.reduce((s, i) => s + (i.heavy - mx) ** 2, 0);
      if (n < 3 || sxx === 0) throw new Error('N09 needs at least 3 docked ligands of at least 2 different sizes');
      const b = fit.reduce((s, i) => s + (i.heavy - mx) * (i.affinity - my), 0) / sxx;
      return items.map((i) => i.affinity - (my + b * (i.heavy - mx)));
    }
    default: throw new Error(`unknown correction ${id}`);
  }
}
