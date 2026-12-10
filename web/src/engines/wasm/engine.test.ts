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
    expect(new WasmEngine('wasm-mt', undefined, 8).threadsFor(16, true)).toBe(1);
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

        // Nested torsion ownership on WebGPU/WebGL2: every rotatable bond must own >= 1 atom and preserve multi-level nesting
        const ownedCounts = new Array<number>(tables.ntors + 1).fill(0);
        for (let i = 0; i < tables.natoms; i++) ownedCounts[tables.owner[i]]++;
        for (let k = 0; k < tables.ntors; k++) expect(ownedCounts[k]).toBeGreaterThan(0);
        expect(Array.from(tables.parent).some((p) => p >= 0)).toBe(true);

        // Exact Mode-1 best_intra consistency on coarse grids (spacing 0.65): wd_finish affinity must equal exact wd_score_pose
        const coarseGrids = buildGrids(rec, box, gridTypesFor(lig), 0.65);
        const coarseDock = await engExact.dock({ grids: coarseGrids, ligand: lig, box, exhaustiveness: 4, seed: 2, numModes: 5, quickShare: 0.2, wideMode: false });
        const exactMode1 = await engExact.scorePose(coarseGrids, lig, coarseDock.poses[0].coords);
        expect(Math.abs(coarseDock.poses[0].affinity - exactMode1)).toBeLessThan(1e-3);

        // NaN coordinates must be rejected unconditionally by clusterPoses / heavyWithinGrid
        const { clusterPoses } = await import('../shared');
        const stride = 3 * tables.natoms + 2;
        const raw = new Float32Array(2 * stride);
        raw.set(std.poses[0].coords, 0);
        raw[0] = Number.NaN;
        raw[3 * tables.natoms] = -12.0;
        raw.set(std.poses[0].coords, stride);
        raw[stride + 3 * tables.natoms] = -8.0;
        const clustered = clusterPoses(raw, 2, tables, 5, recAtoms, true, 'test', grids);
        expect(clustered.length).toBe(1);
        expect(clustered[0].coords.every(Number.isFinite)).toBe(true);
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

      // Real WebGPUEngine and WebGLEngine fail closed before shader compile on >32 torsions or exh=128 buffer/texture overflow, falling back cleanly to Wasm
      vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
      const { WebGPUEngine } = await import('../webgpu/engine');
      const { WebGLEngine } = await import('../webgl/engine');
      const fakeGpu = {
        requestAdapter: async () => ({
          info: { vendor: 'test' },
          limits: { maxStorageBufferBindingSize: 16 * 1024 * 1024 },
          requestDevice: async () => ({
            limits: { maxStorageBufferBindingSize: 16 * 1024 * 1024 },
            lost: new Promise(() => {}),
            createBindGroupLayout: () => ({}),
          }),
        }),
      } as unknown as GPU;
      const glCtx = { MAX_TEXTURE_SIZE: 0x0d33, isContextLost: () => false, getParameter: (p: number) => (p === 0x0d33 ? 16384 : 0) } as unknown as WebGL2RenderingContext;
      const gpuEng = new WebGPUEngine({ gpu: fakeGpu });
      const glEng = new WebGLEngine({ gl: glCtx });
      await gpuEng.init();
      await glEng.init();
      const manyTorsLig = {
        ...lig,
        rotatableBonds: Array.from({ length: 33 }, () => ({ a: 0, b: 1, moves: new Uint32Array([1]) })),
      };
      await expect(gpuEng.dock({ grids, ligand: manyTorsLig, box, exhaustiveness: 8, seed: 42, numModes: 3 })).rejects.toThrow(/max 32/);
      await expect(glEng.dock({ grids, ligand: manyTorsLig, box, exhaustiveness: 8, seed: 42, numModes: 3 })).rejects.toThrow(/max 32/);
      const { withEngineFallback } = await import('../../ui/engine');
      const fallback = await withEngineFallback('webgpu', async (backend) => {
        if (backend === 'webgpu') return gpuEng.dock({ grids, ligand: lig, box, exhaustiveness: 128, seed: 42, numModes: 3 });
        if (backend === 'webgl') return glEng.dock({ grids, ligand: lig, box, exhaustiveness: 128, seed: 42, numModes: 3 });
        if (backend === 'wasm-mt') throw new Error('no SharedArrayBuffer');
        return eng.dock({ grids, ligand: lig, box, exhaustiveness: 2, seed: 42, numModes: 3, quickShare: 0.2, wideMode: false });
      });
      expect(fallback.backend).toBe('wasm-st');
      expect(fallback.failed.map((f) => f.backend)).toEqual(['webgpu', 'webgl', 'wasm-mt']);
      expect(fallback.failed[0].error).toContain('maxStorageBufferBindingSize');
      expect(fallback.failed[1].error).toContain('MAX_TEXTURE_SIZE');
      expect(fallback.value.poses.length).toBeGreaterThan(0);
    } finally {
      eng.dispose();
    }
  }, 60000);
});
