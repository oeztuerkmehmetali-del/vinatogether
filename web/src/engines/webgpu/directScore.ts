// Exact (f64, grid-free) ligand-receptor energy: qvina non_cache::eval. Used to rescore final poses and for scorePose;
// the GPU search itself runs on the interpolated GridSet.
import type { ReceptorAtoms } from '../../core/types';
import { FLAG_ACCEPTOR, FLAG_DONOR, FLAG_HYDROPHOBIC, XS_NAMES, xsFlags, xsRadius } from './ligandModel';

const CUTOFF2 = 64; // 8 A
const SOFT_CAP = 1000; // curl.h v for authentic evaluation
const W = { g1: -0.035579, g2: -0.005156, rep: 0.840245, hyd: -0.035069, hb: -0.587439 };

export const UNSCORED = 255;
const RADII = XS_NAMES.map(xsRadius);
const FLAGS = XS_NAMES.map(xsFlags);

const ramp = (bad: number, good: number, x: number) => (x >= bad ? 0 : x <= good ? 1 : (x - bad) / (good - bad));

/** Weighted Vina pair energy for XS indices a,b at distance r. */
export function pairEnergy(a: number, b: number, r: number): number {
  const d = r - (RADII[a] + RADII[b]);
  const fa = FLAGS[a], fb = FLAGS[b];
  let e = W.g1 * Math.exp(-((d / 0.5) ** 2)) + W.g2 * Math.exp(-(((d - 3) / 2) ** 2));
  if (d < 0) e += W.rep * d * d;
  if (fa & fb & FLAG_HYDROPHOBIC) e += W.hyd * ramp(1.5, 0.5, d);
  if (((fa & FLAG_DONOR) && (fb & FLAG_ACCEPTOR)) || ((fb & FLAG_DONOR) && (fa & FLAG_ACCEPTOR))) e += W.hb * ramp(0, -0.7, d);
  return e;
}

/** qvina's eval_fast table: lazily cached LUT (17x17 XS pairs x 2048 r^2 bins), mean at sqrt(i/32) and sqrt((i+1)/32). */
const LUT_BINS = 32 * CUTOFF2; // 2048
const pairLut = new Map<number, Float64Array>();
function pairEnergyTable(a: number, b: number, r2: number): number {
  const lo = a <= b ? a : b, hi = a <= b ? b : a;
  const key = (lo << 5) | hi;
  let tbl = pairLut.get(key);
  if (!tbl) {
    tbl = new Float64Array(LUT_BINS);
    let prev = pairEnergy(lo, hi, 0);
    for (let i = 0; i < LUT_BINS; i++) {
      const next = pairEnergy(lo, hi, Math.sqrt((i + 1) / 32));
      tbl[i] = 0.5 * (prev + next);
      prev = next;
    }
    pairLut.set(key, tbl);
  }
  const i = Math.floor(32 * r2);
  return i < LUT_BINS ? tbl[i] : 0;
}

export const softCap = (e: number) => (e > 0 ? (e * SOFT_CAP) / (SOFT_CAP + e) : e);

interface SpatialGrid {
  minX: number; minY: number; minZ: number;
  nx: number; ny: number; nz: number;
  head: Int32Array; next: Int32Array;
}
const recGrids = new WeakMap<ReceptorAtoms, SpatialGrid | null>();
const CELL = 8; // = sqrt(CUTOFF2), so every atom within 8 A lies in the 3x3x3 neighbour cells
const MAX_SPATIAL_CELLS = 1_000_000;

