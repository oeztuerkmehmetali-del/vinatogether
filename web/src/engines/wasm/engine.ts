// WebAssembly CPU engine (scip-qvina core, see wasm/README.md). Runs inside dock.worker; the module is
// compiled twice: wasm-st (no threads, works everywhere) and wasm-mt (pthreads, needs COOP/COEP).
// Arrays go into the module heap with one copy each; results are copied out, nothing is structured-cloned.
import type { DockRequest, ReceptorAtoms, DockResult, DockingEngine, GridSet, Ligand, Pose } from '../../core/types';
import { gridCacheKey } from '../shared';

/** The exported C API (wasm/src/webdock_api.cpp) plus the runtime views Emscripten gives us. */
export interface WdModule {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  HEAPF64: Float64Array;
  HEAP32: Int32Array;
  UTF8ToString(ptr: number): string;
  PThread?: { terminateAllThreads(): void };
  _malloc(n: number): number;
  _free(p: number): void;
  _wd_error(): number;
  _wd_set_grids?(origin: number, spacing: number, dims: number, ntypes: number, typeNames: number, maps: number): number;
  _wd_done_ptr?(): number;
  _wd_begin(origin: number, spacing: number, dims: number, ntypes: number, typeNames: number, maps: number, natoms: number,
    xyzq: number, adTypes: number, nb: number, bonds: number, movesOff: number, moves: number, exhaustiveness: number,
    seed: number, numModes: number, quickShare: number, wideMode: number): number;
  _wd_score_pose(coords: number): number;
  _wd_set_receptor(xyz: number, types: number, n: number, typeNames: number): number;
  _wd_start(threads: number): number;
  _wd_pump(): number;
  _wd_progress(): number;
  _wd_finish(coords: number, stats: number): number;
  _wd_end(): void;
}
export type WdFactory = (opts: { poolSize?: number; wasmMemory?: WebAssembly.Memory; locateFile?: (f: string) => string }) => Promise<WdModule>;

/** Shared heap for wasm-mt with the largest ceiling this device grants: 4 GB -> 2 GB -> 1 GB -> 512 MB -> 256 MB.
 *  Steps down cleanly on iOS Safari / 32-bit Android / low-RAM browsers that refuse large virtual address reservations. */
export function sharedHeap(make = (maximum: number) => new WebAssembly.Memory({ initial: 1024, maximum, shared: true })): WebAssembly.Memory {
  let last: unknown;
  for (const pages of [65536, 32768, 16384, 8192, 4096]) try { return make(pages); } catch (e) { last = e; }
  throw last;
}

