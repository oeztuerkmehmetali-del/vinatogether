// Pieces shared by the GPU engines (WebGPU, WebGL): receptor type remap, pose clustering, quick-version step budget.
import type { GridSet, Pose, ReceptorAtoms } from '../core/types';
import { UNSCORED, directInter } from './webgpu/directScore';
import { XS_NAMES, torsionDivisor, type LigandTables } from './webgpu/ligandModel';

const MIN_RMSD = 1.0;     // Vina main.cpp remove_redundant
const ENERGY_RANGE = 3.0; // Vina main.cpp default energy_range (kcal/mol above best mode)

function heavyWithinGrid(coords: ArrayLike<number>, offset: number, heavy: readonly number[], g?: GridSet): boolean {
  if (!g) return true;
  const x0 = g.origin[0] - 1e-3, y0 = g.origin[1] - 1e-3, z0 = g.origin[2] - 1e-3;
  const x1 = g.origin[0] + g.spacing * (g.dims[0] - 1) + 1e-3;
  const y1 = g.origin[1] + g.spacing * (g.dims[1] - 1) + 1e-3;
  const z1 = g.origin[2] + g.spacing * (g.dims[2] - 1) + 1e-3;
  for (let h = 0; h < heavy.length; h++) {
    const k = offset + 3 * heavy[h];
    const x = coords[k], y = coords[k + 1], z = coords[k + 2];
    if (!(x >= x0 && x <= x1 && y >= y0 && y <= y1 && z >= z0 && z <= z1)) return false;
  }
  return true;
}

/** Fast 64-bit FNV-1a fingerprint over receptor coordinates/types and strided grid map voxels to prevent stale worker cache hits. */
export function gridCacheKey(g: GridSet, rec?: ReceptorAtoms): string {
  let h1 = 0x811c9dc5, h2 = 0xcbf29ce4;
  const mix = (v: number) => {
    h1 = Math.imul(h1 ^ (v >>> 0), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((v >>> 16) ^ (v << 16)), 0x01000193) >>> 0;
  };
  if (rec) {
    const u32 = new Uint32Array(rec.xyz.buffer, rec.xyz.byteOffset, Math.floor(rec.xyz.byteLength / 4));
    mix(u32.length);
    for (let i = 0; i < u32.length; i++) mix(u32[i]);
    for (let i = 0; i < rec.types.length; i++) mix(rec.types[i]);
  }
  for (let i = 0; i < g.maps.length; i++) {
    const m = g.maps[i];
    const u32 = new Uint32Array(m.buffer, m.byteOffset, m.length);
    const step = Math.max(1, u32.length >> 12);
    mix(u32.length);
    for (let k = 0; k < u32.length; k += step) mix(u32[k]);
    if (u32.length > 0) mix(u32[u32.length - 1]);
  }
  return `${rec ? rec.types.length : 'none'}|${g.origin.join(',')}|${g.spacing}|${g.dims.join(',')}|${g.types.join(',')}|${h1.toString(16)}_${h2.toString(16)}`;
}

/** Remap receptor types to XS_NAMES indices (identity for Prep's typeNames). */
export function normaliseReceptor(r: ReceptorAtoms): ReceptorAtoms {
  if (!r.typeNames) return r;
  const map = r.typeNames.map((n) => {
    const idx = (XS_NAMES as readonly string[]).indexOf(n);
    return idx < 0 ? UNSCORED : idx;
  });
  if (map.some((v, i) => v !== i) || r.types.some((v) => v !== UNSCORED && v >= map.length)) {
    return { xyz: r.xyz, types: Uint8Array.from(r.types, (v) => (v === UNSCORED || v >= map.length ? UNSCORED : map[v])) };
  }
  return r;
}

export function ligandXs(t: LigandTables): Uint8Array {
  return Uint8Array.from(t.xs, x => (x ? (XS_NAMES as readonly string[]).indexOf(x) : UNSCORED));
}

/** Effective parallel chains per exhaustiveness unit on GPU.
 *  In Quick mode, splits the budget across both chain count and chain length (~sqrt(quickShare) each)
 *  so flexible ligands keep enough MC steps per chain to explore all rotatable bonds. */
export function gpuChainsPerExh(baseChainsPerExh: number, quickShare?: number): number {
  if (!quickShare || quickShare <= 0 || quickShare >= 1) return baseChainsPerExh;
  return Math.max(16, Math.ceil(baseChainsPerExh * Math.sqrt(quickShare)));
}

/** MC steps per chain: the CPU engine's per-run budget spread over `chainsPerExh` parallel chains (same total steps on CPU and GPU).
 *  In Quick mode, uses ~sqrt(quickShare) of normal chain length with a rotatable-bond-proportional mixing floor (2 * (2 + ntors),
 *  capped at normal chain length) so flexible ligands do not starve before touching every torsion. */
