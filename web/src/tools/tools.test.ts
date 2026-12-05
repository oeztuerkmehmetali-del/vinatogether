import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addHydrogens, countH, detectPockets } from './run';

// rec_raw.pdb = FXa 2P3U receptor (bench input of rec.pdbqt), 2220 ATOM, no hydrogens. Known box centre from CONTRACT.
const pdb = readFileSync(new URL('./__fixtures__/rec_raw.pdb', import.meta.url), 'utf8');
const pdbqt = readFileSync(new URL('../prep/__fixtures__/rec.pdbqt', import.meta.url), 'utf8');
const BOX: [number, number, number] = [7.46, 5.38, 21.97];
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('reduce (Wasm)', () => {
  it('adds hydrogens to a PDB receptor', async () => {
    const out = await addHydrogens(pdb, 'pdb');
    const before = countH(pdb), after = countH(out);
    console.log(`reduce pdb: H before=${before} after=${after} added=${after - before}`);
    expect(before).toBe(0);
    expect(after).toBeGreaterThan(1500);
  }, 60_000);

  it('accepts PDBQT and returns PDB', async () => {
    const out = await addHydrogens(pdbqt, 'pdbqt');
    console.log(`reduce pdbqt: H before=${countH(pdbqt)} (polar HD, pdbqt cols) after=${countH(out)}`);
    expect(countH(out)).toBeGreaterThan(1500);
  }, 60_000);
});

describe('fpocket (Wasm)', () => {
  it('finds a pocket near the known FXa box centre', async () => {
    const stages: string[] = [];
    const pk = await detectPockets(pdb, 'pdb', {}, (_f, s) => stages.push(s));
    const d = pk.map((p) => dist(p.center, BOX));
    console.log(`fpocket: ${pk.length} pockets; dist of centre to box (A):`, d.slice(0, 8).map((x) => x.toFixed(2)).join(' '));
    const best = d.indexOf(Math.min(...d));
    console.log('nearest pocket', JSON.stringify({ ...pk[best], residues: pk[best].residues.length + ' res' }));
    expect(pk.length).toBeGreaterThan(0);
    expect(Math.min(...d)).toBeLessThan(5);
    expect(pk[0].rank).toBe(1);
    expect(pk[best].size.every((s) => s > 8)).toBe(true);
    expect(stages.at(-1)).toBe('done');
  }, 60_000);
});
