import { describe, expect, it } from 'vitest';
import type { Backend, DockResult } from '../core/types';
import { isLigandCapError, withEngineFallback } from './engine';

/** Engine whose backend names are in `broken` throw; every call is recorded. */
function fakeEngine(broken: Backend[]) {
  const calls: Backend[] = [];
  const job = async (b: Backend): Promise<DockResult> => {
    calls.push(b);
    if (broken.includes(b)) throw new Error(`${b} device lost`);
    return { backend: b, poses: [], elapsedMs: 1 };
  };
  return { job, calls };
}

describe('withEngineFallback', () => {
  it('does not retry when the first engine works', async () => {
    const e = fakeEngine(['wasm-mt']);
    const r = await withEngineFallback('webgpu', e.job);
    expect(r.backend).toBe('webgpu'); expect(r.failed).toEqual([]); expect(e.calls).toEqual(['webgpu']);
  });
  it('webgpu failure falls back to webgl', async () => {
    const e = fakeEngine(['webgpu']);
    const r = await withEngineFallback('webgpu', e.job);
    expect(r.backend).toBe('webgl'); expect(e.calls).toEqual(['webgpu', 'webgl']);
    expect(r.failed).toEqual([{ backend: 'webgpu', error: 'webgpu device lost' }]);
  });
  it('GPU failures fall back to wasm-mt, then wasm-st', async () => {
    const e = fakeEngine(['webgpu', 'webgl']);
    expect((await withEngineFallback('webgpu', e.job)).backend).toBe('wasm-mt');
    const f = fakeEngine(['webgl', 'wasm-mt']);
    expect((await withEngineFallback('webgl', f.job)).backend).toBe('wasm-st');
    expect(f.calls).toEqual(['webgl', 'wasm-mt', 'wasm-st']);
  });
  it('reports every engine when all fail', async () => {
    const e = fakeEngine(['webgpu', 'webgl', 'wasm-mt', 'wasm-st']);
    await expect(withEngineFallback('webgpu', e.job)).rejects.toThrow('webgpu: webgpu device lost; webgl: webgl device lost; wasm-mt: wasm-mt device lost; wasm-st: wasm-st device lost');
  });
  it('a working wasm-st leaves the ladder alone', async () => {
    const e = fakeEngine([]);
    expect((await withEngineFallback('wasm-st', e.job)).backend).toBe('wasm-st');
    expect((await withEngineFallback('wasm-mt', e.job)).backend).toBe('wasm-mt');
  });
  it('distinguishes per-ligand GPU capability caps from device/hardware failures', () => {
    expect(isLigandCapError('webgpu: ligand has 36 torsions, max 32')).toBe(true);
    expect(isLigandCapError('webgpu: ligand has 312 atoms (supported 1..256)')).toBe(true);
    expect(isLigandCapError('webgpu: ligand has 20000 mobile pairs, max 16384')).toBe(true);
    expect(isLigandCapError('WebGL: 40 torsions need 50 state floats per chain but this GPU captures 32')).toBe(true);
    expect(isLigandCapError('Error: WebGPU device lost during dock (VK_ERROR_DEVICE_LOST)')).toBe(false);
    expect(isLigandCapError('WebGPU adapter unavailable')).toBe(false);
  });
});
