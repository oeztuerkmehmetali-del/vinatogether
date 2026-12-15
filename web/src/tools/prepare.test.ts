import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addHydrogens, checkValence, countH, detectPockets, enumerateProtomers, molCounts, prepareAll, prepareLigand } from './run';
import { parseSmilesList, type LigandJob } from './types';
import { buildGridsReply, gridTypesFor, parseLigand, parseReceptor } from '../prep/api';

const smi = (s: string, name?: string): LigandJob => ({ name: name ?? s, smiles: s, text: s, format: 'smi' });
const hasCoords = (mol: string) => mol.split(/\r?\n/).slice(4).some((l) => /^.{30,54}/.test(l) && [l.slice(0, 10), l.slice(10, 20), l.slice(20, 30)].some((v) => Math.abs(parseFloat(v)) > 0.5));

describe('prepareLigand at pH 7.4 (Open Babel -p)', () => {
  it('deprotonates a carboxylic acid', async () => {
    const { mol, gen3d } = await prepareLigand('CC(=O)O', 'smi');
    expect(molCounts(mol)).toMatchObject({ atoms: 7, charge: -1 }); // acetate C2H3O2-
    expect(gen3d).toBe(true);
    expect(hasCoords(mol)).toBe(true);
  }, 15000);
  it('protonates an amine', async () => {
    const { mol } = await prepareLigand('CCN', 'smi');
    expect(molCounts(mol)).toMatchObject({ atoms: 11, hydrogens: 8, charge: 1 }); // CH3CH2NH3+
  });
  it('keeps a neutral molecule neutral', async () => expect(molCounts((await prepareLigand('c1ccccc1O', 'smi')).mol).charge).toBe(0));
  it('keeps only the largest fragment of a salt', async () => {
    expect(molCounts((await prepareLigand('NC(=N)c1ccccc1.Cl', 'smi')).mol).atoms).toBe(18); // benzamidinium, no Cl-
    expect(molCounts((await prepareLigand('CC(=O)[O-].[Na+]', 'smi')).mol).atoms).toBe(7); // acetate, no Na+
  });
  it('embeds a flat 2D molfile in 3D', async () => {
    const flat = (await prepareLigand('CCCO', 'smi')).mol.split(/\r?\n/).map((l, i) => (i >= 4 && l.length >= 30 ? l.slice(0, 20) + '    0.0000' + l.slice(30) : l)).join('\n');
    const { mol, gen3d } = await prepareLigand(flat, 'sdf');
    expect(gen3d).toBe(true);
    expect(hasCoords(mol)).toBe(true);
  }, 15000);
  it('uses the pH given', async () => expect(molCounts((await prepareLigand('CC(=O)O', 'smi', 2)).mol).charge).toBe(0));
  it('reports a SMILES Open Babel cannot parse', async () => {
    await expect(prepareLigand('C1CC', 'smi')).rejects.toThrow();
    await expect(prepareLigand('not-a-smiles', 'smi')).rejects.toThrow();
  });
  it('rejects an over-valent SMILES Open Babel would accept silently', async () => {
    await expect(prepareLigand('CC(C)(C)(C)C', 'smi')).rejects.toThrow('atom 2 (C) has 5 bonds');
    expect(() => checkValence('x\nx\nx\n  2  1  0  0  0  0  0  0  0  0999 V2000\n   0.0 0.0 0.0 N   0  0\n   0.0 0.0 0.0 C   0  0\n  1  2  4  0  0  0  0\nM  CHG  1   1   1\nM  END\n')).not.toThrow(); // quaternary N: 4 bonds + 1 charge
  });
  it('prepares a ligand of 100+ atoms or bonds (counts-line fields touch: "125127")', async () => {
    const azithromycin = 'CC[C@@H]1[C@@]([C@@H]([C@H](N(C[C@@H](C[C@@]([C@@H]([C@H]([C@@H]([C@H](C(=O)O1)C)O[C@H]2C[C@@]([C@H]([C@@H](O2)C)O)(C)OC)C)O[C@H]3[C@@H]([C@H](C[C@H](O3)C)N(C)C)O)(C)O)C)C)C)O)(C)O';
    const { mol } = await prepareLigand(azithromycin, 'smi');
    expect(molCounts(mol).atoms).toBeGreaterThan(120); // C38H72N2O12 = 124, plus H+ on the amines at pH 7.4
    // Regression: Tarjan bridge-finding freezes the 15-membered macrocycle ring (no bond may rotate all atoms)
    const parsed = parseLigand({ format: 'sdf', text: mol, name: 'azithromycin' });
    const nAtoms = parsed.ligand.atoms.length;
    expect(parsed.ligand.rotatableBonds.every((b) => b.moves.length < nAtoms)).toBe(true);
    expect(parsed.ligand.rotatableBonds.length).toBeLessThanOrEqual(10);
  }, 60000);
  it('ionizes tetrazole (valid valence, no bogus HD), free phosphonic acid, and acylsulfonamide at pH 7.4, and keeps -SO2- rotatable', async () => {
    const tet = await prepareLigand('c1ccc(-c2nn[nH]n2)cc1', 'smi');
    expect(molCounts(tet.mol).charge).toBe(-1);
    const tetParsed = parseLigand({ format: 'sdf', text: tet.mol, name: 'tetrazole' });
    expect(tetParsed.ligand.atoms.filter((a) => a.ad === 'HD')).toHaveLength(0);
    // All 4 deprotonated tetrazolate nitrogens must be H-bond acceptors (NA / N_A) and the tetrazolate carbon aromatic (A)
    expect(tetParsed.ligand.atoms.filter((a) => a.ad === 'NA')).toHaveLength(4);
    expect(tetParsed.ligand.atoms.filter((a) => a.ad === 'A')).toHaveLength(7);

    const phos = await prepareLigand('CP(=O)(O)O', 'smi');
    expect(molCounts(phos.mol).charge).toBeLessThanOrEqual(-1);

    const acyl = await prepareLigand('CC(=O)NS(=O)(=O)c1ccccc1', 'smi');
    expect(molCounts(acyl.mol).charge).toBe(-1);
    const acylParsed = parseLigand({ format: 'sdf', text: acyl.mol, name: 'acylsulfonamide' });
    expect(acylParsed.ligand.atoms.some((a) => a.ad === 'NA')).toBe(true); // anionic [N-] is H-bond acceptor NA
    expect(acylParsed.ligand.rotatableBonds.length).toBeGreaterThanOrEqual(2); // -SO2- S-C and S-N stay rotatable!

    // Neutral primary sulfonamide (-SO2-NH2) lone pair is conjugated -> donor-only N (N_D), not NA
    const sulfonamide = await prepareLigand('CS(=O)(=O)N', 'smi');
    const sulfParsed = parseLigand({ format: 'sdf', text: sulfonamide.mol, name: 'methanesulfonamide' });
    expect(sulfParsed.ligand.atoms.some((a) => a.type === 'N_D')).toBe(true);
    expect(sulfParsed.ligand.atoms.some((a) => a.ad === 'NA')).toBe(false);

    // 1,2-diamines (piperazine) monoprotonate to +1 at pH 7.4, and tetrahedral boronates ([B-]) pass valence checks
    const pip = await prepareLigand('C1CNCCN1', 'smi');
    expect(molCounts(pip.mol).charge).toBe(1);
    const boronate = await prepareLigand('C[B-](C)(C)C', 'smi');
    expect(molCounts(boronate.mol).charge).toBe(-1);
  });
  it('preserves 3D coordinates of indented SYBYL/CASF MOL2 files without triggering --gen3d', async () => {
    const mol2 = [
      '@<TRIPOS>MOLECULE', 'ethanol', ' 9 8 0 0 0', 'SMALL', 'GASTEIGER', '',
      '@<TRIPOS>ATOM',
      '      1 C1          1.0000    2.0000    3.0000 C.3   1  LIG   0.0000',
      '      2 C2          2.5000    2.0000    3.0000 C.3   1  LIG   0.0000',
      '      3 O1          3.0000    3.2000    3.5000 O.3   1  LIG   0.0000',
      '      4 H1          0.6000    1.0000    3.0000 H     1  LIG   0.0000',
      '      5 H2          0.6000    2.5000    2.1000 H     1  LIG   0.0000',
      '      6 H3          0.6000    2.5000    3.9000 H     1  LIG   0.0000',
      '      7 H4          2.9000    1.1000    3.5000 H     1  LIG   0.0000',
      '      8 H5          2.9000    1.9000    2.0000 H     1  LIG   0.0000',
      '      9 H6          3.9500    3.2000    3.5000 H     1  LIG   0.0000',
      '@<TRIPOS>BOND',
      '     1    1    2    1', '     2    2    3    1', '     3    1    4    1', '     4    1    5    1',
      '     5    1    6    1', '     6    2    7    1', '     7    2    8    1', '     8    3    9    1',
    ].join('\n');
    const out = await prepareLigand(mol2, 'mol2');
    expect(out.gen3d).toBe(false);
    expect(out.mol).toContain('1.0000    2.0000    3.0000');
  });
  it('types neutral aliphatic sp3 amine as NA and accepts B/Se ligands without throwing', async () => {
    const triethylamine = await prepareLigand('CCN(CC)CC', 'smi', 12); // high pH -> neutral sp3 amine
    const parsed = parseLigand({ format: 'sdf', text: triethylamine.mol, name: 'tea' });
    expect(parsed.ligand.atoms.some((a) => a.ad === 'NA')).toBe(true);
    const boronic = await prepareLigand('OB(O)c1ccccc1', 'smi');
    const bParsed = parseLigand({ format: 'sdf', text: boronic.mol, name: 'phenylboronic' });
    expect(bParsed.ligand.atoms.length).toBeGreaterThan(5);
  });
  it('applies inductive pKa rules (alpha-CF3 amine stays neutral, thiophenol ionizes) and enumerates pH 7.4 +/- 1 protomers', async () => {
    const cf3Amine = await prepareLigand('FC(F)(F)CN', 'smi');
    expect(molCounts(cf3Amine.mol).charge).toBe(0); // pKa ~ 5.7 -> neutral at pH 7.4!

    const thiophenol = await enumerateProtomers('c1ccccc1S', 'smi', 7.4, 1.0);
    expect(thiophenol.protomers[0].charge).toBe(-1); // dominant pH 7.4
    expect(thiophenol.protomers.map((p) => p.charge).sort((a, b) => a - b)).toEqual([-1, 0]); // both states enumerated in [6.4, 8.4]

    const imid = await enumerateProtomers('c1c[nH]cn1', 'smi', 7.4, 1.0);
    expect(imid.protomers.map((p) => p.charge).sort((a, b) => a - b)).toEqual([0, 1]); // imidazole pKa 7.0 -> neutral + protonated

    const morph = await enumerateProtomers('C1COCCN1', 'smi', 7.4, 1.0);
    expect(morph.protomers.map((p) => p.charge).sort((a, b) => a - b)).toEqual([0, 1]); // morpholine pKa 8.3 -> protonated + neutral

    const phos = await enumerateProtomers('CP(=O)(O)O', 'smi', 7.4, 1.0);
    expect(phos.protomers.map((p) => p.charge).sort((a, b) => a - b)).toEqual([-2, -1]); // phosphonate pKa2 7.6 -> mono- & di-anion
  }, 30_000);
});

