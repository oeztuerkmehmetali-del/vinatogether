// Dedicated isolated Web Worker for Open Babel 3.1.1 CLI Wasm (GPL-2.0-only).
// Contains zero Apache-2.0 imports; communicates solely via plain-text postMessage IPC (separate OS thread & Wasm heap).
/// <reference lib="webworker" />
import type { WorkerReply, WorkerRequest } from '../core/types';
import { prepareLigandBatch } from '../tools/obabel';
import type { LigandJob } from '../tools/types';

const post = (m: WorkerReply) => (self as DedicatedWorkerGlobalScope).postMessage(m);

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const { id, kind, payload } = e.data;
  const progress = (progress: number, stage: string) => post({ id, ok: true, payload: { progress, stage } });
  try {
    if (kind === 'prepareLigands') {
      const p = payload as { ligands: LigandJob[]; ph?: number; phWindow?: number; defer3d?: boolean };
      post({ id, ok: true, payload: await prepareLigandBatch(p.ligands, p.ph ?? 7.4, p.phWindow ?? 0, progress, Boolean(p.defer3d)) });
    } else {
      throw new Error(`unknown kind ${kind}`);
    }
  } catch (err) {
    post({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
