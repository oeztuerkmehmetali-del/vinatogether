import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { buildGrids } from './grid';
import { parseReceptorPdbqt } from './pdbqt';

it('buildGrids timing, rec.pdbqt box 20x18x20, all 17 XS types', () => {
  const rec = parseReceptorPdbqt(readFileSync(new URL('./__fixtures__/rec.pdbqt', import.meta.url), 'utf8'));
  const t0 = performance.now();
  const g = buildGrids(rec, { center: [7.46, 5.38, 21.97], size: [20, 18, 20] });
  console.log(`buildGrids all ${g.types.length} types: ${(performance.now() - t0).toFixed(0)} ms (node ${process.version})`);
});
