// WebGPU docking engine: Vina scoring + Monte-Carlo/BFGS search, one compute invocation per chain (f32).
// Parity with the Wasm engine is a tolerance (CONTRACT.md section 0), never identity.
import type { DockRequest, DockResult, DockingEngine, GridSet, Ligand, ReceptorAtoms } from '../../core/types';
import shaderRaw from './shader.wgsl?raw';
import { directInter } from './directScore';
import { buildLigandTables, torsionDivisor, type LigandTables } from './ligandModel';
import { clusterPoses, gpuChainsPerExh, gridCacheKey, ligandXs, normaliseReceptor, stepsPerChain } from '../shared';

export interface WebGPUEngineOptions {
  /** WGSL source; default is `shader.wgsl` loaded through Vite (`?raw`). Node harness passes the file contents. */
  shaderSource?: string;
  /** Injected `GPU` object (node `webgpu` package); default `navigator.gpu`. */
  gpu?: GPU;
  /** Chains run per unit of `exhaustiveness`. The contract's exhaustiveness = chains; on a GPU we fan out. Default 512. */
  chainsPerExhaustiveness?: number;
  /** MC steps per chain; default Vina's heuristic 70*3*(50 + natoms + 10*dof)/2. */
  stepsPerChain?: number;
  /** Target wall time of one dispatch (ms); keeps the GPU watchdog and the tab happy. */
  dispatchMs?: number;
  workgroupSize?: number;
  /** Rescore with qvina's r^2 step table (default true, matches qvina to ~5e-3) instead of the exact pair energy. */
  qvinaTable?: boolean;
}

const WG_BYTES = 128; // sizeof(Params)

export class WebGPUEngine implements DockingEngine {
  readonly backend = 'webgpu' as const;
  private device?: GPUDevice;
  private adapterName = 'unknown';
  private lostReason?: string;
  private readonly opts: WebGPUEngineOptions;
  private pipelines = new Map<string, { mc: GPUComputePipeline; fin: GPUComputePipeline; score?: GPUComputePipeline; module: GPUShaderModule; layout: GPUPipelineLayout }>();
  private bgl?: GPUBindGroupLayout;
  private cachedGrid?: { key: string; buf: GPUBuffer };

  constructor(opts: WebGPUEngineOptions = {}) { this.opts = opts; }

  get adapter(): string { return this.adapterName; }

  private receptor?: ReceptorAtoms;
  private lastK = 1;