function spatialGrid(rec: ReceptorAtoms): SpatialGrid | null {
  if (recGrids.has(rec)) return recGrids.get(rec)!;
  const n = rec.types.length;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let j = 0; j < n; j++) {
    if (rec.types[j] === UNSCORED) continue;
    const x = rec.xyz[3 * j], y = rec.xyz[3 * j + 1], z = rec.xyz[3 * j + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) { recGrids.set(rec, null); return null; }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) minX = minY = minZ = maxX = maxY = maxZ = 0;
  const nx = Math.max(1, Math.floor((maxX - minX) / CELL) + 1);
  const ny = Math.max(1, Math.floor((maxY - minY) / CELL) + 1);
  const nz = Math.max(1, Math.floor((maxZ - minZ) / CELL) + 1);
  const cells = nx * ny * nz;
  if (!Number.isSafeInteger(cells) || cells <= 0 || cells > MAX_SPATIAL_CELLS) {
    recGrids.set(rec, null);
    return null;
  }
  const head = new Int32Array(cells).fill(-1);
  const next = new Int32Array(n).fill(-1);
  for (let j = n - 1; j >= 0; j--) {
    if (rec.types[j] === UNSCORED) continue;
    const cx = Math.floor((rec.xyz[3 * j] - minX) / CELL);
    const cy = Math.floor((rec.xyz[3 * j + 1] - minY) / CELL);
    const cz = Math.floor((rec.xyz[3 * j + 2] - minZ) / CELL);
    const c = (cz * ny + cy) * nx + cx;
    next[j] = head[c];
    head[c] = j;
  }
  const g: SpatialGrid = { minX, minY, minZ, nx, ny, nz, head, next };
  recGrids.set(rec, g);
  return g;
}

/**
 * Sum over scored ligand atoms of softCap(sum over receptor atoms within 8 A of the pair energy).
 * `ligXs[i]` is the ligand atom's XS index, or UNSCORED (hydrogens).
 */
export function directInter(rec: ReceptorAtoms, ligXs: Uint8Array, coords: ArrayLike<number>, qvinaTable: boolean): number {
  const n = rec.types.length;
  if (n === 0) return 0;
  const useGrid = n > 128;
  const g = useGrid ? spatialGrid(rec) : null;
  let total = 0;
  for (let i = 0; i < ligXs.length; i++) {
    const la = ligXs[i];
    if (la === UNSCORED) continue;
    const x = coords[3 * i], y = coords[3 * i + 1], z = coords[3 * i + 2];
    let e = 0;
    if (g) {
      const cx = Math.floor((x - g.minX) / CELL), cy = Math.floor((y - g.minY) / CELL), cz = Math.floor((z - g.minZ) / CELL);
      const x0 = Math.max(0, cx - 1), x1 = Math.min(g.nx - 1, cx + 1);
      const y0 = Math.max(0, cy - 1), y1 = Math.min(g.ny - 1, cy + 1);
      const z0 = Math.max(0, cz - 1), z1 = Math.min(g.nz - 1, cz + 1);
      for (let kz = z0; kz <= z1; kz++) {
        const zOff = kz * g.ny;
        for (let ky = y0; ky <= y1; ky++) {
          const yOff = (zOff + ky) * g.nx;
          for (let kx = x0; kx <= x1; kx++) {
            for (let j = g.head[yOff + kx]; j !== -1; j = g.next[j]) {
              const dx = rec.xyz[3 * j] - x, dy = rec.xyz[3 * j + 1] - y, dz = rec.xyz[3 * j + 2] - z;
              const r2 = dx * dx + dy * dy + dz * dz;
              if (r2 < CUTOFF2) e += qvinaTable ? pairEnergyTable(la, rec.types[j], r2) : pairEnergy(la, rec.types[j], Math.sqrt(r2));
            }
          }
        }
      }
    } else {
      for (let j = 0; j < n; j++) {
        const rt = rec.types[j];
        if (rt === UNSCORED) continue;
        const dx = rec.xyz[3 * j] - x, dy = rec.xyz[3 * j + 1] - y, dz = rec.xyz[3 * j + 2] - z;
        const r2 = dx * dx + dy * dy + dz * dz;
        if (r2 < CUTOFF2) e += qvinaTable ? pairEnergyTable(la, rt, r2) : pairEnergy(la, rt, Math.sqrt(r2));
      }
    }
    total += softCap(e);
  }
  return total;
}
