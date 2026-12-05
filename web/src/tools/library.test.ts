import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitLigandFile } from './library';

const fixture = (n: string) => readFileSync(new URL(`../prep/__fixtures__/${n}`, import.meta.url), 'utf8');
// the owner's 125-ligand test library in several formats; WEBDOCK_TEST_DIR overrides the default location under the home directory
const DIR = process.env.WEBDOCK_TEST_DIR ?? join(homedir(), 'Downloads', 'webdock-test');

const atom = (n: number) => `ATOM      1  C   LIG A   1       ${n}.000   0.000   0.000  1.00  0.00           C`;

describe('splitLigandFile', () => {
  it('multi-record SDF: one job per record, named by the header line', () => {
    const jobs = splitLigandFile('mols.sdf', 'sdf', fixture('mols.sdf'));
    expect(jobs.map((j) => j.name)).toEqual(['benzocaine.sdf', 'pyridone_amide.sdf', 'furan_nitrile.sdf']);
    expect(jobs.every((j) => j.format === 'sdf' && j.text.includes('V2000'))).toBe(true);
  });
  it('SDF: empty record skipped, blank header named <file>_<n>, single record unchanged', () => {
    const rec = '\n  x\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n';
    const jobs = splitLigandFile('lib.sdf', 'sdf', `${rec}$$$$\n\n$$$$\nnamed\n  x\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n$$$$\n`);
    expect(jobs.map((j) => j.name)).toEqual(['lib_1.sdf', 'named.sdf']);
    const one = fixture('mols.sdf').split('$$$$')[0];
    expect(splitLigandFile('one.sdf', 'sdf', one)).toEqual([{ name: 'one.sdf', smiles: '', text: one, format: 'sdf' }]);
  });
  it('MOL2: one job per @<TRIPOS>MOLECULE, named by the line after it', () => {
    const m = (n: string) => `@<TRIPOS>MOLECULE\n${n}\n 1 0 0 0 0\nSMALL\nNO_CHARGES\n\n@<TRIPOS>ATOM\n      1 C1 0.0 0.0 0.0 C.3 1 LIG 0.0\n`;
    expect(splitLigandFile('a.mol2', 'mol2', `# c\n${m('one')}${m('two')}`).map((j) => j.name)).toEqual(['one.mol2', 'two.mol2']);
    expect(splitLigandFile('a.mol2', 'mol2', m('one')).map((j) => j.name)).toEqual(['a.mol2']);
  });
  it('PDB and PDBQT: one job per MODEL, single model unchanged', () => {
    const two = `MODEL 1\n${atom(1)}\nENDMDL\nMODEL 2\n${atom(2)}\nENDMDL\nEND\n`;
    const pdb = splitLigandFile('m.pdb', 'pdb', two);
    expect(pdb.map((j) => j.name)).toEqual(['m_1.pdb', 'm_2.pdb']);
    expect(pdb[1].text).toContain('2.000');
    expect(pdb[1].text).not.toContain('1.000');
    expect(splitLigandFile('m.pdbqt', 'pdbqt', two)).toHaveLength(2);
    const one = `MODEL 1\n${atom(1)}\nENDMDL\n`;
    expect(splitLigandFile('m.pdb', 'pdb', one)).toEqual([{ name: 'm.pdb', smiles: '', text: one, format: 'pdb' }]);
  });
  it('.smi: blank lines, comments and a header row are skipped; unnamed entries get <file>_<n>', () => {
    const jobs = splitLigandFile('l.smi', 'smi', 'SMILES name\n# note\n\nCCO ethanol\nc1ccccc1\n  NCC  my amine \n');
    expect(jobs.map((j) => [j.smiles, j.name, j.format])).toEqual([['CCO', 'ethanol', 'smi'], ['c1ccccc1', 'l_2', 'smi'], ['NCC', 'my amine', 'smi']]);
    expect(jobs[0].text).toBe('CCO');
  });
  it('.csv: smiles,name header skipped, quoted and extra columns handled', () => {
    const jobs = splitLigandFile('l.csv', 'smi', 'smiles,name,mw\r\nCCO,ethanol,46\r\nCC(=O)O,"acetic acid",60\r\nC1CC1\r\n');
    expect(jobs.map((j) => [j.smiles, j.name])).toEqual([['CCO', 'ethanol'], ['CC(=O)O', 'acetic acid'], ['C1CC1', 'l_3']]);
  });
  it('.tsv: the header picks the SMILES and name columns wherever they are', () => {
    const t = 'name\tSMILES\tcanonical_SMILES\tcid\nbenzamidine\tC1=CC=C(C=C1)C(=N)N\tN=C(N)c1ccccc1\t2332\naspirin\tCC(=O)OC1=CC=CC=C1C(=O)O\tx\t2244\n';
    expect(splitLigandFile('v.tsv', 'smi', t).map((j) => [j.smiles, j.name])).toEqual([['C1=CC=C(C=C1)C(=N)N', 'benzamidine'], ['CC(=O)OC1=CC=CC=C1C(=O)O', 'aspirin']]);
    expect(splitLigandFile('v.csv', 'smi', 'id,mw,smiles\nm1,46,CCO\n').map((j) => [j.smiles, j.name])).toEqual([['CCO', 'm1']]);
    expect(splitLigandFile('v.csv', 'smi', 'mw,smiles\n46,CCO\n').map((j) => [j.smiles, j.name])).toEqual([['CCO', 'v_1']]);
  });
  it('a file with no records gives no jobs', () => {
    expect(splitLigandFile('e.sdf', 'sdf', '\n$$$$\n \n')).toEqual([]);
    expect(splitLigandFile('e.smi', 'smi', '# nothing\n')).toEqual([]);
  });
  it.skipIf(!existsSync(join(DIR, 'validation.tsv')))("owner's validation.tsv (SMILES in column 2) reads every row's SMILES, not its name", () => {
    const jobs = splitLigandFile('validation.tsv', 'smi', readFileSync(join(DIR, 'validation.tsv'), 'utf8'));
    expect(jobs).toHaveLength(240);
    expect(jobs[0]).toMatchObject({ name: 'benzamidine', smiles: 'C1=CC=C(C=C1)C(=N)N' });
    expect(jobs.filter((j) => /^[a-z][a-z -]+$/.test(j.smiles))).toEqual([]); // no drug name passed off as a SMILES
  });
  for (const [file, format] of [['library_2_text.txt', 'smi'], ['library_3_table.csv', 'smi'], ['library_4_table.tsv', 'smi'], ['library_5_sdf.sdf', 'sdf'], ['library_6_mol2.mol2', 'mol2']] as const)
    it.skipIf(!existsSync(join(DIR, file)))(`owner's library ${file} splits into 125 named ligands`, () => {
      const jobs = splitLigandFile(file, format, readFileSync(join(DIR, file), 'utf8'));
      expect(jobs).toHaveLength(125);
      expect(jobs.slice(0, 3).map((j) => j.name.replace(/\.\w+$/, ''))).toEqual(['benzamidine', 'aspirin', 'benzocaine']);
    });
});