  async init(receptor?: ReceptorAtoms): Promise<void> {
    this.receptor = receptor && normaliseReceptor(receptor);
    const gpu = this.opts.gpu ?? (globalThis as { navigator?: { gpu?: GPU } }).navigator?.gpu;
    if (!gpu) throw new Error('WebGPU init failed: navigator.gpu is not available (unsupported browser or insecure context)');
    let adapter: GPUAdapter | null;
    try { adapter = (await gpu.requestAdapter({ powerPreference: 'high-performance' })) ?? (await gpu.requestAdapter()); } // same choice as detectBackend
    catch (e) { throw new Error(`WebGPU init failed: requestAdapter threw: ${(e as Error).message}`); }
    if (!adapter) throw new Error('WebGPU init failed: no adapter (no GPU or blocklisted)');
    const info = adapter.info as GPUAdapterInfo | undefined;
    this.adapterName = [info?.vendor, info?.architecture, info?.device, info?.description].filter(Boolean).join(' ') || 'unnamed adapter';
    const l = adapter.limits;
    try {
      const reqLimits: Record<string, number> = {};
      if (l?.maxStorageBufferBindingSize) reqLimits.maxStorageBufferBindingSize = l.maxStorageBufferBindingSize;
      if (l?.maxBufferSize) reqLimits.maxBufferSize = l.maxBufferSize;
      try {
        this.device = await adapter.requestDevice(Object.keys(reqLimits).length ? { requiredLimits: reqLimits } : undefined);
      } catch {
        // Fallback to default device limits on drivers/browsers (e.g. strict Safari/WebKit or mobile) that reject verbatim adapter limits.
        this.device = await adapter.requestDevice();
      }
    } catch (e) { throw new Error(`WebGPU init failed: requestDevice threw: ${(e as Error).message}`); }
    this.device.lost.then(i => { this.lostReason = `${i.reason}: ${i.message}`; });
    const stor = (n: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({ binding: n, visibility: GPUShaderStage.COMPUTE, buffer: { type } });
    this.bgl = this.device.createBindGroupLayout({
      entries: [stor(0, 'uniform'), stor(1, 'read-only-storage'), stor(2, 'read-only-storage'), stor(3, 'read-only-storage'),
        stor(4, 'read-only-storage'), stor(5, 'storage'), stor(6, 'storage')],
    });
  }

  dispose(): void {
    this.cachedGrid?.buf.destroy();
    this.cachedGrid = undefined;
    this.device?.destroy();
    this.device = undefined;
    this.pipelines.clear();
  }

  private dev(): GPUDevice {
    if (!this.device) throw new Error('WebGPU engine not initialised (call init())');
    if (this.lostReason) throw new Error(`WebGPU device lost (${this.lostReason}); create a new engine`);
    return this.device;
  }

  private async shader(): Promise<string> {
    if (this.opts.shaderSource) return this.opts.shaderSource;
    return shaderRaw;
  }

  private async getPipelines(t: LigandTables, wg: number, needScore = false) {
    // Bucket array capacities to cut shader compilations by 90-98% across multi-ligand libraries; actual na/nt/np travel in Params.
    const naCap = Math.max(16, Math.ceil(t.natoms / 16) * 16);
    const ntCap = t.ntors <= 4 ? 4 : t.ntors <= 8 ? 8 : t.ntors <= 16 ? 16 : 32;
    const consts = `const NA_CAP: u32 = ${naCap}u;\nconst NT_CAP: u32 = ${ntCap}u;\n` +
      `const DOF_CAP: u32 = ${6 + ntCap}u;\nconst CS_CAP: u32 = ${7 + ntCap}u;\nconst WG: u32 = ${wg}u;\n`;
    let p = this.pipelines.get(consts);
    const device = this.dev();
    if (!p) {
      const module = device.createShaderModule({ code: consts + (await this.shader()) });
      const msgs = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
      if (msgs.length) throw new Error('WGSL compile failed: ' + msgs.map(m => `${m.lineNum}:${m.linePos} ${m.message}`).join('; '));
      const layout = device.createPipelineLayout({ bindGroupLayouts: [this.bgl!] });
      // async: the driver compiles off the GPU process's main thread, so the page and its 3D view keep drawing meanwhile
      const mk = (entryPoint: string) => device.createComputePipelineAsync({ layout, compute: { module, entryPoint } });
      const [mc, fin] = await Promise.all([mk('mc'), mk('finalize')]);
      p = { mc, fin, module, layout };
      if (this.pipelines.size >= 32) { const first = this.pipelines.keys().next().value; if (first) this.pipelines.delete(first); }
      this.pipelines.set(consts, p);
    }
    if (needScore && !p.score) {
      p.score = await device.createComputePipelineAsync({ layout: p.layout, compute: { module: p.module, entryPoint: 'score_coords' } });
    }
    return p;
  }

  private buf(data: ArrayBufferView | number, usage: number): GPUBuffer {
    const device = this.dev();
    const size = Math.max(16, typeof data === 'number' ? data : Math.ceil(data.byteLength / 4) * 4);
    const b = device.createBuffer({ size, usage, mappedAtCreation: typeof data !== 'number' });
    if (typeof data !== 'number') {
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      b.unmap();
    }
    return b;
  }

  private gridBuffer(grids: GridSet): { grid: GPUBuffer; npts: number } {
    if (grids.dims.some((d) => !Number.isInteger(d) || d < 2) || !(grids.spacing > 0) || !grids.origin.every(Number.isFinite))
      throw new Error('WebGPU: grid needs >= 2 points per axis, finite origin, and spacing > 0');
    const device = this.dev();
    const npts = grids.dims[0] * grids.dims[1] * grids.dims[2];
    const gbytes = grids.maps.length * npts * 4;
    if (gbytes > device.limits.maxStorageBufferBindingSize)
      throw new Error(`WebGPU: grid maps need ${gbytes} B but maxStorageBufferBindingSize is ${device.limits.maxStorageBufferBindingSize}; use a smaller box or coarser spacing`);
    const key = gridCacheKey(grids, this.receptor);
    if (this.cachedGrid?.key === key) return { grid: this.cachedGrid.buf, npts };
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const gridData = new Float32Array(grids.maps.length * npts);
    grids.maps.forEach((m, i) => { if (m.length !== npts) throw new Error(`grid map ${i} has ${m.length} values, expected ${npts}`); gridData.set(m, i * npts); });
    this.cachedGrid?.buf.destroy();
    const buf = this.buf(gridData, S);
    this.cachedGrid = { key, buf };
    return { grid: buf, npts };
  }

  /** Static GPU buffers for one (grid, ligand) pair; receptor grid buffer is cached persistently across ligands. */
  private upload(grids: GridSet, t: LigandTables) {
    const { grid, npts } = this.gridBuffer(grids);
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;

    const atomBuf = new ArrayBuffer(32 * t.natoms), av = new DataView(atomBuf);
    for (let i = 0; i < t.natoms; i++) {
      const o = 32 * i;
      for (let d = 0; d < 3; d++) av.setFloat32(o + 4 * d, t.local[3 * i + d], true);
      av.setUint32(o + 12, t.owner[i], true);
      av.setInt32(o + 16, t.gtype[i], true);
      av.setFloat32(o + 20, t.radius[i], true);
      av.setUint32(o + 24, t.flags[i], true);
      av.setUint32(o + 28, t.mask[i], true);
    }
    const frameBuf = new ArrayBuffer(Math.max(32, 32 * t.ntors)), fv = new DataView(frameBuf);
    for (let k = 0; k < t.ntors; k++) {
      const o = 32 * k;
      for (let d = 0; d < 3; d++) { fv.setFloat32(o + 4 * d, t.relOrigin[3 * k + d], true); fv.setFloat32(o + 16 + 4 * d, t.relAxis[3 * k + d], true); }
      fv.setInt32(o + 12, t.parent[k], true);
    }
    return {
      grid, atoms: this.buf(new Uint8Array(atomBuf), S), frames: this.buf(new Uint8Array(frameBuf), S),
      pairs: this.buf(t.pairs.length ? t.pairs : new Uint32Array(2), S), npts,
    };
  }

  private params(req: { grids: GridSet; box?: DockRequest['box'] }, t: LigandTables, o: {
    chains: number; seed: number; offset: number; steps: number; bfgs: number; chainOffset?: number; chainCount?: number;
  }): Uint8Array {
    const g = req.grids;
    const ab = new ArrayBuffer(WG_BYTES), u = new Uint32Array(ab), f = new Float32Array(ab);
    u[0] = o.seed >>> 0; u[1] = o.chains; u[2] = o.offset; u[3] = o.steps;
    const gs: [number, number, number] = [g.spacing * (g.dims[0] - 1), g.spacing * (g.dims[1] - 1), g.spacing * (g.dims[2] - 1)];
    const gc: [number, number, number] = [g.origin[0] + gs[0] / 2, g.origin[1] + gs[1] / 2, g.origin[2] + gs[2] / 2];
    const c = req.box?.center ?? gc, s = req.box?.size ?? gs;
    for (let d = 0; d < 3; d++) {
      f[4 + d] = c[d] - s[d] / 2; f[8 + d] = c[d] + s[d] / 2;
      f[12 + d] = g.origin[d]; f[16 + d] = g.dims[d];
    }
    u[7] = o.chainOffset ?? 0;
    u[11] = o.chainCount ?? o.chains;
    u[20] = g.dims[0] * g.dims[1] * g.dims[2]; u[21] = o.bfgs;
    f[22] = 1.2; f[23] = 2.0;        // temperature, mutation amplitude (monte_carlo.h)
    f[24] = 1e6; f[25] = 10;         // out-of-grid slope (main.cpp), hunt_cap
    f[26] = 1 / g.spacing; f[27] = g.spacing; f[28] = t.gyration;
    u[29] = t.natoms; u[30] = t.ntors; u[31] = t.pairs.length / 2;
    return new Uint8Array(ab);
  }

  private bind(buffers: { params: GPUBuffer; grid: GPUBuffer; atoms: GPUBuffer; frames: GPUBuffer; pairs: GPUBuffer; state: GPUBuffer; out: GPUBuffer }) {
    const b = buffers;
    return this.dev().createBindGroup({
      layout: this.bgl!,
      entries: [b.params, b.grid, b.atoms, b.frames, b.pairs, b.state, b.out].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  }

  private async readback(src: GPUBuffer, bytes: number): Promise<Float32Array> {
    const device = this.dev();
    const rb = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(src, 0, rb, 0, bytes);
    device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(rb.getMappedRange().slice(0));
    rb.unmap(); rb.destroy();
    return out;
  }

  /** [E_inter + E_intra, E_intra] of fixed lab coordinates. */
  private async rawScore(grids: GridSet, t: LigandTables, coords: Float32Array): Promise<[number, number]> {
    const device = this.dev();
    if (coords.length !== 3 * t.natoms) throw new Error(`scorePose: expected ${3 * t.natoms} coords, got ${coords.length}`);
    const p = await this.getPipelines(t, 1, true);
    const st = this.upload(grids, t);
    const U = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const out = this.buf(new Float32Array([...coords, 0, 0]), S);
    const params = this.buf(this.params({ grids }, t, { chains: 1, seed: 0, offset: 0, steps: 0, bfgs: 0 }), U);
    const dummyState = this.buf(16, S);
    const bg = this.bind({ params, grid: st.grid, atoms: st.atoms, frames: st.frames, pairs: st.pairs, state: dummyState, out });
    try {
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(p.score!); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(1); pass.end();
      device.queue.submit([enc.finish()]);
      const r = await this.readback(out, (3 * t.natoms + 2) * 4);
      return [r[3 * t.natoms], r[3 * t.natoms + 1]];
    } finally {
      for (const b of [st.atoms, st.frames, st.pairs, dummyState, out, params]) b.destroy();
    }
  }

  /** Vina score_only: (E_inter + E_intra - E_intra) / (1 + w * num_tors / 5) of the given pose, i.e. grid (inter) energy only. */
  async scorePose(grids: GridSet, ligand: Ligand, coords: Float32Array): Promise<number> {
    const t = buildLigandTables(ligand, grids);
    if (this.receptor) return directInter(this.receptor, ligandXs(t), coords, this.opts.qvinaTable ?? true) / torsionDivisor(t.numTors);
    const [total, intra] = await this.rawScore(grids, t, coords);
    return (total - intra) / torsionDivisor(t.numTors);
  }

  async dock(req: DockRequest, onProgress?: (frac: number) => void): Promise<DockResult> {
    const device = this.dev();
    const t0 = performance.now();
    if (req.receptor) this.receptor = normaliseReceptor(req.receptor);
    const t = buildLigandTables(req.ligand, req.grids);
    const baseChainsPerExh = this.opts.chainsPerExhaustiveness ?? 512;
    const chainsPerExh = this.opts.stepsPerChain !== undefined ? baseChainsPerExh : gpuChainsPerExh(baseChainsPerExh, req.quickShare);
    const chains = Math.max(1, req.exhaustiveness) * chainsPerExh;
    const ss = 2 * (7 + t.ntors) + 4;
    const stateBytes = chains * ss * 4, outBytes = chains * (3 * t.natoms + 2) * 4;
    if (stateBytes > device.limits.maxStorageBufferBindingSize || outBytes > device.limits.maxStorageBufferBindingSize) {
      throw new Error(`WebGPU: ${chains} chains need ${Math.max(stateBytes, outBytes)} B > maxStorageBufferBindingSize; lower exhaustiveness`);
    }
    const wg = this.opts.workgroupSize ?? 64;
    const p = await this.getPipelines(t, wg);
    const st = this.upload(req.grids, t);
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const state = this.buf(stateBytes, S), out = this.buf(outBytes, S);
    const paramsBuf = this.buf(WG_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const bg = this.bind({ params: paramsBuf, grid: st.grid, atoms: st.atoms, frames: st.frames, pairs: st.pairs, state, out });
    // Quick version: splits budget across chain count (~sqrt(quickShare)) and chain length (~sqrt(quickShare) with DOF mixing floor).
    const total = this.opts.stepsPerChain ?? stepsPerChain(t, baseChainsPerExh, req.quickShare);
    const bfgs = Math.floor((25 + t.natoms) / 3);
    const target = this.opts.dispatchMs ?? 12; // under one 60 Hz frame: a dispatch cannot be pre-empted and the page draws with the same GPU
    // Flexible ligands (ntors >= 10 -> NT_CAP = 16 or 32) spill a large per-thread BFGS Hessian in private memory.
    // Keep <10-torsion drug-like ligands at full-GPU batching (chains); slice flexible ligands across chain batches
    // (1024 chains for 10..16 torsions, 512 for >16 torsions; 1 step/submit) so Vulkan submits stay well under OS TDR.
    const batchCap = t.ntors > 16 ? Math.min(chains, 512) : t.ntors >= 10 || t.natoms >= 38 ? Math.min(chains, 1024) : chains;
    const sliced = batchCap < chains;

    let raw: Float32Array;
    try {
      const heavyWork = sliced || chains * Math.max(1, t.pairs.length / 2) > 500_000;
      let done = 0, k = heavyWork ? 1 : Math.max(1, Math.min(total, this.lastK));
      while (done < total) {
        const steps = sliced ? 1 : Math.min(k, total - done);
        let maxMs = 0.5;
        for (let first = 0; first < chains; first += batchCap) {
          const batch = Math.min(chains - first, batchCap);
          device.queue.writeBuffer(paramsBuf, 0, this.params(req, t, { chains, seed: req.seed, offset: done, steps, bfgs, chainOffset: first, chainCount: batch }));
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          pass.setPipeline(p.mc); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(Math.ceil(batch / wg)); pass.end();
          const ts = performance.now();
          device.queue.submit([enc.finish()]);
          await device.queue.onSubmittedWorkDone();
          const ms = Math.max(performance.now() - ts, 0.5);
          if (ms > maxMs) maxMs = ms;
          if (this.lostReason) throw new Error(`WebGPU device lost during dock (${this.lostReason})`);
          onProgress?.((done + steps * ((first + batch) / chains)) / total);
        }
        done += steps;
        k = Math.max(1, Math.min(total, k * 2, Math.round((steps * target) / maxMs)));
        this.lastK = k;
      }
      const rb = device.createBuffer({ size: outBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      try {
        const finChunk = Math.max(wg, Math.min(chains, 1024));
        for (let first = 0; first < chains; first += finChunk) {
          const batch = Math.min(chains - first, finChunk);
          device.queue.writeBuffer(paramsBuf, 0, this.params(req, t, { chains, seed: req.seed, offset: 0, steps: 0, bfgs: 0, chainOffset: first, chainCount: batch }));
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          pass.setPipeline(p.fin); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(Math.ceil(batch / wg)); pass.end();
          device.queue.submit([enc.finish()]);
          await device.queue.onSubmittedWorkDone();
          if (this.lostReason) throw new Error(`WebGPU device lost during finalize (${this.lostReason})`);
        }
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(out, 0, rb, 0, outBytes);
        device.queue.submit([enc.finish()]);
        await rb.mapAsync(GPUMapMode.READ);
        raw = new Float32Array(rb.getMappedRange().slice(0));
        rb.unmap();
      } finally {
        rb.destroy();
      }
    } finally {
      for (const b of [st.atoms, st.frames, st.pairs, state, out, paramsBuf]) b.destroy();
    }

    const poses = clusterPoses(raw, chains, t, req.numModes, this.receptor, this.opts.qvinaTable ?? true, 'WebGPU', req.grids);
    return { backend: 'webgpu', poses, elapsedMs: performance.now() - t0 };
  }
}
