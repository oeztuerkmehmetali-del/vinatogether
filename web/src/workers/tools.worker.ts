// Tools worker (CONTRACT.md section 2 shape). kinds:
//   addHydrogens   {text, format:'pdb'|'pdbqt'}                 -> PDB text (string)
//   detectPockets  {text, format, opts?:{padding}}               -> Pocket[]
//   prepare        PrepRequest (src/tools/types.ts)              -> PrepResult
// Progress = reply with payload {progress, stage}; errors = {ok:false, error}.
/// <reference lib="webworker" />
import type { WorkerReply, WorkerRequest } from '../core/types';
import { addHydrogens, detectPockets, prepareAll } from '../tools/run';
import type { DetectOptions, PrepRequest, ReceptorFormat } from '../tools/types';

const post = (m: WorkerReply) => (self as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const { id, kind, payload } = e.data;
  const progress = (progress: number, stage: string) => post({ id, ok: true, payload: { progress, stage } });
  try {
    if (kind === 'addHydrogens') {
      const p = payload as { text: string; format: ReceptorFormat };
      post({ id, ok: true, payload: await addHydrogens(p.text, p.format, progress) });
    } else if (kind === 'detectPockets') {
      const p = payload as { text: string; format: ReceptorFormat; opts?: DetectOptions };
      post({ id, ok: true, payload: await detectPockets(p.text, p.format, p.opts, progress) });
    } else if (kind === 'prepare') post({ id, ok: true, payload: await prepareAll(payload as PrepRequest, progress) });
    else throw new Error(`unknown kind ${kind}`);
  } catch (err) {
    post({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
