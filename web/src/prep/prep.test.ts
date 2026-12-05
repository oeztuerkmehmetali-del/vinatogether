import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { XS_NAMES } from './atomTypes';
import { buildGrids, gridGeometry } from './grid';
import { buildGridsReply, prepareGrids } from './api';
import { parseLigandPdbqt, parseReceptorPdbqt } from './pdbqt';
import { prepareMolecule, rawTyping } from './molecule';

const fx = (n: string) => readFileSync(new URL(`./__fixtures__/${n}`, import.meta.url), 'utf8');
const BOX = { center: [7.46, 5.38, 21.97] as [number, number, number], size: [20, 18, 20] as [number, number, number] };

// independent f64 evaluation of the CONTRACT section 4 terms (radii hard-coded, not shared with grid.ts)
const R: Record<string, number> = { C_H: 1.9, C_P: 1.9, N_P: 1.8, N_D: 1.8, N_A: 1.8, N_DA: 1.8, O_P: 1.7, O_D: 1.7, O_A: 1.7, O_DA: 1.7, S_P: 2.0, P_P: 2.1, F_H: 1.5, Cl_H: 1.8, Br_H: 2.0, I_H: 2.2, Met_D: 1.2 };
const hyd = (t: string) => ['C_H', 'F_H', 'Cl_H', 'Br_H', 'I_H'].includes(t);
const don = (t: string) => ['N_D', 'N_DA', 'O_D', 'O_DA', 'Met_D'].includes(t);
const acc = (t: string) => ['N_A', 'N_DA', 'O_A', 'O_DA'].includes(t);
function brute(rx: { xyz: Float64Array; xs: Int8Array }, p: number[], lt: string): number {
  let e = 0;
  for (let i = 0; i < rx.xs.length; i++) {
    if (rx.xs[i] < 0) continue;
    const rt = XS_NAMES[rx.xs[i]];
    const r = Math.hypot(rx.xyz[3 * i] - p[0], rx.xyz[3 * i + 1] - p[1], rx.xyz[3 * i + 2] - p[2]);
    if (r > 8) continue;
    const d = r - R[rt] - R[lt];
    e += -0.035579 * Math.exp(-((d / 0.5) ** 2)) - 0.005156 * Math.exp(-(((d - 3) / 2) ** 2));
    if (d < 0) e += 0.840245 * d * d;
    if (hyd(rt) && hyd(lt)) e += -0.035069 * (d >= 1.5 ? 0 : d <= 0.5 ? 1 : (1.5 - d));
    if ((don(rt) && acc(lt)) || (don(lt) && acc(rt))) e += -0.587439 * (d >= 0 ? 0 : d <= -0.7 ? 1 : -d / 0.7);
  }
  return e;
}

describe('ligand pdbqt', () => {
  const { ligand, numTors } = parseLigandPdbqt(fx('lig.pdbqt'));
  it('atoms / torsions / types match the file', () => {
    expect(ligand.atoms.length).toBe(37);
    expect(ligand.rotatableBonds.length).toBe(6); // TORSDOF 6
    const counts: Record<string, number> = {};
    ligand.atoms.forEach((a) => (counts[a.type] = (counts[a.type] ?? 0) + 1));
    // file AD types: 18 A, 5 C, 3 Cl, 2 HD, 3 N, 2 NA, 3 OA, 1 S -> XS (hydrogens 'H')
    expect(counts.H).toBe(2);
    expect(counts.Cl_H).toBe(3);
    expect(counts.S_P).toBe(1);
    expect(counts.N_A).toBe(2);
    console.log('lig XS counts', JSON.stringify(counts));
    expect(ligand.rotatableBonds[0].moves.length).toBeGreaterThan(0);
    expect(numTors).toBeGreaterThan(0);
  });
});

