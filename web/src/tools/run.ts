// Node-test convenience facade combining receptor + lazy RDKit (Apache-2.0/MIT/BSD) and Open Babel pH (GPL-2.0-only CLI) helpers.
// Browser production code runs them in two separate OS-thread Web Workers (tools.worker.ts vs. obabel.worker.ts).
import { checkValence, enumerateProtomers, molCounts, prepareLigand as prepareLigandObabel, prepareLigandBatch, protonateLigand } from './obabel';
import { embedPuckersRdkit } from './rdkit';
import { addHydrogens, addHydrogensWithPka, countH, detectPockets, prepareReceptor, toPdb, type Progress } from './receptor';
import type { LigandFormat, PrepRequest, PrepResult } from './types';

export {
  addHydrogens, addHydrogensWithPka, checkValence, countH, detectPockets,
  embedPuckersRdkit, enumerateProtomers, molCounts, prepareLigandBatch, prepareReceptor, toPdb,
  type Progress,
};

/**
 * Protonates a ligand at `ph` via Open Babel phmodel rules and (when input has no 3D coords) embeds 1–4 distinct
 * low-energy ring puckers via lazy-loaded RDKit ETKDGv3 + MMFF94s, falling back to Eigen-enabled Open Babel --gen3d.
 */
export async function prepareLigand(
  text: string, format: LigandFormat, ph = 7.4, maxPuckers = 4,
): Promise<{ mol: string; gen3d: boolean; puckers?: string[] }> {
  const p = await protonateLigand(text, format, ph);
  if (p.mol) return { mol: p.mol, gen3d: false };
  try {
    const puckers = await embedPuckersRdkit(p.phSmiles!, maxPuckers, 20260101);
    return { mol: puckers[0], gen3d: true, puckers: puckers.length > 1 ? puckers : undefined };
  } catch {
    return prepareLigandObabel(text, format, ph);
  }
}

const none: Progress = () => {};

/** Combined preparation helper for direct Node tests (browser UI uses api.ts across isolated workers). */
export async function prepareAll(req: PrepRequest, onProgress: Progress = none): Promise<PrepResult> {
  const ph = req.ph ?? 7.4;
  const phWindow = req.phWindow ?? 0;
  const maxPuckers = req.maxPuckers ?? 4;
  const receptor = await prepareReceptor(req.receptor, (f, s) => onProgress(f / 2, s), ph);
  const defer3d = phWindow <= 0;
  const ligands = await prepareLigandBatch(req.ligands, ph, phWindow, (f, s) => onProgress(0.5 + f * 0.25, s), defer3d);
  if (defer3d) {
    for (let i = 0; i < ligands.length; i++) {
      const l = ligands[i];
      if (!l.ok || !l.phSmiles) continue;
      onProgress(0.75 + 0.25 * (i / Math.max(ligands.length, 1)), `3D conformers ${i + 1} of ${ligands.length}: ${l.name}`);
      try {
        const puckers = await embedPuckersRdkit(l.phSmiles, maxPuckers, 20260101);
        const mol = puckers[0];
        ligands[i] = { ...l, ...molCounts(mol), mol, puckers: puckers.length > 1 ? puckers : undefined, phSmiles: undefined, gen3d: true };
      } catch {
        try {
          const fb = await prepareLigandObabel(req.ligands[i].text, req.ligands[i].format as LigandFormat, ph);
          ligands[i] = { ...l, ...molCounts(fb.mol), mol: fb.mol, phSmiles: undefined, gen3d: fb.gen3d };
        } catch (e) {
          ligands[i] = { ...l, ok: false, phSmiles: undefined, error: e instanceof Error ? e.message : String(e) };
        }
      }
    }
  }
  onProgress(1, 'done');
  return { receptor, ligands };
}
