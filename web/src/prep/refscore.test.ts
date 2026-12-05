// Parity of the TS scoring code against qvina2.1 --score_only on the reference poses (see __fixtures__/refscore/generate.mjs).
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { XS_NAMES } from './atomTypes';
import { buildGridsReply } from './api';
import { pairEnergy, pairEnergyQvinaTable, pairTerms, softCap } from './grid';
import { buildIntraPairs, intraEnergy } from './intra';
import { parseLigandPdbqt, parseReceptorPdbqt } from './pdbqt';

const fx = (n: string) => readFileSync(new URL(`./__fixtures__/${n}`, import.meta.url), 'utf8');
const ref = JSON.parse(fx('refscore/refscore.json'));
const rec = parseReceptorPdbqt(fx('rec.pdbqt'));
const lig = parseLigandPdbqt(fx('lig.pdbqt'));
const W = [-0.035579, -0.005156, 0.840245, -0.035069, -0.587439];

const W2 = (t: number[]) => t.reduce((a, v, k) => a + v * W[k], 0);
/** raw terms summed over atoms, and qvina's score_only inter energy: per-atom cap with v=1000 (naive_non_cache::eval). */
function interTerms(xyz: number[][], table: boolean): { raw: number[]; capped: number } {
  const s = [0, 0, 0, 0, 0];
  let capped = 0;
  lig.ligand.atoms.forEach((a, i) => {
    let atomE = 0;
    const t = XS_NAMES.indexOf(a.type as (typeof XS_NAMES)[number]);
    if (t < 0) return;
    for (let j = 0; j < rec.xs.length; j++) {
      if (rec.xs[j] < 0) continue;
      const r = Math.hypot(rec.xyz[3 * j] - xyz[i][0], rec.xyz[3 * j + 1] - xyz[i][1], rec.xyz[3 * j + 2] - xyz[i][2]);
      if (r >= 8) continue;
      pairTerms(rec.xs[j], t, r).forEach((v, k) => { s[k] += v; });
      atomE += table ? pairEnergyQvinaTable(rec.xs[j], t, r * r) : pairEnergy(rec.xs[j], t, r);
    }
    capped += softCap(atomE, 1000);
  });
  return { raw: s, capped };
}

it('inter terms and affinity match qvina --score_only on all reference poses; intra reported', () => {
  const pairs = buildIntraPairs(lig.ligand, lig.neighbors);
  const intraRef = JSON.parse(readFileSync(new URL('../../wasm/test/intra_ref.json', import.meta.url), 'utf8')).intra as Record<string, number>;
  let maxTerm = 0, maxAff = 0, maxAffExact = 0, maxIntra = 0;
  const rows: string[] = [];
  for (const p of ref.poses) {
    const { raw: t, capped: cappedExact } = interTerms(p.xyz, false);
    const { capped } = interTerms(p.xyz, true);
    const q = Object.values(p.qvina.terms) as number[];
    const dT = Math.max(...t.map((v, k) => Math.abs(v - q[k])));
    const inter = W2(t);
    const aff = capped / (1 + 0.0585 * lig.numTors);
    const intra = intraEnergy(pairs, p.xyz.flat(), 1000, true);
    maxIntra = Math.max(maxIntra, Math.abs(intra - intraRef[p.name]));
    maxTerm = Math.max(maxTerm, dT); maxAff = Math.max(maxAff, Math.abs(aff - p.qvina.affinity));
    maxAffExact = Math.max(maxAffExact, Math.abs(cappedExact / (1 + 0.0585 * lig.numTors) - p.qvina.affinity));
    rows.push(`${p.name.padEnd(20)} qvina_aff=${p.qvina.affinity.toFixed(5)} ts_aff=${aff.toFixed(5)} inter_raw=${inter.toFixed(4)} inter_capped=${capped.toFixed(4)} intra(ts)=${intra.toFixed(4)} maxTermDiff=${dT.toExponential(2)}`);
  }
  console.log(rows.join('\n') + `\nintra pairs=${pairs.a.length}  max|term diff|=${maxTerm.toExponential(2)}  max|aff diff| qvina-table=${maxAff.toExponential(2)} exact-f64(capped)=${maxAffExact.toExponential(2)}`);
  expect(maxTerm).toBeLessThan(1e-4); // qvina prints 5 decimals
  expect(maxAff).toBeLessThan(0.02);
  // OPEN ISSUE: constant ~0.035 offset vs native wd_intra (wasm/test/intra_ref.json) on every pose. qvina's own parser reproduces the TS value, so the native
  // PDBQT-rebuild path (webdock_api.cpp build_pdbqt) counts one extra intra pair (429 vs 428). Not part of the printed affinity. Tighten to ~1e-3 once fixed.
  expect(maxIntra).toBeLessThan(0.05);
});

it('direct sum over the receptor arrays returned by buildGridsReply reproduces qvina-style energies (f32 coords)', () => {
  const box = { center: [7.46, 5.38, 21.97] as [number, number, number], size: [20, 18, 20] as [number, number, number] };
  const { receptor } = buildGridsReply(rec, { box, types: ['C_H'] });
  expect(receptor.types.length).toBeGreaterThan(0);
  expect(receptor.types.length).toBeLessThan(rec.xs.filter((t) => t >= 0).length);
  let maxd = 0;
  for (const p of ref.poses) {
    let a = 0, b = 0;
    lig.ligand.atoms.forEach((at, i) => {
      const t = XS_NAMES.indexOf(at.type as (typeof XS_NAMES)[number]);
      if (t < 0) return;
      for (let j = 0; j < receptor.types.length; j++) {
        const r = Math.hypot(receptor.xyz[3 * j] - p.xyz[i][0], receptor.xyz[3 * j + 1] - p.xyz[i][1], receptor.xyz[3 * j + 2] - p.xyz[i][2]);
        if (r < 8) a += pairEnergy(receptor.types[j], t, r);
      }
      for (let j = 0; j < rec.xs.length; j++) {
        if (rec.xs[j] < 0) continue;
        const r = Math.hypot(rec.xyz[3 * j] - p.xyz[i][0], rec.xyz[3 * j + 1] - p.xyz[i][1], rec.xyz[3 * j + 2] - p.xyz[i][2]);
        if (r < 8) b += pairEnergy(rec.xs[j], t, r);
      }
    });
    maxd = Math.max(maxd, Math.abs(a - b));
  }
  console.log(`receptor arrays: ${receptor.types.length}/${rec.xs.length} atoms kept; max |direct(sub) - direct(full)| over 10 poses = ${maxd.toExponential(2)} kcal/mol`);
  expect(maxd).toBeLessThan(1e-3);
});