export function stepsPerChain(t: LigandTables, chainsPerExh: number, quickShare?: number): number {
  const vinaSteps = Math.floor((70 * 3 * (50 + t.natoms + 10 * (6 + t.ntors))) / 2);
  const normal = Math.max(1, Math.ceil(vinaSteps / chainsPerExh));
  if (!quickShare || quickShare <= 0 || quickShare >= 1) return normal;
  const minMixing = 2 * (2 + t.ntors);
  return Math.min(normal, Math.max(1, Math.ceil(normal * Math.sqrt(quickShare)), minMixing));
}

/**
 * Sort chain bests, drop poses within MIN_RMSD of a better one, convert to Vina affinities.
 * `raw` per chain: 3*natoms lab coords, e_total, e_intra.
 */
export function clusterPoses(raw: Float32Array, chains: number, t: LigandTables, numModes: number,
  receptor: ReceptorAtoms | undefined, qvinaTable: boolean, who: string, grids?: GridSet): Pose[] {
  const stride = 3 * t.natoms + 2;
  const heavy: number[] = [];
  for (let i = 0; i < t.gtype.length; i++) if (t.gtype[i] >= 0) heavy.push(i);
  const idx: number[] = [];
  for (let c = 0; c < chains; c++) {
    if (Number.isFinite(raw[c * stride + 3 * t.natoms]) && heavyWithinGrid(raw, c * stride, heavy, grids)) idx.push(c);
  }
  idx.sort((a, b) => raw[a * stride + 3 * t.natoms] - raw[b * stride + 3 * t.natoms]);
  const minSum2 = MIN_RMSD * MIN_RMSD * heavy.length;
  const farEnough = (c1: number, c2: number) => {
    const o1 = c1 * stride, o2 = c2 * stride;
    let s = 0;
    for (let h = 0; h < heavy.length; h++) {
      const k = 3 * heavy[h];
      const dx = raw[o1 + k] - raw[o2 + k], dy = raw[o1 + k + 1] - raw[o2 + k + 1], dz = raw[o1 + k + 2] - raw[o2 + k + 2];
      s += dx * dx + dy * dy + dz * dz;
      if (s >= minSum2) return true;
    }
    return false;
  };
  const rmsdUb = (a: Float32Array, b: Float32Array) => {
    let s = 0;
    for (let h = 0; h < heavy.length; h++) {
      const k = 3 * heavy[h];
      const dx = a[k] - b[k], dy = a[k + 1] - b[k + 1], dz = a[k + 2] - b[k + 2];
      s += dx * dx + dy * dy + dz * dz;
    }
    return Math.sqrt(s / heavy.length);
  };
  const kept: number[] = [];
  for (const c of idx) {
    if (kept.length >= numModes) break;
    if (kept.every(k => farEnough(k, c))) kept.push(c);
  }
  if (!kept.length) throw new Error(`${who} dock produced no finite pose`);
  const at = (c: number) => raw.subarray(c * stride, c * stride + 3 * t.natoms);

  const div = torsionDivisor(t.numTors);
  // final affinity: exact direct-sum inter energy when receptor atoms are known, else the interpolated grid total.
  // Match Vina main.cpp: sort by exact total energy first, then subtract the true best mode's intramolecular energy.
  const xs = ligandXs(t);
  const totals = new Map<number, number>(kept.map(c => {
    const intra = raw[c * stride + 3 * t.natoms + 1];
    const e = receptor ? directInter(receptor, xs, at(c), qvinaTable) + intra : raw[c * stride + 3 * t.natoms];
    return [c, e];
  }));
  kept.sort((a, b) => totals.get(a)! - totals.get(b)!);
  const intraBest = raw[kept[0] * stride + 3 * t.natoms + 1];
  const aff = new Map<number, number>(kept.map(c => [c, (totals.get(c)! - intraBest) / div]));
  // Vina rmsd lower bound: per atom nearest same-type atom, both directions, take the larger
  const lb = (a: Float32Array, b: Float32Array) => {
    const dir = (x: Float32Array, y: Float32Array) => {
      let s = 0;
      for (const i of heavy) {
        let m = Infinity;
        for (const j of heavy) if (t.xs[i] === t.xs[j]) m = Math.min(m, (x[3 * i] - y[3 * j]) ** 2 + (x[3 * i + 1] - y[3 * j + 1]) ** 2 + (x[3 * i + 2] - y[3 * j + 2]) ** 2);
        s += m;
      }
      return Math.sqrt(s / heavy.length);
    };
    return Math.max(dir(a, b), dir(b, a));
  };
  const best = at(kept[0]);
  const bestAff = aff.get(kept[0])!;
  return kept
    .filter(c => aff.get(c)! <= bestAff + ENERGY_RANGE)
    .map(c => ({
      coords: Float32Array.from(at(c)),
      affinity: aff.get(c)!,
      rmsdLower: c === kept[0] ? 0 : lb(best, at(c)),
      rmsdUpper: c === kept[0] ? 0 : rmsdUb(best, at(c)),
    }));
}

