// CPU receptor affinity grids: the Vina weighted inter-molecular sum (everything.cpp, weights from
// current_weights.cpp), no curl, cutoff 8 A, one map per requested ligand XS type. Hydrogens never score.
import type { GridSet } from '../core/types';
import { XS_NAMES, XS_RADII, xsHBondPossible, xsIsHydrophobic } from './atomTypes';
import type { Receptor } from './pdbqt';

export const CUTOFF = 8;
export const DEFAULT_SPACING = 0.375;
const W = { gauss1: -0.035579, gauss2: -0.005156, repulsion: 0.840245, hydrophobic: -0.035069, hbond: -0.587439 };

const slopeStep = (bad: number, good: number, x: number) => (x >= bad ? 0 : x <= good ? 1 : (x - bad) / (good - bad));

/** Unweighted Vina terms [gauss1, gauss2, repulsion, hydrophobic, hbond] for XS types t1,t2 at distance r (double precision). */
export function pairTerms(t1: number, t2: number, r: number): [number, number, number, number, number] {
  const d = r - (XS_RADII[t1] + XS_RADII[t2]);
  return [
    Math.exp(-((d / 0.5) ** 2)),
    Math.exp(-(((d - 3) / 2) ** 2)),
    d < 0 ? d * d : 0,
    xsIsHydrophobic(t1) && xsIsHydrophobic(t2) ? slopeStep(1.5, 0.5, d) : 0,
    xsHBondPossible(t1, t2) ? slopeStep(0, -0.7, d) : 0,
  ];
}

/** qvina's soft cap on positive energies (curl.h); v = Infinity disables it. */
export function softCap(e: number, v: number): number {
  return e > 0 && Number.isFinite(v) ? e * (v / (v + e)) : e;
}

/** Weighted pair energy for XS types t1,t2 at distance r (double precision, direct from the terms). */
export function pairEnergy(t1: number, t2: number, r: number): number {
  const t = pairTerms(t1, t2, r);
  return W.gauss1 * t[0] + W.gauss2 * t[1] + W.repulsion * t[2] + W.hydrophobic * t[3] + W.hbond * t[4];
}

/**
 * qvina's actual pair energy (precalculate_element::eval_fast): a step table over r^2 with factor 32; bin i holds the
 * mean of the exact energy at r=sqrt(i/32) and r=sqrt((i+1)/32). Differs from pairEnergy by up to ~0.03 kcal/mol per pair
 * in steep repulsive regions.
 */
export function pairEnergyQvinaTable(t1: number, t2: number, r2: number): number {
  const i = Math.floor(32 * r2);
  return (pairEnergy(t1, t2, Math.sqrt(i / 32)) + pairEnergy(t1, t2, Math.sqrt((i + 1) / 32))) / 2;
}

/** Cached linear-interpolation tables over r^2 (step 1/64 A^2, 4097 bins for r^2 in [0, 64]); exact Math.sqrt fallback only for r^2 < 1 A^2. */
const R2_SCALE = 64;
const R2_BINS = CUTOFF * CUTOFF * R2_SCALE + 2;
const r2TableCache = new Map<number, Float32Array>();
function getR2Table(t1: number, t2: number): Float32Array {
  const lo = t1 <= t2 ? t1 : t2, hi = t1 <= t2 ? t2 : t1;
  const key = (lo << 5) | hi;
  let tab = r2TableCache.get(key);
  if (!tab) {
    tab = new Float32Array(R2_BINS);
    for (let i = 0; i < R2_BINS; i++) tab[i] = pairEnergy(lo, hi, Math.sqrt(i / R2_SCALE));
    r2TableCache.set(key, tab);
  }
  return tab;
}

export interface GridBox { center: [number, number, number]; size: [number, number, number] }

/** qvina geometry: n = ceil(size/spacing) voxels, n+1 points, box re-centred on `center`. */
export function gridGeometry(box: GridBox, spacing = DEFAULT_SPACING) {
  if (!Number.isFinite(spacing) || spacing < 0.05) throw new Error(`invalid grid spacing: ${spacing}`);
  if (!box.center.every(Number.isFinite) || !box.size.every((s) => Number.isFinite(s) && s > 0 && s <= 2000)) {
    throw new Error('invalid grid box geometry');
  }
  const n = box.size.map((s) => Math.ceil(s / spacing - 1e-9));
  const origin = box.center.map((c, i) => c - (spacing * n[i]) / 2) as [number, number, number];
  return { origin, dims: n.map((v) => v + 1) as [number, number, number] };
}

