// Receptor & pocket Web Worker (MIT + Apache-2.0 reduce + MIT/Qhull/UIUC fpocket).
// Contains zero GPL-2.0 imports; Open Babel ligand preparation runs in its own isolated obabel.worker.ts process.
/// <reference lib="webworker" />
import type { WorkerReply, WorkerRequest } from '../core/types';
import { addHydrogens, detectPockets, prepareReceptor } from '../tools/receptor';
import type { DetectOptions, ReceptorFormat } from '../tools/types';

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
    } else if (kind === 'prepareReceptor') {
      const p = payload as { receptor: { text: string; format: ReceptorFormat }; ph?: number };
      post({ id, ok: true, payload: await prepareReceptor(p.receptor, progress, p.ph ?? 7.4) });
    } else throw new Error(`unknown kind ${kind}`);
  } catch (err) {
    post({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