/**
 * Lazy-coordinate variant of clusterPoses (for WebGL2, where host forwardKinematics builds coords from confs).
 * Sorts chains by `eTotal(c)` first and materialises coordinates only for candidates examined before `numModes` poses are found.
 */
export function clusterPosesLazy(chains: number, t: LigandTables, numModes: number,
  eTotal: (c: number) => number, eIntra: (c: number) => number, coordsOf: (c: number, out: Float32Array) => void,
  receptor: ReceptorAtoms | undefined, qvinaTable: boolean, who: string, grids?: GridSet): Pose[] {
  const n3 = 3 * t.natoms;
  const heavy: number[] = [];
  for (let i = 0; i < t.gtype.length; i++) if (t.gtype[i] >= 0) heavy.push(i);
  const idx: number[] = [];
  for (let c = 0; c < chains; c++) if (Number.isFinite(eTotal(c))) idx.push(c);
  idx.sort((a, b) => eTotal(a) - eTotal(b));
  const minSum2 = MIN_RMSD * MIN_RMSD * heavy.length;
  const farEnough = (a: Float32Array, b: Float32Array) => {
    let s = 0;
    for (let h = 0; h < heavy.length; h++) {
      const k = 3 * heavy[h];
      const dx = a[k] - b[k], dy = a[k + 1] - b[k + 1], dz = a[k + 2] - b[k + 2];
      s += dx * dx + dy * dy + dz * dz;
      if (s >= minSum2) return true;
    }
    return false;
  };
  const rmsdUb = (a: Float32Array, b: Float32Array) => {
    let s = 0;
    for (let h = 0; h < heavy.length; h++) {
      const k = 3 * heavy[h];
      const dx = a[k] - b[k], dy = a[k + 1] - b[k + 1], dz = a[k + 2] - b[k + 2];
      s += dx * dx + dy * dy + dz * dz;
    }
    return Math.sqrt(s / heavy.length);
  };
  const kept: { c: number; coords: Float32Array }[] = [];
  let scratch = new Float32Array(n3);
  for (const c of idx) {
    if (kept.length >= numModes) break;
    coordsOf(c, scratch);
    if (!heavyWithinGrid(scratch, 0, heavy, grids)) continue;
    if (kept.every(k => farEnough(k.coords, scratch))) {
      kept.push({ c, coords: scratch });
      scratch = new Float32Array(n3);
    }
  }
  if (!kept.length) throw new Error(`${who} dock produced no finite pose`);
  const div = torsionDivisor(t.numTors);
  const xs = ligandXs(t);
  const rawScored = kept.map(({ c, coords }) => {
    const intra = eIntra(c);
    const total = receptor ? directInter(receptor, xs, coords, qvinaTable) + intra : eTotal(c);
    return { c, coords, intra, total };
  });
  rawScored.sort((a, b) => a.total - b.total);
  const intraBest = rawScored[0].intra;
  const scored = rawScored.map((s) => ({ c: s.c, coords: s.coords, affinity: (s.total - intraBest) / div }));
  const lb = (a: Float32Array, b: Float32Array) => {
    const dir = (x: Float32Array, y: Float32Array) => {
      let s = 0;
      for (const i of heavy) {
        let m = Infinity;
        for (const j of heavy) if (t.xs[i] === t.xs[j]) m = Math.min(m, (x[3 * i] - y[3 * j]) ** 2 + (x[3 * i + 1] - y[3 * j + 1]) ** 2 + (x[3 * i + 2] - y[3 * j + 2]) ** 2);
        s += m;
      }
      return Math.sqrt(s / heavy.length);
    };
    return Math.max(dir(a, b), dir(b, a));
  };
  const best = scored[0].coords;
  const bestAff = scored[0].affinity;
  return scored
    .filter((s) => s.affinity <= bestAff + ENERGY_RANGE)
    .map((s, i) => ({
      coords: s.coords,
      affinity: s.affinity,
      rmsdLower: i === 0 ? 0 : lb(best, s.coords),
      rmsdUpper: i === 0 ? 0 : rmsdUb(best, s.coords),
    }));
}