const MAX_THREADS = 32;
const XS_NAMES = ['C_H', 'C_P', 'N_P', 'N_D', 'N_A', 'N_DA', 'O_P', 'O_D', 'O_A', 'O_DA', 'S_P', 'P_P', 'F_H', 'Cl_H', 'Br_H', 'I_H', 'Met_D'];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class WasmEngine implements DockingEngine {
  private mod: WdModule | null = null;
  private poolSize = 0;
  private receptor: ReceptorAtoms | undefined;
  private cachedGridKey = '';
  private cachedTypes = new Map<string, string>();
  private cachedRecKey = '';

  /** `factory` is injectable for tests; the default imports the Emscripten glue built by wasm/build.sh. */
  /** `maxThreads` caps the pthread pool (UI passes 4 on coarse-pointer phones; workers cannot read matchMedia). */
  constructor(readonly backend: 'wasm-st' | 'wasm-mt', private factory?: WdFactory, private maxThreads = MAX_THREADS) {}

  async init(receptor?: ReceptorAtoms): Promise<void> {
    this.receptor = receptor;
    if (this.backend === 'wasm-mt') {
      if (typeof SharedArrayBuffer === 'undefined' || !(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated)
        throw new Error('wasm-mt needs cross-origin isolation (COOP/COEP headers)');
      // Defer pthread pool allocation until dock() knows exhaustiveness, avoiding a throwaway 1-thread pool spawn.
      return;
    }
    await this.module(1);
  }

  /** Returns a module with at least `threads` pool workers (st: always one module). */
  private async module(threads: number): Promise<WdModule> {
    const need = this.backend === 'wasm-mt' ? Math.max(1, threads) : 0;
    if (this.mod && this.poolSize >= need) return this.mod;
    this.release();
    const create = this.factory ?? (this.backend === 'wasm-mt' ? (await import('../../../wasm/dist/wd-mt.js')).default : (await import('../../../wasm/dist/wd-st.js')).default);
    this.mod = await create({ poolSize: need, ...(this.backend === 'wasm-mt' && { wasmMemory: sharedHeap() }) });
    this.poolSize = need;
    return this.mod;
  }

  private release(): void {
    this.mod?.PThread?.terminateAllThreads();
    this.mod = null;
    this.poolSize = 0;
    this.cachedGridKey = '';
    this.cachedTypes.clear();
    this.cachedRecKey = '';
  }

  dispose(): void { this.release(); }

  /** Chains run on min(hardwareConcurrency, exhaustiveness) threads, or 1 thread in Wide mode to preserve sequential QuickVina-W octree history. */
  threadsFor(exhaustiveness: number, wideMode = false): number {
    if (this.backend === 'wasm-st' || wideMode) return 1;
    return Math.max(1, Math.min(navigator.hardwareConcurrency || 1, exhaustiveness, this.maxThreads));
  }

  async dock(req: DockRequest, onProgress?: (frac: number) => void): Promise<DockResult> {
    const t0 = performance.now();
    const threads = this.threadsFor(req.exhaustiveness, Boolean(req.wideMode));
    const mod = await this.module(threads);
    const mem = new Allocs(mod);
    try {
      this.begin(mod, mem, req.grids, req.ligand, req.exhaustiveness, req.seed, req.numModes, req.quickShare ?? 0, req.wideMode ? 1 : 0, req.receptor ?? this.receptor);
      if (mod._wd_start(threads) !== 0) throw new Error(mod.UTF8ToString(mod._wd_error()));
      const total = req.exhaustiveness;
      const donePtr = threads > 1 ? mod._wd_done_ptr?.() ?? 0 : 0;
      const waitAsync = (Atomics as unknown as { waitAsync?: (ia: Int32Array, idx: number, val: number, ms?: number) => { async: boolean; value: Promise<string> } }).waitAsync;
      let done = 0;
      while ((done = mod._wd_pump()) < total) {
        if (done < 0) throw new Error(mod.UTF8ToString(mod._wd_error()));
        onProgress?.(mod._wd_progress());
        if (threads > 1 && donePtr && waitAsync && mod.HEAP32.buffer instanceof SharedArrayBuffer) {
          const w = waitAsync(mod.HEAP32, donePtr >> 2, done, 40);
          if (w.async) await w.value;
        } else {
          await sleep(threads > 1 ? 40 : 0); // st: pump ran one chain; mt: threads run while we sleep
        }
      }
      onProgress?.(1);
      const natoms = req.ligand.atoms.length;
      const coords = mem.alloc(req.numModes * 3 * natoms * 4);
      const stats = mem.alloc(req.numModes * 3 * 8);
      const n = mod._wd_finish(coords, stats);
      if (n < 0) throw new Error(mod.UTF8ToString(mod._wd_error()));
      const poses: Pose[] = [];
      for (let i = 0; i < n; i++) {
        const c = mod.HEAPF32.slice(coords / 4 + i * 3 * natoms, coords / 4 + (i + 1) * 3 * natoms);
        const s = mod.HEAPF64.subarray(stats / 8 + 3 * i, stats / 8 + 3 * i + 3);
        poses.push({ coords: c, affinity: s[0], rmsdLower: s[1], rmsdUpper: s[2] });
      }
      return { backend: this.backend, poses, elapsedMs: performance.now() - t0 };
    } finally {
      mod._wd_end();
      mem.freeAll();
    }
  }

  async scorePose(grids: GridSet, ligand: Ligand, coords: Float32Array): Promise<number> {
    const mod = await this.module(1);
    const mem = new Allocs(mod);
    try {
      this.begin(mod, mem, grids, ligand, 1, 0, 1, 0, 0, this.receptor);
      const c = mem.alloc(coords.byteLength);
      mod.HEAPF32.set(coords, c / 4);
      return mod._wd_score_pose(c);
    } finally {
      mod._wd_end();
      mem.freeAll();
    }
  }

  private begin(mod: WdModule, mem: Allocs, g: GridSet, lig: Ligand, exhaustiveness: number, seed: number, numModes: number, quickShare: number, wideMode: number, rec?: ReceptorAtoms): void {
    const npts = g.dims[0] * g.dims[1] * g.dims[2];
    if (g.maps.length !== g.types.length) throw new Error('GridSet: maps.length != types.length');
    const origin = mem.alloc(24); mod.HEAPF64.set(g.origin, origin / 8);
    const dims = mem.alloc(12); mod.HEAP32.set(g.dims, dims / 4);

    // Persistent receptor-grid cache in Wasm: only upload maps whose content fingerprint is not already cached for this box+receptor.
    const recKey = rec ? gridCacheKey({ origin: [0, 0, 0], spacing: 1, dims: [1, 1, 1], types: [], maps: [] }, rec) : '';
    const geomKey = `${g.origin.join(',')}|${g.spacing}|${g.dims.join(',')}|${recKey}`;
    if (geomKey !== this.cachedGridKey) {
      this.cachedGridKey = geomKey;
      this.cachedTypes.clear();
    }
    const uploadIdx: number[] = [];
    const mapKeys: string[] = [];
    for (let i = 0; i < g.types.length; i++) {
      if (g.maps[i].length !== npts) throw new Error(`GridSet: map ${g.types[i]} has ${g.maps[i].length} values, expected ${npts}`);
      const mk = gridCacheKey({ origin: g.origin, spacing: g.spacing, dims: g.dims, types: [g.types[i]], maps: [g.maps[i]] });
      mapKeys.push(mk);
      if (!mod._wd_set_grids || this.cachedTypes.get(g.types[i]) !== mk) uploadIdx.push(i);
    }
    let mapsPtr = 0, typeNamesPtr = 0, uploadCount = 0;
    if (uploadIdx.length) {
      uploadCount = uploadIdx.length;
      mapsPtr = mem.alloc(uploadCount * npts * 4);
      uploadIdx.forEach((srcI, dstI) => mod.HEAPF32.set(g.maps[srcI], mapsPtr / 4 + dstI * npts));
      typeNamesPtr = mem.cstr(uploadIdx.map((i) => g.types[i]).join('\n'));
    } else {
      typeNamesPtr = mem.cstr('');
    }
    if (mod._wd_set_grids) {
      if (uploadCount > 0) {
        if (mod._wd_set_grids(origin, g.spacing, dims, uploadCount, typeNamesPtr, mapsPtr) !== 0)
          throw new Error(mod.UTF8ToString(mod._wd_error()));
        uploadIdx.forEach((i) => this.cachedTypes.set(g.types[i], mapKeys[i]));
      }
      mapsPtr = 0;
      uploadCount = 0;
    }

    const n = lig.atoms.length;
    const xyzq = mem.alloc(n * 32);
    lig.atoms.forEach((a, i) => mod.HEAPF64.set([a.x, a.y, a.z, a.charge], xyzq / 8 + 4 * i));
    const nb = lig.rotatableBonds.length;
    const bonds = mem.alloc(Math.max(1, nb) * 8);
    const off = mem.alloc((nb + 1) * 4);
    const nMoves = lig.rotatableBonds.reduce((s, b) => s + b.moves.length, 0);
    const moves = mem.alloc(Math.max(1, nMoves) * 4);
    let o = 0;
    lig.rotatableBonds.forEach((b, k) => {
      mod.HEAP32[bonds / 4 + 2 * k] = b.a;
      mod.HEAP32[bonds / 4 + 2 * k + 1] = b.b;
      mod.HEAP32[off / 4 + k] = o;
      mod.HEAP32.set(b.moves as unknown as ArrayLike<number>, moves / 4 + o);
      o += b.moves.length;
    });
    mod.HEAP32[off / 4 + nb] = o;
    const r = mod._wd_begin(origin, g.spacing, dims, uploadCount, typeNamesPtr, mapsPtr, n, xyzq,
      mem.cstr(lig.atoms.map((a) => a.ad).join('\n')), nb, bonds, off, moves, exhaustiveness, seed, numModes, quickShare, wideMode);
    if (r !== 0) throw new Error(mod.UTF8ToString(mod._wd_error()));
    if (rec) {
      if (recKey !== this.cachedRecKey) {
        const nr = rec.types.length;
        if (rec.xyz.length !== 3 * nr) throw new Error('ReceptorAtoms: xyz.length != 3 * types.length');
        const xyz = mem.alloc(Math.max(1, nr) * 12); mod.HEAPF32.set(rec.xyz, xyz / 4);
        const ty = mem.alloc(Math.max(1, nr)); mod.HEAPU8.set(rec.types, ty);
        if (mod._wd_set_receptor(xyz, ty, nr, mem.cstr((rec.typeNames ?? XS_NAMES).join('\n'))) !== 0) throw new Error(mod.UTF8ToString(mod._wd_error()));
        this.cachedRecKey = recKey;
      }
    } else if (this.cachedRecKey !== '') {
      mod._wd_set_receptor(0, 0, -1, mem.cstr(''));
      this.cachedRecKey = '';
    }
  }
}

/** Heap allocations of one call, freed together. */
class Allocs {
  private ptrs: number[] = [];
  constructor(private mod: WdModule) {}
  alloc(bytes: number): number {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > 0x7fff_ff00)
      throw new Error(`invalid wasm allocation size (${bytes} B)`);
    const p = this.mod._malloc(Math.max(8, bytes));
    if (!p) throw new Error('wasm heap exhausted');
    this.ptrs.push(p);
    return p;
  }
  cstr(s: string): number {
    const b = new TextEncoder().encode(s);
    const p = this.alloc(b.length + 1);
    this.mod.HEAPU8.set(b, p);
    this.mod.HEAPU8[p + b.length] = 0;
    return p;
  }
  freeAll(): void { this.ptrs.forEach((p) => this.mod._free(p)); this.ptrs = []; }
}
