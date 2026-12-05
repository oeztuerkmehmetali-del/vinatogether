import type { Backend } from './types';
import { openGl } from '../engines/webgl/engine';

export interface BackendChoice { backend: Backend; reason: string }

/** Subset of the globals detectBackend reads; inject a fake in tests. */
export interface CapabilityEnv {
  navigator: { gpu?: GPU };
  crossOriginIsolated?: boolean;
  SharedArrayBuffer?: unknown;
}

const SOFTWARE_GPU = /swiftshader|llvmpipe|lavapipe|softpipe|basic render|microsoft.*warp/i;

export async function detectBackend(env: CapabilityEnv = globalThis as unknown as CapabilityEnv, useGpu = true): Promise<BackendChoice> {
  let gpuNote = useGpu ? 'navigator.gpu missing' : 'GPU not selected';
  const gpu = useGpu ? env.navigator?.gpu : undefined;
  if (gpu) {
    try {
      const adapter = (await gpu.requestAdapter({ powerPreference: 'high-performance' })) ?? (await gpu.requestAdapter());
      const desc = [adapter?.info?.vendor, adapter?.info?.architecture, adapter?.info?.device, adapter?.info?.description].filter(Boolean).join(' ');
      if (!adapter) gpuNote = 'requestAdapter() returned null';
      // Current spec: adapter.info.isFallbackAdapter; older Chrome exposed adapter.isFallbackAdapter.
      // Some Linux Mesa drivers expose Lavapipe/llvmpipe with isFallbackAdapter=false, so also check adapter description.
      else if ((adapter.info?.isFallbackAdapter ?? (adapter as unknown as { isFallbackAdapter?: boolean }).isFallbackAdapter) || SOFTWARE_GPU.test(desc))
        gpuNote = `only a software WebGPU adapter available (${desc || 'fallback'})`;
      else {
        const device = await adapter.requestDevice();
        device.destroy();
        return { backend: 'webgpu', reason: `WebGPU adapter ok (${adapter.info?.description || adapter.info?.vendor || 'unknown'})` };
      }
    } catch (e) {
      gpuNote = `WebGPU device request failed: ${e instanceof Error ? e.message : e}`;
    }
  }
  if (useGpu) { // WebGL2 in a Web Worker needs OffscreenCanvas; test the same worker path dock.worker.ts uses
    const gl = openGl(false, true);
    if ('gl' in gl) {
      gl.gl.getExtension('WEBGL_lose_context')?.loseContext();
      return { backend: 'webgl', reason: `${gpuNote}; WebGL2 hardware GPU (${gl.renderer})` };
    }
    gpuNote += `; WebGL: ${gl.error}`;
  }
  if (env.crossOriginIsolated && typeof env.SharedArrayBuffer !== 'undefined')
    return { backend: 'wasm-mt', reason: `${gpuNote}; crossOriginIsolated + SharedArrayBuffer available` };
  return { backend: 'wasm-st', reason: `${gpuNote}; not cross-origin isolated or no SharedArrayBuffer` };
}
