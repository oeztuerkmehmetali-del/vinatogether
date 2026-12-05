import type { Backend } from '../core/types';

/** Runtime fallback when an engine fails (WebGPU init/dock error, device lost); null = nothing left to try. */
const FALLBACK: Record<Backend, Backend | null> = { webgpu: 'webgl', webgl: 'wasm-mt', 'wasm-mt': 'wasm-st', 'wasm-st': null };
export interface EngineFailure { backend: Backend; error: string }
export interface Laddered<T> { backend: Backend; value: T; failed: EngineFailure[] }

/** Runs `job` on `first` and, while it throws, on each fallback in turn; reports which one worked and why the others did not.
 *  `stop`: true when the job was called off (not an engine failure), so nothing further is tried. */
export async function withEngineFallback<T>(first: Backend, job: (b: Backend) => Promise<T>, stop?: () => boolean): Promise<Laddered<T>> {
  const failed: EngineFailure[] = [];
  for (let b: Backend | null = first; b; b = FALLBACK[b]) {
    try { return { backend: b, value: await job(b), failed }; }
    catch (e) { if (stop?.()) throw e; failed.push({ backend: b, error: e instanceof Error ? e.message : String(e) }); }
  }
  throw new Error(failed.map((f) => `${f.backend}: ${f.error}`).join('; '));
}
