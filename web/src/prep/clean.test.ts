import { describe, expect, it } from 'vitest';
import { cleanReceptor } from './clean';

const a = (rec: string, serial: number, name: string, resn: string, num: number, x: number, alt = ' ') =>
  `${rec.padEnd(6)}${String(serial).padStart(5)} ${name.padEnd(4)}${alt}${resn} A${String(num).padStart(4)}    ${x.toFixed(3).padStart(8)}   0.000   0.000  1.00  0.00`;

describe('cleanReceptor', () => {
  const pdb = [
    a('ATOM', 1, 'CA', 'ALA', 1, 0), a('ATOM', 2, 'CA', 'GLY', 2, 3.8), a('ATOM', 3, 'CA', 'SER', 5, 20),
    a('ATOM', 4, 'N', 'SER', 5, 21, 'A'), a('ATOM', 4, 'N', 'SER', 5, 21, 'B'), a('HETATM', 5, 'O', 'HOH', 100, 5), a('HETATM', 6, 'C1', 'LIG', 200, 6),
    a('HETATM', 7, 'ZN', 'ZN', 300, 7), 'ENDMDL', a('ATOM', 8, 'CA', 'ALA', 9, 9),
  ].join('\n');
  const r = cleanReceptor(pdb);
  it('drops waters, ligands and second altlocs, keeps protein and metal ions, first model only', () => {
    expect(r.text.split('\n').filter((l) => /^(ATOM|HETATM)/.test(l))).toHaveLength(5);
    expect(r.report).toMatchObject({ waters: 1, altlocs: 1, removedHeterogens: ['LIG'] });
  });
  it('reports chain breaks from numbering gaps and CA distance', () => expect(r.report.chainBreaks).toEqual(['A:2-5']));
  it('keeps the halide and Hg ions the scorer knows (same list as protonate)', () => {
    const t = cleanReceptor([a('ATOM', 1, 'CA', 'ALA', 1, 0), a('HETATM', 2, 'CL', 'CL', 101, 5), a('HETATM', 3, 'HG', 'HG', 102, 6), a('HETATM', 4, 'C1', 'LIG', 103, 7)].join('\n'));
    expect(t.text).toMatch(/ CL A 101/);
    expect(t.text).toMatch(/ HG A 102/);
    expect(t.report.removedHeterogens).toEqual(['LIG']);
  });
  it('turns selenomethionine into methionine and keeps the higher-occupancy altloc', () => {
    const mse = a('HETATM', 1, 'SE', 'MSE', 1, 0);
    const lo = a('ATOM', 2, 'CB', 'ALA', 2, 3).replace('1.00', '0.30').replace(/^(.{16}) /, '$1A'), hi = a('ATOM', 3, 'CB', 'ALA', 2, 4).replace('1.00', '0.70').replace(/^(.{16}) /, '$1B');
    const t = cleanReceptor([mse, lo, hi].join('\n'));
    expect(t.text).toMatch(/^ATOM\s+1\s+SD\s+MET/m);
    expect(t.text).toContain('   4.000');
    expect(t.text).not.toContain('   3.000');
    expect(t.report).toMatchObject({ mse: 1, altlocs: 1 });
  });
  it('preserves PTMs (PTR), catalytic cofactors (HEM), PROPKA residues (ASH/HSD), and blanks altloc column', () => {
    const ptr = a('HETATM', 1, 'CA', 'PTR', 10, 1.0);
    const hem = a('HETATM', 2, 'FE', 'HEM', 200, 5.0);
    const ash = a('ATOM', 3, 'CA', 'ASH', 11, 4.8);
    const altA = a('ATOM', 4, 'CB', 'SER', 12, 8.0, 'A').replace('1.00', '0.80');
    const altB = a('ATOM', 5, 'CB', 'SER', 12, 9.0, 'B').replace('1.00', '0.20');
    const t = cleanReceptor([ptr, hem, ash, altA, altB].join('\n'));
    expect(t.text).toMatch(/^ATOM\s+1\s+CA\s+PTR/m);
    expect(t.text).toMatch(/^HETATM\s+2\s+FE\s+HEM/m);
    expect(t.text).toMatch(/^ATOM\s+3\s+CA\s+ASH/m);
    expect(t.text).toMatch(/^ATOM\s+4\s+CB\s+ SER/m); // col 17 blanked
    expect(t.report.removedHeterogens).toEqual([]);
  });
});