describe('prepareAll batch', () => {
  it('protonates aspirin (-1), benzamidine (+1) and a charged amine; a bad SMILES in the middle fails alone', async () => {
    const pdbqt = 'REMARK receptor\n';
    const res = await prepareAll({ receptor: { text: pdbqt, format: 'pdbqt' }, ligands: [smi('CC(=O)Oc1ccccc1C(=O)O', 'aspirin'), smi('C1CC', 'broken'), smi('NC(=N)c1ccccc1', 'benzamidine'), smi('C[NH+](C)C', 'tmammonium')] });
    expect(res.receptor).toEqual({ text: pdbqt, format: 'pdbqt', hydrogens: 0, added: 0 });
    const [aspirin, broken, benzamidine, tmammonium] = res.ligands;
    expect(aspirin.ok && aspirin.charge).toBe(-1);
    expect(aspirin.gen3d).toBe(true);
    expect(broken.ok).toBe(false);
    expect(broken.error).toBeTruthy();
    expect(benzamidine.ok && benzamidine.charge).toBe(1);
    expect(tmammonium.ok && tmammonium.charge).toBe(1);
    expect(res.ligands.map((l) => l.name)).toEqual(['aspirin', 'broken', 'benzamidine', 'tmammonium']);
  }, 30_000);
  it('a PDBQT ligand passes through untouched', async () => {
    const res = await prepareAll({ receptor: { text: '', format: 'pdbqt' }, ligands: [{ name: 'lig', smiles: '', text: 'REMARK ligand\n', format: 'pdbqt' }] });
    expect(res.ligands[0]).toMatchObject({ ok: true, mol: 'REMARK ligand\n', gen3d: false });
  });
  it('adds hydrogens to a receptor PDB', async () => {
    const pdb = readFileSync(new URL('./__fixtures__/rec_raw.pdb', import.meta.url), 'utf8');
    const res = await prepareAll({ receptor: { text: pdb, format: 'pdb' }, ligands: [smi('CCO')] });
    expect(countH(pdb)).toBe(0);
    expect(res.receptor.added).toBeGreaterThan(2000);
    expect(res.receptor.format).toBe('pdb');
  }, 120_000);
  it('detects pockets (fpocket still loads beside obabel)', async () => {
    const pdb = readFileSync(new URL('./__fixtures__/rec_raw.pdb', import.meta.url), 'utf8');
    const ps = await detectPockets(pdb, 'pdb');
    expect(ps.length).toBeGreaterThan(5);
    expect(ps[0].rank).toBe(1);
  }, 120_000);
});

