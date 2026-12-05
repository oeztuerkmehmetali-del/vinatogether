import { describe, expect, it } from 'vitest';
import { detectBackend } from './capabilities';

const okDevice = { destroy() {} };
const gpu = (adapter: unknown) => ({ requestAdapter: async () => adapter }) as never;
const good = { info: { isFallbackAdapter: false, description: 'x' }, requestDevice: async () => okDevice };
const iso = { crossOriginIsolated: true, SharedArrayBuffer: class {} };

describe('detectBackend', () => {
  it('webgpu on a real adapter', async () => {
    expect((await detectBackend({ navigator: { gpu: gpu(good) }, ...iso })).backend).toBe('webgpu');
  });
  it('fallback adapter -> wasm-mt when isolated', async () => {
    const a = { ...good, info: { isFallbackAdapter: true } };
    expect((await detectBackend({ navigator: { gpu: gpu(a) }, ...iso })).backend).toBe('wasm-mt');
  });
  it('null adapter, not isolated -> wasm-st', async () => {
    expect((await detectBackend({ navigator: { gpu: gpu(null) } })).backend).toBe('wasm-st');
  });
  it('device request failure -> wasm-st', async () => {
    const a = { ...good, requestDevice: async () => { throw new Error('lost'); } };
    const r = await detectBackend({ navigator: { gpu: gpu(a) } });
    expect(r.backend).toBe('wasm-st');
    expect(r.reason).toContain('lost');
  });
  it('no navigator.gpu, isolated but no SAB -> wasm-st', async () => {
    expect((await detectBackend({ navigator: {}, crossOriginIsolated: true })).backend).toBe('wasm-st');
  });
  it('software Vulkan/D3D adapter (e.g. Lavapipe/llvmpipe) is rejected even if isFallbackAdapter=false', async () => {
    const a = { ...good, info: { isFallbackAdapter: false, description: 'llvmpipe (LLVM 19)' } };
    expect((await detectBackend({ navigator: { gpu: gpu(a) }, ...iso })).backend).toBe('wasm-mt');
  });
});
