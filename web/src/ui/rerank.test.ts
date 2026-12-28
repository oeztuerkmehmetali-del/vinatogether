import { describe, expect, it } from 'vitest';
import { correct, sizes } from './rerank';
import type { Ligand } from '../core/types';

const atom = (ad: string) => ({ x: 0, y: 0, z: 0, type: ad, ad, charge: 0 });

describe('size corrections', () => {
  it('counts heavy atoms and carbons without polar hydrogens', () => {
    const l: Ligand = { name: 'x', atoms: ['C', 'A', 'OA', 'HD', 'N', 'H'].map(atom), rotatableBonds: [] };
    expect(sizes(l)).toEqual({ heavy: 4, carbon: 2 });
  });
  it('N1 divides by heavy atoms and can flip the order raw gave', () => {
    const items = [{ affinity: -9, heavy: 36, carbon: 20 }, { affinity: -7, heavy: 14, carbon: 8 }];
    expect(correct('N0', items)).toEqual([-9, -7]);
    expect(correct('N1', items)).toEqual([-0.25, -0.5]);
  });
  it('N6 uses carbons; N5 is undefined for a ligand too small for the fit', () => {
    const items = [{ affinity: -6, heavy: 12, carbon: 6 }, { affinity: -3, heavy: 5, carbon: 2 }];
    expect(correct('N6', items)).toEqual([-1, -1.5]);
    const fq = correct('N5', items);
    expect(fq[0]).not.toBeNull(); expect(fq[1]).toBeNull();
  });
  it('N7 residuals sum to zero and remove a perfect size trend', () => {
    const items = [10, 20, 30].map((h) => ({ affinity: -0.2 * h, heavy: h, carbon: h }));
    correct('N7', items).forEach((r) => expect(r!).toBeCloseTo(0, 12));
  });
  it('N7 fits the line on the best poses and corrects every pose with it', () => {
    const best = [10, 20, 30].map((h) => ({ affinity: -0.2 * h, heavy: h, carbon: h }));
    const worse = { affinity: -0.2 * 20 + 1, heavy: 20, carbon: 20 }; // a weaker pose of the 20-atom ligand
    expect(correct('N7', [...best, worse], best)[3]).toBeCloseTo(1, 12); // one kcal/mol above the size trend; the extra pose did not move the line
  });
  it('N7 refuses a fit it cannot make', () => {
    expect(() => correct('N7', [{ affinity: -5, heavy: 10, carbon: 5 }, { affinity: -6, heavy: 10, carbon: 5 }, { affinity: -7, heavy: 10, carbon: 5 }])).toThrow(/at least 3/);
  });
  it('returns null on N1-N6 for non-negative clashing affinities so clashes rank last', () => {
    const items = [{ affinity: -8, heavy: 20, carbon: 12 }, { affinity: 2.5, heavy: 50, carbon: 30 }, { affinity: 0, heavy: 15, carbon: 8 }];
    for (const id of ['N1', 'N2', 'N3', 'N4', 'N5', 'N6']) {
      const out = correct(id, items);
      expect(out[0]).not.toBeNull();
      expect(out[1]).toBeNull();
      expect(out[2]).toBeNull();
    }
  });
});
