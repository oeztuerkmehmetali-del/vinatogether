import { afterEach, describe, expect, it, vi } from 'vitest';
import { WasmEngine, sharedHeap } from './engine';

afterEach(() => vi.unstubAllGlobals());

describe('WasmEngine thread count', () => {
  it('defaults to min(cores, exhaustiveness, 32)', () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 64 });
    expect(new WasmEngine('wasm-mt').threadsFor(100)).toBe(32);
    expect(new WasmEngine('wasm-mt').threadsFor(8)).toBe(8);
  });
  it('maxThreads caps the pool', () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
    expect(new WasmEngine('wasm-mt', undefined, 4).threadsFor(16)).toBe(4);
    expect(new WasmEngine('wasm-mt', undefined, 4).threadsFor(2)).toBe(2);
    expect(new WasmEngine('wasm-st', undefined, 4).threadsFor(16)).toBe(1);
  });
});

describe('sharedHeap', () => {
  it('steps down from 4 GB down to 256 MB when the browser refuses large reservations, and rethrows when nothing fits', () => {
    const tried: number[] = [];
    const mem = {} as WebAssembly.Memory;
    expect(sharedHeap((p) => { tried.push(p); if (p > 8192) throw new RangeError('Array buffer allocation failed'); return mem; })).toBe(mem);
    expect(tried).toEqual([65536, 32768, 16384, 8192]);
    expect(() => sharedHeap(() => { throw new RangeError('Array buffer allocation failed'); })).toThrow('Array buffer allocation failed');
  });
});

describe('WasmEngine wideMode integration', () => {
  it('docks in both Standard (wideMode=false) and Blind QVina-W (wideMode=true) inside real wd-st.wasm', async () => {
    const { readFileSync } = await import('node:fs');
    const { parseReceptorPdbqt, parseLigandPdbqt } = await import('../../prep/pdbqt');
    const { buildGrids } = await import('../../prep/grid');
    const { gridTypesFor } = await import('../../prep/api');
    const rec = parseReceptorPdbqt(readFileSync(new URL('../../prep/__fixtures__/rec.pdbqt', import.meta.url), 'utf8'));
    const { ligand: lig } = parseLigandPdbqt(readFileSync(new URL('../../prep/__fixtures__/lig.pdbqt', import.meta.url), 'utf8'));
    const box = { center: [7.46, 5.38, 21.97] as [number, number, number], size: [20, 18, 20] as [number, number, number] };
    const grids = buildGrids(rec, box, gridTypesFor(lig));
    const eng = new WasmEngine('wasm-st');
    await eng.init();
    try {
      const std = await eng.dock({ grids, ligand: lig, box, exhaustiveness: 2, seed: 42, numModes: 5, quickShare: 0.2, wideMode: false });
      const wide = await eng.dock({ grids, ligand: lig, box, exhaustiveness: 2, seed: 42, numModes: 5, quickShare: 0.2, wideMode: true });
      expect(std.poses.length).toBeGreaterThan(0);
      expect(wide.poses.length).toBeGreaterThan(0);
      expect(Number.isFinite(std.poses[0].affinity)).toBe(true);
      expect(Number.isFinite(wide.poses[0].affinity)).toBe(true);
      expect(wide.poses[0].affinity).toBeLessThan(-5);

      // Exact Vina fractional num_tors divisor parity between Wasm and GPU direct scorer (no raw TORSDOF hack)
      const { buildLigandTables, torsionDivisor, XS_NAMES } = await import('../webgpu/ligandModel');
      const { directInter } = await import('../webgpu/directScore');
      const { ligandXs, gpuChainsPerExh, stepsPerChain } = await import('../shared');
      const recAtoms = { xyz: Float32Array.from(rec.xyz), types: Uint8Array.from(rec.xs, (t) => (t < 0 ? 255 : t)), typeNames: [...XS_NAMES] };
      const engExact = new WasmEngine('wasm-st');
      await engExact.init(recAtoms);
      try {
        const wasmAff = await engExact.scorePose(grids, lig, std.poses[0].coords);
        const tables = buildLigandTables(lig, grids);
        const gpuAff = directInter(recAtoms, ligandXs(tables), std.poses[0].coords, true) / torsionDivisor(tables.numTors);
        expect(Math.abs(wasmAff - gpuAff)).toBeLessThan(0.01);
      } finally {
        engExact.dispose();
      }

      // GPU Quick mode splits budget across chain count and length with DOF mixing floor for flexible ligands
      const flexTables = { natoms: 45, ntors: 12 } as Parameters<typeof stepsPerChain>[0];
      const qChains = gpuChainsPerExh(512, 0.2);
      const qSteps = stepsPerChain(flexTables, 512, 0.2);
      expect(qChains).toBeLessThan(512);
      expect(qSteps).toBeGreaterThanOrEqual(2 * (2 + flexTables.ntors));
      expect(qChains * qSteps).toBeLessThan(512 * stepsPerChain(flexTables, 512) * 0.35);
    } finally {
      eng.dispose();
    }
  }, 30000);
});
