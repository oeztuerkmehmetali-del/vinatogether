import { describe, expect, it } from 'vitest';
import { parseReceptor } from './api';
import { pdbElement, receptorFromPdb } from './protonate';

const line = (rec: string, name: string, resn: string, el: string, ...xyz: number[]) =>
  `${rec.padEnd(6)}    1 ${(name.length < 4 ? name.padStart(3) + ' ' : name)} ${resn} A   1    ${xyz.map((v) => v.toFixed(3).padStart(8)).join('')}  1.00  0.00          ${el.padStart(2)}`;

// Asp deprotonated, Lys protonated (NZ-H), Cys neutral (SG-H), His with HD1 only (HIE: ND1-H, NE2 acceptor),
// one carbon H (merged), a water (dropped) and a sodium ion (kept)
const pdbH = [
  line('ATOM', 'CA', 'ASP', 'C', 0, 0, 0), line('ATOM', 'CB', 'ASP', 'C', 1.5, 0, 0), line('ATOM', 'CG', 'ASP', 'C', 2.0, 1.4, 0),
  line('ATOM', 'OD1', 'ASP', 'O', 1.2, 2.4, 0), line('ATOM', 'OD2', 'ASP', 'O', 3.3, 1.6, 0),
  line('ATOM', 'NZ', 'LYS', 'N', 0, 2.9, 0), line('ATOM', 'HZ1', 'LYS', 'H', 0.3, 3.9, 0), line('ATOM', 'HZ2', 'LYS', 'H', -1.0, 2.7, 0),
  line('ATOM', 'SG', 'CYS', 'S', -3, 0, 0), line('ATOM', 'HG', 'CYS', 'H', -3.9, 1.3, 0),
  line('ATOM', 'ND1', 'HIS', 'N', 0, -3, 0), line('ATOM', 'NE2', 'HIS', 'N', 1.3, -3.6, 0), line('ATOM', 'HD1', 'HIS', 'H', -0.3, -4.0, 0),
  line('ATOM', 'HA', 'ASP', 'H', -0.3, 0.9, 0.3),
  line('HETATM', 'O', 'HOH', 'O', 8, 8, 8), line('HETATM', 'NA', 'NA', 'Na', -8, -8, -8),
  'END',
].join('\n');

describe('pdbElement', () => {
  it('reads the element column, else the atom name', () => {
    expect(pdbElement(line('ATOM', 'CA', 'ASP', 'C', 0, 0, 0))).toBe('C');
    expect(pdbElement(line('ATOM', 'CA', 'ASP', 'Ca', 0, 0, 0))).toBe('Ca');
    expect(pdbElement(line('ATOM', 'CA', 'ASP', 'C', 0, 0, 0).slice(0, 76))).toBe('C');
    expect(pdbElement(line('ATOM', '1HB', 'ALA', ' ', 0, 0, 0).slice(0, 76))).toBe('H');
    expect(pdbElement(line('ATOM', 'CL1', 'XYZ', ' ', 0, 0, 0).slice(0, 76))).toBe('Cl');
    expect(pdbElement(line('HETATM', 'CA', 'CA', ' ', 0, 0, 0).slice(0, 76))).toBe('Ca');
  });
});

describe('receptorFromPdb (PDB with reduce hydrogens -> typed receptor)', () => {
  const r = receptorFromPdb(pdbH);

  it('types Vina acceptors/donors, merges carbon H, drops water, keeps ions', () => {
    expect(r.summary).toEqual({ heavy: 10, polarH: 4, dropped: ['HOH'] });
    expect(r.ad).toEqual(['C', 'C', 'C', 'OA', 'OA', 'N', 'S', 'N', 'NA', 'Na', 'HD', 'HD', 'HD', 'HD']);
  });
  it('gives every atom an XS type index and finite coordinates', () => {
    expect(r.xs).toHaveLength(r.ad.length);
    expect([...r.xs].slice(0, r.summary.heavy).every((x) => Number.isInteger(x) && x >= 0)).toBe(true); // heavy atoms; HD carries no XS type
    expect(r.xyz).toHaveLength(3 * r.ad.length);
    expect([...r.xyz].every(Number.isFinite)).toBe(true);
  });
  it('parseReceptor refuses a receptor PDB without hydrogens', () => {
    const noH = pdbH.split('\n').filter((l) => l.slice(76, 78).trim() !== 'H').join('\n');
    expect(receptorFromPdb(noH).summary.polarH).toBe(0);
    expect(() => parseReceptor(noH, 'pdb')).toThrow('receptor PDB has no hydrogens');
    expect(parseReceptor(pdbH, 'pdb').ad).toHaveLength(14);
  });
  it('refuses a file with no protein atoms', () => {
    expect(() => receptorFromPdb('HETATM    1  O   HOH A   1       0.000   0.000   0.000  1.00  0.00           O')).toThrow('no protein atoms');
    expect(() => receptorFromPdb('ATOM      1  CA  ALA A   1       x.000   0.000   0.000')).toThrow('bad coordinates');
  });
  it('keeps PTMs (PTR), cofactors (HEM), PROPKA names (ASH/HSD) and restricts HIS NA typing to ND1/NE2 only', () => {
    const ext = [
      line('ATOM', 'N', 'HIS', 'N', 0, 0, 0), // backbone N without H must NOT become NA
      line('ATOM', 'ND1', 'HSD', 'N', 3, 0, 0), line('ATOM', 'HD1', 'HSD', 'H', 3.9, 0, 0),
      line('ATOM', 'NE2', 'HSD', 'N', 4.3, 1.0, 0),
      line('ATOM', 'P', 'PTR', 'P', 10, 0, 0),
      line('HETATM', 'FE', 'HEM', 'Fe', 15, 0, 0),
      line('ATOM', 'OD2', 'ASH', 'O', 20, 0, 0),
      'END',
    ].join('\n');
    const out = receptorFromPdb(ext);
    expect(out.ad).toEqual(['N', 'N', 'NA', 'P', 'Fe', 'OA', 'HD']);
    expect(out.summary.dropped).toEqual([]);
  });
});