describe('parseSmilesList', () => {
  it('splits on commas and newlines, names after the SMILES, default names lig1..n', () => {
    expect(parseSmilesList('CCO ethanol\nNC(=N)c1ccccc1 benzamidine, c1ccccc1')).toEqual([
      { smiles: 'CCO', name: 'ethanol' }, { smiles: 'NC(=N)c1ccccc1', name: 'benzamidine' }, { smiles: 'c1ccccc1', name: 'lig3' }]);
  });
  it('empty text gives no ligands', () => expect(parseSmilesList('  \n ')).toEqual([]));
});

describe('addHydrogens', () => {
  it('adds hydrogens to the FXa receptor (reduce + PROPKA 3, bench base: 2144)', async () => {
    const pdb = readFileSync(new URL('./__fixtures__/rec_raw.pdb', import.meta.url), 'utf8');
    const out = await addHydrogens(pdb, 'pdb');
    const added = countH(out) - countH(pdb);
    expect(added).toBeGreaterThanOrEqual(2144);
    expect(added).toBeLessThanOrEqual(2148);
  }, 120_000);
});

describe('one-click Prepare output is docking-ready (SMILES -> ligand, raw PDB -> receptor, grids)', () => {
  it('prepared ligand parses with polar H and charge, grids build on the reduce-prepared receptor', async () => {
    const pdb = readFileSync(new URL('./__fixtures__/rec_raw.pdb', import.meta.url), 'utf8');
    const receptor = parseReceptor(await addHydrogens(pdb, 'pdb'), 'pdb');
    const { mol } = await prepareLigand('CCOC(=O)c1ccc(N)cc1', 'smi'); // benzocaine, neutral at pH 7.4
    const lig = parseLigand({ format: 'sdf', text: mol, name: 'benzocaine' });
    const types = lig.ligand.atoms.map((a) => a.type).sort().join(' ');
    // XS-typed (src/prep): 6 aromatic C-H, 3 aliphatic C, the 2 N-H hydrogens, donor N, 2 acceptor O = 14 atoms
    expect(types).toBe('C_H C_H C_H C_H C_H C_H C_P C_P C_P H H N_D O_A O_A');
    expect(() => parseReceptor(pdb, 'pdb')).toThrow('receptor PDB has no hydrogens');
    const box = { center: [7.46, 5.38, 21.97] as [number, number, number], size: [20, 20, 20] as [number, number, number] };
    const g = buildGridsReply(receptor, { box, types: gridTypesFor(lig.ligand) });
    expect(g.maps.length).toBe(4); // one map per non-hydrogen XS type
    expect(g.receptor.types.length).toBeGreaterThan(100);
  }, 120_000);

  it('keeps dihydropyran/chromene vinylogous esters neutral while ionising true vinylogous acids (ascorbic acid)', async () => {
    const pyran = await prepareLigand('CCOC(=O)C1=C(C)OC(N)=C(C#N)[C@H]1c1ccco1', 'smi', 7.4);
    const chromene = await prepareLigand('CCOC(=O)C1=C(N)OC2=C(C(=O)CC(C)(C)C2)[C@@H]1c1cccs1', 'smi', 7.4);
    const ascorbate = await prepareLigand('O=C1OC([C@H](O)CO)C(O)=C1O', 'smi', 7.4);
    expect(pyran.mol).not.toContain('M  CHG');
    expect(chromene.mol).not.toContain('M  CHG');
    expect(ascorbate.mol).toMatch(/M {2}CHG.*-1/);
  }, 60_000);

  it('embeds chiral bridged polycycles and macrocycles via lazy RDKit ETKDGv3 + MMFF94s with multi-pucker sampling', async () => {
    const bridged = 'C[NH2+][C@@H]1C[C@H]2O[C@@](C)([C@@H]1OC)n1c3ccccc3c3c4c(c5c6ccccc6n2c5c31)C(=O)N[C@@H]4O';
    const out = await prepareLigand(bridged, 'smi', 7.4);
    expect(out.gen3d).toBe(true);
    expect(parseLigand({ format: 'sdf', text: out.mol, name: '1nvq' }).ligand.atoms.length).toBeGreaterThan(35);

    // 19-membered chiral macrocycle (CASF-2016 2vw5) previously failed in Open Babel, now succeeds with distinct ring puckers
    const macrocycle = 'CO[C@H]1C[C@H](C)Cc2cc(O)cc(c2)NC(=O)/C(C)=C/CC[C@H](C)[C@@H](OC(N)=O)/C(C)=C/[C@H](C)[C@H]1O';
    const mac = await prepareLigand(macrocycle, 'smi', 7.4);
    expect(mac.gen3d).toBe(true);
    expect(mac.puckers?.length ?? 1).toBeGreaterThanOrEqual(2);
    for (const sdf of mac.puckers ?? [mac.mol]) {
      expect(parseLigand({ format: 'sdf', text: sdf, name: '2vw5' }).ligand.atoms.length).toBeGreaterThan(40);
    }
    // Charged 5-membered ribose nucleotide (AMP) must preserve both C2'/C3'-endo puckers via 1-bond ring-neighbor RMSD + 10 kcal/mol window
    const amp = await prepareLigand('Nc1ncnc2c1ncn2[C@@H]1O[C@H](COP(=O)(O)O)[C@@H](O)[C@H]1O', 'smi', 7.4);
    expect(amp.gen3d).toBe(true);
    expect(amp.puckers?.length ?? 1).toBeGreaterThanOrEqual(2);
    // Strict CSP safety: Emscripten glue must never use dynamic code generation (new Function / eval)
    const rkGlue = readFileSync(new URL('../../tools/build/rdkit_etkdg.js', import.meta.url), 'utf8');
    expect(rkGlue).not.toMatch(/\bnew Function\b|\beval\s*\(/);
  }, 120_000);
});
