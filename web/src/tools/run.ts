// Node-test convenience facade combining receptor (Apache-2.0/MIT) and ligand (GPL-2.0-only CLI) helpers.
// Browser production code runs them in two separate OS-thread Web Workers (tools.worker.ts vs. obabel.worker.ts).
import { checkValence, enumerateProtomers, molCounts, prepareLigand, prepareLigandBatch } from './obabel';
import { addHydrogens, addHydrogensWithPka, countH, detectPockets, prepareReceptor, toPdb, type Progress } from './receptor';
import type { PrepRequest, PrepResult } from './types';

export {
  addHydrogens, addHydrogensWithPka, checkValence, countH, detectPockets,
  enumerateProtomers, molCounts, prepareLigand, prepareLigandBatch, prepareReceptor, toPdb,
  type Progress,
};

const none: Progress = () => {};

/** Combined preparation helper for direct Node tests (browser UI uses api.ts across isolated workers). */
export async function prepareAll(req: PrepRequest, onProgress: Progress = none): Promise<PrepResult> {
  const ph = req.ph ?? 7.4;
  const phWindow = req.phWindow ?? 0;
  const receptor = await prepareReceptor(req.receptor, (f, s) => onProgress(f / 2, s), ph);
  const ligands = await prepareLigandBatch(req.ligands, ph, phWindow, (f, s) => onProgress(0.5 + f / 2, s));
  onProgress(1, 'done');
  return { receptor, ligands };
}