export function buildGrids(rec: Receptor, box: GridBox, types: string[] = [...XS_NAMES], spacing = DEFAULT_SPACING): GridSet {
  const lig = types.map((t) => {
    const i = (XS_NAMES as readonly string[]).indexOf(t);
    if (i < 0) throw new Error(`unknown XS type ${t}`);
    return i;
  });
  const { origin, dims } = gridGeometry(box, spacing);
  const [nx, ny, nz] = dims;
  const pts = nx * ny * nz;
  if (!Number.isSafeInteger(pts) || pts <= 0 || pts > 16_777_216) {
    throw new Error(`grid dimensions too large (${nx}x${ny}x${nz})`);
  }
  const nLig = lig.length;
  const maps = types.map(() => new Float32Array(pts));
  if (nLig === 0) return { origin, spacing, dims, types, maps };

  // Pre-index cached r^2 LUTs by receptor XS type (0..16)
  const tablesByRec: Array<Float32Array[] | undefined> = new Array(XS_NAMES.length);
  for (let rt = 0; rt < XS_NAMES.length; rt++) tablesByRec[rt] = lig.map((lt) => getR2Table(rt, lt));

  const ox = origin[0], oy = origin[1], oz = origin[2];
  const invSp = 1 / spacing;
  const cutoff2 = CUTOFF * CUTOFF;
  const minX = ox - CUTOFF, maxX = ox + (nx - 1) * spacing + CUTOFF;
  const minY = oy - CUTOFF, maxY = oy + (ny - 1) * spacing + CUTOFF;
  const minZ = oz - CUTOFF, maxZ = oz + (nz - 1) * spacing + CUTOFF;
  const nRec = rec.xs.length;

  // Atom-centric splatting: visits only grid points inside each receptor atom's 8 A sphere (skips empty solvent blocks completely).
  for (let a = 0; a < nRec; a++) {
    const rt = rec.xs[a];
    if (rt < 0) continue;
    const ax = rec.xyz[3 * a], ay = rec.xyz[3 * a + 1], az = rec.xyz[3 * a + 2];
    if (ax < minX || ax > maxX || ay < minY || ay > maxY || az < minZ || az > maxZ) continue;
    const tabs = tablesByRec[rt]!;
    const z0 = Math.max(0, Math.ceil((az - CUTOFF - oz) * invSp));
    const z1 = Math.min(nz - 1, Math.floor((az + CUTOFF - oz) * invSp));
    const y0 = Math.max(0, Math.ceil((ay - CUTOFF - oy) * invSp));
    const y1 = Math.min(ny - 1, Math.floor((ay + CUTOFF - oy) * invSp));
    const x0 = Math.max(0, Math.ceil((ax - CUTOFF - ox) * invSp));
    const x1 = Math.min(nx - 1, Math.floor((ax + CUTOFF - ox) * invSp));

    for (let iz = z0; iz <= z1; iz++) {
      const dz = az - (oz + iz * spacing);
      const dz2 = dz * dz;
      if (dz2 > cutoff2) continue;
      const zBase = iz * ny;
      const remZ = cutoff2 - dz2;
      for (let iy = y0; iy <= y1; iy++) {
        const dy = ay - (oy + iy * spacing);
        const dy2 = dy * dy;
        if (dy2 > remZ) continue;
        const dyz2 = dy2 + dz2;
        const rowBase = (zBase + iy) * nx;
        const rx = Math.sqrt(cutoff2 - dyz2);
        const ix0 = Math.max(x0, Math.ceil((ax - rx - ox) * invSp));
        const ix1 = Math.min(x1, Math.floor((ax + rx - ox) * invSp));
        for (let ix = ix0; ix <= ix1; ix++) {
          const dx = ax - (ox + ix * spacing);
          const r2 = dx * dx + dyz2;
          if (r2 > cutoff2) continue;
          const o = rowBase + ix;
          if (r2 >= 1.0) {
            const f = r2 * R2_SCALE, i0 = f | 0, fr = f - i0;
            for (let j = 0; j < nLig; j++) {
              const t = tabs[j];
              maps[j][o] += t[i0] + fr * (t[i0 + 1] - t[i0]);
            }
          } else {
            const r = Math.sqrt(r2);
            for (let j = 0; j < nLig; j++) maps[j][o] += pairEnergy(rt, lig[j], r);
          }
        }
      }
    }
  }
  return { origin, spacing, dims, types, maps };
}