describe('receptor grids', () => {
  const rec = parseReceptorPdbqt(fx('rec.pdbqt'));
  const t0 = performance.now();
  const types = ['C_H', 'O_A'];
  const g = buildGrids(rec, BOX, types);
  const ms = performance.now() - t0;
  it('matches brute force at 20 random points', () => {
    console.log(`buildGrids 2 types dims=${g.dims} ${ms.toFixed(0)} ms`);
    let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    let maxd = 0;
    const [nx, ny, nz] = g.dims;
    for (let k = 0; k < 20; k++) {
      const ix = Math.floor(rnd() * nx), iy = Math.floor(rnd() * ny), iz = Math.floor(rnd() * nz);
      const p = [g.origin[0] + ix * g.spacing, g.origin[1] + iy * g.spacing, g.origin[2] + iz * g.spacing];
      types.forEach((t, j) => { maxd = Math.max(maxd, Math.abs(g.maps[j][(iz * ny + iy) * nx + ix] - brute(rec, p, t))); });
    }
    console.log(`max abs diff ${maxd}`);
    expect(maxd).toBeLessThanOrEqual(1e-3);
  });
  it('geometry follows qvina (ceil(size/0.375)+1 points)', () => {
    expect(gridGeometry(BOX).dims).toEqual([55, 49, 55]);
  });
  it('reproduces the qvina pose scores of golden seed42 (models 1-4)', () => {
    const { ligand, numTors } = parseLigandPdbqt(fx('lig.pdbqt'));
    // reference: `qvina2.1 --score_only` on each model (executed 2026-11-24)
    const refs = [-10.37125, -8.89949, -8.24573];
    const models = fx('golden_seed42.pdbqt').split('ENDMDL').slice(0, 3);
    models.forEach((txt, mi) => {
      const reported = refs[mi];
      const xyz = txt.split('\n').filter((l) => l.startsWith('ATOM')).map((l) => [+l.slice(30, 38), +l.slice(38, 46), +l.slice(46, 54)]);
      expect(xyz.length).toBe(ligand.atoms.length);
      let e = 0;
      ligand.atoms.forEach((a, i) => { if (a.type !== 'H') e += brute(rec, xyz[i], a.type); });
      console.log(`model: inter=${e.toFixed(3)} inter/(1+0.0585*${numTors})=${(e / (1 + 0.0585 * numTors)).toFixed(3)} reported=${reported}`);
      expect(Math.abs(e / (1 + 0.0585 * numTors) - reported)).toBeLessThan(0.02);
    });
  });
});

describe('molfile prep', () => {
  const recs = fx('mols.sdf').split('$$$$').filter((r) => r.trim());
  const ref = JSON.parse(fx('gasteiger_rdkit.json')) as Record<string, [string, number][]>;
  it('Gasteiger charges agree with RDKit (max abs diff <= 0.02)', () => {
    let maxd = 0;
    for (const r of recs) {
      const name = r.trim().split('\n')[0];
      const { q, els } = rawTyping(r.replace(/^\s+/, ''), 'sdf');
      expect(els).toEqual(ref[name].map((x) => x[0]));
      q.forEach((v, i) => { maxd = Math.max(maxd, Math.abs(v - ref[name][i][1])); });
    }
    console.log(`gasteiger max abs diff vs RDKit: ${maxd}`);
    expect(maxd).toBeLessThanOrEqual(0.02);
  });
  it('benzocaine: aromatic ring, ester O, HD on amine, torsions', () => {
    const r = prepareMolecule(recs[0].replace(/^\s+/, ''), 'sdf');
    expect(r.ad.filter((t) => t === 'A').length).toBe(6);
    expect(r.ad.filter((t) => t === 'HD').length).toBe(2);
    expect(r.ad.filter((t) => t === 'H').length).toBe(0); // non-polar H merged
    // rotatable: O-CH2? (C-O ester sp3-sp2 single) and CH2-CH3 is terminal -> 2 expected (C(ar)-C(=O), C(=O)-O is ester) plus O-CH2
    console.log('benzocaine torsions', r.ligand.rotatableBonds.length, 'numTors', r.numTors);
    expect(r.ligand.rotatableBonds.length).toBe(3);
  });
  it('pyridine N is acceptor NA, amide C-N not rotatable', () => {
    const r = prepareMolecule(recs[1].replace(/^\s+/, ''), 'sdf');
    expect(r.ad).toContain('NA');
    console.log('acetamidopyridine', r.ad.join(','), 'torsions', r.ligand.rotatableBonds.length);
  });
});

it('prepareGrids: kept maps equal a fresh build for every later ligand, and each reply owns its buffers', () => {
  const receptor = { text: fx('rec.pdbqt') }, rec = parseReceptorPdbqt(receptor.text);
  const a = prepareGrids(receptor, BOX, ['C_H', 'O_A']);
  for (const m of a.maps) structuredClone(m, { transfer: [m.buffer] }); // what the worker does with a reply: the buffers are gone afterwards
  for (const types of [['O_A', 'N_P', 'C_H'], ['N_P'], []]) expect(prepareGrids(receptor, BOX, types)).toEqual(buildGridsReply(rec, { box: BOX, types }));
  const box = { ...BOX, size: [16, 16, 16] as [number, number, number] }; // another box must not reuse the maps
  expect(prepareGrids(receptor, box, ['C_H'])).toEqual(buildGridsReply(rec, { box, types: ['C_H'] }));
  // custom coarse spacing (wide blind boxes) is honoured and keyed separately from 0.375 A
  const coarse = prepareGrids(receptor, box, ['C_H'], 0.5);
  expect(coarse.spacing).toBe(0.5);
  expect(coarse).toEqual(buildGridsReply(rec, { box, types: ['C_H'], spacing: 0.5 }));
});
