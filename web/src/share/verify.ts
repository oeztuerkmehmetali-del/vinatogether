// Zero-trust verification of docking results received from peers in a shared campaign.
// Every participant already holds the SHA-256-verified receptor, ligand inputs, and search box.
// Finding a low-energy pose is expensive (Monte Carlo + BFGS), whereas checking covalent geometry
// and computing exact Vina direct-sum + intramolecular energy takes < 0.1 ms/pose (~0.7 ms per 9-mode ligand; ~1.1 ms with ECDSA verifyDone).
import type { Backend, Ligand, Pose, ReceptorAtoms } from '../core/types';
import { directInter, UNSCORED } from '../engines/webgpu/directScore';
import { parseReceptor, receptorAtomsNear } from '../prep/api';
import { XS_NAMES } from '../prep/atomTypes';
import { buildIntraPairs, intraEnergy, type IntraPairs } from '../prep/intra';
import { prepareMolecule, type MolFormat } from '../prep/molecule';
import { parseLigandPdbqt } from '../prep/pdbqt';
import { gridSpacingForBox } from '../ui/box';
import type { Box, MolInput } from '../ui/client';
import { okPoses } from '../ui/resume';

export const ALLOWED_ENGINES = new Set<Backend>(['webgpu', 'webgl', 'wasm-mt', 'wasm-st']);
export const MAX_MODES_CAP = 20;
export const MAX_SECS_CAP = 86_400;
export const MAX_COORD_ABS = 100_000;
/** Cross-backend tolerance (kcal/mol): covers f32 GPU vs f64 Wasm and qvina r^2 LUT vs analytical Vina (~0.07 kcal/mol typical). */
export const SCORE_TOLERANCE_KCAL = 0.5;
/** Covalent bond-length invariance tolerance (Angstrom): rigid-rotor Vina preserves all bond lengths up to f32 rounding. */
export const BOND_LENGTH_TOLERANCE = 0.25;
/** Rigid torsion-segment pairwise distance invariance tolerance (Angstrom): blocks frozen-bond rotation, ring folding & fragment collapse. */
export const RIGID_SEGMENT_TOLERANCE = 0.15;
/** Per-heavy-atom tolerance beyond the snapped Vina grid boundary (Angstrom): covers f32 rounding & 0.375/0.65 A grid snapping while blocking out-of-box pocket hijacking. */
export const BOX_ATOM_TOLERANCE = 0.25;
/** 1–3 bond-angle distance invariance tolerance (Angstrom): rigid-rotor Vina preserves all 1–3 distances up to f32 rounding. */
export const ANGLE_DIST_TOLERANCE = 0.375;
/** Minimum heavy-atom RMSD (Angstrom) required between distinct submitted binding modes (Vina clusters at 1.0 A). */
export const MIN_MODE_RMSD = 0.5;

const heavyIndices = (xs: Uint8Array): number[] => {
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) if (xs[i] !== UNSCORED) out.push(i);
  return out;
};

const heavyRmsdUpper = (a: ArrayLike<number>, b: ArrayLike<number>, heavy: readonly number[]): number => {
  if (!heavy.length) return 0;
  let s = 0;
  for (const h of heavy) {
    const k = 3 * h;
    const dx = a[k] - b[k], dy = a[k + 1] - b[k + 1], dz = a[k + 2] - b[k + 2];
    s += dx * dx + dy * dy + dz * dz;
  }
  return Math.sqrt(s / heavy.length);
};

const heavyRmsdLower = (a: ArrayLike<number>, b: ArrayLike<number>, heavy: readonly number[], xs: Uint8Array): number => {
  if (!heavy.length) return 0;
  const dir = (x: ArrayLike<number>, y: ArrayLike<number>) => {
    let s = 0;
    for (const i of heavy) {
      let m = Infinity;
      for (const j of heavy) {
        if (xs[i] === xs[j]) {
          const dx = x[3 * i] - y[3 * j], dy = x[3 * i + 1] - y[3 * j + 1], dz = x[3 * i + 2] - y[3 * j + 2];
          m = Math.min(m, dx * dx + dy * dy + dz * dz);
        }
      }
      s += m;
    }
    return Math.sqrt(s / heavy.length);
  };
  return Math.max(dir(a, b), dir(b, a));
};

export interface VerifiedPayload {
  engine: Backend;
  secs: number;
  lag?: number;
  ligand: Ligand;
  poses: Pose[];
}

interface CachedLigand {
  ligand: Ligand;
  xs: Uint8Array;
  intra: IntraPairs;
  refIntra: number;
  torsDiv: number;
  bonds: Array<{ a: number; b: number; r0: number }>;
  angles: Array<{ a: number; b: number; r0: number }>;
  rigidPairs: Array<{ a: number; b: number; r0: number }>;
  chirals: Array<{ i0: number; i1: number; i2: number; i3: number; sign: number }>;
}

const MIN_CHIRAL_VOL = 0.25;
const chiralVol = (c: ArrayLike<number>, i0: number, i1: number, i2: number, i3: number): number => {
  const ax = c[3 * i0], ay = c[3 * i0 + 1], az = c[3 * i0 + 2];
  const ux = c[3 * i1] - ax, uy = c[3 * i1 + 1] - ay, uz = c[3 * i1 + 2] - az;
  const vx = c[3 * i2] - ax, vy = c[3 * i2 + 1] - ay, vz = c[3 * i2 + 2] - az;
  const wx = c[3 * i3] - ax, wy = c[3 * i3 + 1] - ay, wz = c[3 * i3 + 2] - az;
  return (uy * vz - uz * vy) * wx + (uz * vx - ux * vz) * wy + (ux * vy - uy * vx) * wz;
};

const VALID_TYPE_RE = /^[A-Za-z_]{1,8}$/;
const sanitizeName = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 256);

export interface ResultVerifier {
  /** Returns true iff `unpacked` is structurally sound and (when campaign inputs are real structures) physically matches Vina energy & geometry for ligand `i`. */
  verify(i: number, unpacked: unknown): unpacked is VerifiedPayload;
  /** Returns the locally recomputed canonical Mode-1 Vina affinity for `unpacked` (for tamper-proof tier ranking). */
  canonicalAffinity(i: number, unpacked: unknown): number | undefined;
  /** Returns the canonical locally-derived Ligand for index `i` (matching winning pucker if `poses` is given) when available, else a sanitized copy of the peer's Ligand. */
  canonicalLigand(i: number, fallback: Ligand, poses?: Pose[]): Ligand;
  /** Overwrites pose affinities with the verifier's own locally rescored Vina affinities so peers cannot bias rankings within tolerance. */
  canonicalPoses(i: number, poses: Pose[], engine?: Backend): Pose[];
}

export function createResultVerifier(
  receptor: MolInput | null,
  ligands: readonly MolInput[],
  box: Box,
  numModes: number,
): ResultVerifier {
  const modeCap = Math.max(1, Math.min(Number.isFinite(numModes) ? Math.floor(numModes) : 9, MAX_MODES_CAP));
  let recParsed: ReceptorAtoms | null | undefined; // undefined = not tried yet, null = unparseable (e.g. synthetic unit-test fixture)
  const ligCache = new Map<number, CachedLigand[] | null>();

  const gridSp = gridSpacingForBox(box);
  const gridHalfSpan: [number, number, number] = [
    (gridSp * Math.ceil(box.size[0] / gridSp - 1e-9)) / 2 + BOX_ATOM_TOLERANCE,
    (gridSp * Math.ceil(box.size[1] / gridSp - 1e-9)) / 2 + BOX_ATOM_TOLERANCE,
    (gridSp * Math.ceil(box.size[2] / gridSp - 1e-9)) / 2 + BOX_ATOM_TOLERANCE,
  ];

  const getReceptor = (): ReceptorAtoms | null => {
    if (recParsed !== undefined) return recParsed;
    if (!receptor) { recParsed = null; return null; }
    try {
      const r = parseReceptor(receptor.text, receptor.format);
      // Match receptor atom coverage to allowed per-atom grid span (+ 8 A Vina cutoff inside receptorAtomsNear)
      const expanded: Box = { center: box.center, size: [2 * gridHalfSpan[0], 2 * gridHalfSpan[1], 2 * gridHalfSpan[2]] };
      recParsed = receptorAtomsNear(r, expanded);
    } catch {
      recParsed = null;
    }
    return recParsed;
  };

  const parseOneLigand = (name: string, format: string, text: string): CachedLigand => {
    const parsed = format === 'pdbqt'
      ? parseLigandPdbqt(text, sanitizeName(name))
      : prepareMolecule(text, format as MolFormat);
    const { ligand, numTors, neighbors } = parsed;
    const n = ligand.atoms.length;
    const xs = Uint8Array.from(ligand.atoms, (a) => {
      const idx = XS_NAMES.indexOf(a.type as (typeof XS_NAMES)[number]);
      return idx < 0 ? UNSCORED : idx;
    });
    const bonds: Array<{ a: number; b: number; r0: number }> = [];
    const angles: Array<{ a: number; b: number; r0: number }> = [];
    const rigidPairs: Array<{ a: number; b: number; r0: number }> = [];
    const chirals: Array<{ i0: number; i1: number; i2: number; i3: number; sign: number }> = [];
    const refCoords = new Float64Array(3 * n);
    for (let a = 0; a < n; a++) {
      refCoords[3 * a] = ligand.atoms[a].x;
      refCoords[3 * a + 1] = ligand.atoms[a].y;
      refCoords[3 * a + 2] = ligand.atoms[a].z;
    }
    // Order-independent torsion-tree rigidity: every pair not separated by any torsion (with both axis atoms a,b immobile
    // relative to the parent segment) has strictly invariant Euclidean distance under rigid-rotor Vina kinematics.
    const moveSets = ligand.rotatableBonds.map((rb) => {
      const s = new Uint8Array(n);
      for (const idx of rb.moves) s[idx] = 1;
      return { a: rb.a, b: rb.b, s };
    });
    const movesRelative = (a: number, b: number): boolean =>
      moveSets.some(({ a: ra, b: rb, s }) => a !== ra && a !== rb && b !== ra && b !== rb && s[a] !== s[b]);
    for (let a = 0; a < n; a++) {
      const A = ligand.atoms[a];
      for (let b = a + 1; b < n; b++) {
        if (!movesRelative(a, b)) {
          const B = ligand.atoms[b];
          rigidPairs.push({ a, b, r0: Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z) });
        }
      }
    }
    const angleSeen = new Set<number>();
    for (let a = 0; a < n; a++) {
      const nbrs = neighbors[a];
      if (nbrs.length === 4) {
        const v0 = chiralVol(refCoords, nbrs[0], nbrs[1], nbrs[2], nbrs[3]);
        if (Math.abs(v0) >= MIN_CHIRAL_VOL) chirals.push({ i0: nbrs[0], i1: nbrs[1], i2: nbrs[2], i3: nbrs[3], sign: Math.sign(v0) });
      } else if (nbrs.length === 3) {
        const v0 = chiralVol(refCoords, a, nbrs[0], nbrs[1], nbrs[2]);
        if (Math.abs(v0) >= MIN_CHIRAL_VOL) chirals.push({ i0: a, i1: nbrs[0], i2: nbrs[1], i3: nbrs[2], sign: Math.sign(v0) });
      }
      for (const b of nbrs) {
        if (a < b) {
          const A = ligand.atoms[a], B = ligand.atoms[b];
          bonds.push({ a, b, r0: Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z) });
        }
      }
      // 1-3 pairs around central atom `a` enforce bond-angle and rigid-ring geometry
      for (let j = 0; j < nbrs.length; j++) {
        for (let k = j + 1; k < nbrs.length; k++) {
          const u = Math.min(nbrs[j], nbrs[k]), v = Math.max(nbrs[j], nbrs[k]);
          const key = u * n + v;
          if (!angleSeen.has(key)) {
            angleSeen.add(key);
            const U = ligand.atoms[u], V = ligand.atoms[v];
            angles.push({ a: u, b: v, r0: Math.hypot(U.x - V.x, U.y - V.y, U.z - V.z) });
          }
        }
      }
    }
    const intra = buildIntraPairs(ligand, neighbors);
    const rawRefIntra = intraEnergy(intra, refCoords, 1000, true);
    const refIntra = Number.isFinite(rawRefIntra) ? rawRefIntra : 0;
    return { ligand: { ...ligand, name: sanitizeName(name || ligand.name) }, xs, intra, refIntra, torsDiv: 1 + 0.05846 * numTors, bonds, angles, rigidPairs, chirals };
  };

  const getLigandCandidates = (i: number): CachedLigand[] | null => {
    if (ligCache.has(i)) return ligCache.get(i)!;
    const m = ligands[i];
    if (!m) { ligCache.set(i, null); return null; }
    try {
      const texts = m.puckers && m.puckers.length > 1 ? m.puckers : [m.text];
      const list = texts.map((t) => parseOneLigand(m.name, m.format, t));
      ligCache.set(i, list);
      return list;
    } catch {
      ligCache.set(i, null);
      return null;
    }
  };

  const matchesGeometry = (expLig: CachedLigand, poses: Pose[]): boolean => {
    const n = expLig.ligand.atoms.length;
    const heavy = heavyIndices(expLig.xs);
    for (const p of poses) {
      if (p.coords.length !== 3 * n) return false;
      for (const a of (heavy.length ? heavy : Array.from({ length: n }, (_, k) => k))) {
        if (
          Math.abs(p.coords[3 * a] - box.center[0]) > gridHalfSpan[0] ||
          Math.abs(p.coords[3 * a + 1] - box.center[1]) > gridHalfSpan[1] ||
          Math.abs(p.coords[3 * a + 2] - box.center[2]) > gridHalfSpan[2]
        ) return false;
      }
      for (const { a, b, r0 } of expLig.bonds) {
        if (Math.abs(Math.hypot(p.coords[3 * a] - p.coords[3 * b], p.coords[3 * a + 1] - p.coords[3 * b + 1], p.coords[3 * a + 2] - p.coords[3 * b + 2]) - r0) > BOND_LENGTH_TOLERANCE) return false;
      }
      for (const { a, b, r0 } of expLig.angles) {
        if (Math.abs(Math.hypot(p.coords[3 * a] - p.coords[3 * b], p.coords[3 * a + 1] - p.coords[3 * b + 1], p.coords[3 * a + 2] - p.coords[3 * b + 2]) - r0) > ANGLE_DIST_TOLERANCE) return false;
      }
      for (const { a, b, r0 } of expLig.rigidPairs) {
        if (Math.abs(Math.hypot(p.coords[3 * a] - p.coords[3 * b], p.coords[3 * a + 1] - p.coords[3 * b + 1], p.coords[3 * a + 2] - p.coords[3 * b + 2]) - r0) > RIGID_SEGMENT_TOLERANCE) return false;
      }
      for (const ch of expLig.chirals) {
        if (chiralVol(p.coords, ch.i0, ch.i1, ch.i2, ch.i3) * ch.sign <= 0) return false;
      }
    }
    return true;
  };

  const matchCandidate = (i: number, poses: Pose[]): CachedLigand | null => {
    const cands = getLigandCandidates(i);
    if (!cands || !cands.length) return null;
    if (cands.length === 1) return cands[0];
    return cands.find((c) => matchesGeometry(c, poses)) ?? cands[0];
  };

  return {
    verify(i: number, unpacked: unknown): unpacked is VerifiedPayload {
      if (!Number.isInteger(i) || i < 0 || i >= ligands.length) return false;
      if (!unpacked || typeof unpacked !== 'object') return false;
      const u = unpacked as Partial<VerifiedPayload>;
      if (typeof u.engine !== 'string' || !ALLOWED_ENGINES.has(u.engine as Backend)) return false;
      if (typeof u.secs !== 'number' || !Number.isFinite(u.secs) || u.secs < 0 || u.secs > MAX_SECS_CAP) return false;
      if (u.lag !== undefined && (typeof u.lag !== 'number' || !Number.isFinite(u.lag) || u.lag < 0 || u.lag > MAX_SECS_CAP)) return false;
      if (!u.ligand || typeof u.ligand !== 'object' || typeof u.ligand.name !== 'string' || u.ligand.name.length > 512) return false;
      if (!Array.isArray(u.poses) || u.poses.length < 1 || u.poses.length > modeCap) return false;
      if (!Array.isArray(u.ligand.atoms) || u.ligand.atoms.length < 1 || u.ligand.atoms.length > 2000) return false;
      if (!okPoses(u.ligand, u.poses)) return false;
      for (const a of u.ligand.atoms) {
        if (!VALID_TYPE_RE.test(a.type)) return false;
      }
      for (let k = 0; k < u.poses.length; k++) {
        const p = u.poses[k];
        if (Math.abs(p.affinity) > 10_000) return false;
        if (typeof p.rmsdLower !== 'number' || !Number.isFinite(p.rmsdLower) || p.rmsdLower < -1e-4) return false;
        if (typeof p.rmsdUpper !== 'number' || !Number.isFinite(p.rmsdUpper) || p.rmsdUpper + 1e-4 < p.rmsdLower) return false;
        for (let c = 0; c < p.coords.length; c++) {
          if (Math.abs(p.coords[c]) > MAX_COORD_ABS) return false;
        }
      }

      // Fail closed: physical & topological verification requires parseable receptor and ligand structures
      const cands = getLigandCandidates(i);
      const recAtoms = getReceptor();
      if (!cands || !cands.length || !recAtoms) return false;

      const poses = u.poses;
      const verifyAgainst = (expLig: CachedLigand): boolean => {
        const n = expLig.ligand.atoms.length;
        if (u.ligand!.atoms.length !== n) return false;
        for (let a = 0; a < n; a++) {
          if (u.ligand!.atoms[a].type !== expLig.ligand.atoms[a].type) return false;
        }
        if (!matchesGeometry(expLig, poses)) return false;

        // Exact physical Vina energy check across both qvina LUT (Wasm/WebGL) and analytical (WebGPU) formulas
        const heavy = heavyIndices(expLig.xs);
        for (let k = 1; k < poses.length; k++) {
          if (poses[k].affinity + 1e-3 < poses[k - 1].affinity) return false;
          for (let j = 0; j < k; j++) {
            if (heavy.length > 0 && heavyRmsdUpper(poses[j].coords, poses[k].coords, heavy) < MIN_MODE_RMSD) return false;
          }
        }
        const checkFormula = (qvinaTable: boolean, intraCap: number): boolean => {
          const totals: number[] = [];
          const intras: number[] = [];
          for (const p of poses) {
            const inter = directInter(recAtoms, expLig.xs, p.coords, qvinaTable);
            const intra = intraEnergy(expLig.intra, p.coords, intraCap, qvinaTable);
            if (!Number.isFinite(inter) || !Number.isFinite(intra)) return false;
            intras.push(intra);
            totals.push(inter + intra);
          }
          const bestIntra = intras[0];
          const tolTotal = SCORE_TOLERANCE_KCAL * expLig.torsDiv;
          // Block self-intersecting torsion folds (where high intra[0] cancels algebraically in totals[0] - bestIntra to forge a better 2 kcal/mol tier)
          if (bestIntra > Math.max(2.0, expLig.refIntra + 2.0)) return false;
          if (poses[0].affinity < 0 && totals[0] > Math.max(0, expLig.refIntra) + tolTotal) return false;
          for (let k = 0; k < poses.length; k++) {
            // Pose 0 must be the lowest-total-energy pose so a clashing pose 0 cannot fabricate negative scores for poses 1..N
            if (k > 0 && totals[k] + tolTotal < totals[0]) return false;
            const expectedAff = (totals[k] - bestIntra) / expLig.torsDiv;
            if (!Number.isFinite(expectedAff) || Math.abs(poses[k].affinity - expectedAff) > SCORE_TOLERANCE_KCAL) return false;
          }
          return true;
        };

        return checkFormula(true, 1000) || checkFormula(false, 1000);
      };

      return cands.some(verifyAgainst);
    },

    canonicalAffinity(i: number, unpacked: unknown): number | undefined {
      const recAtoms = getReceptor();
      if (!recAtoms || !unpacked || typeof unpacked !== 'object') return undefined;
      const poses = (unpacked as Partial<VerifiedPayload>).poses;
      if (!Array.isArray(poses) || !poses.length) return undefined;
      const expLig = matchCandidate(i, poses);
      if (!expLig) return undefined;
      let bestTotal = Infinity, bestIntra = 0;
      for (const p of poses) {
        if (!p?.coords) return undefined;
        const inter = directInter(recAtoms, expLig.xs, p.coords, true);
        const intra = intraEnergy(expLig.intra, p.coords, 1000, true);
        if (!Number.isFinite(inter) || !Number.isFinite(intra)) return undefined;
        const tot = inter + intra;
        if (tot < bestTotal) { bestTotal = tot; bestIntra = intra; }
      }
      return Number.isFinite(bestTotal) ? (bestTotal - bestIntra) / expLig.torsDiv : undefined;
    },

    canonicalPoses(i: number, poses: Pose[], _engine?: Backend): Pose[] {
      const expLig = matchCandidate(i, poses);
      const recAtoms = getReceptor();
      if (!expLig || !recAtoms || !poses.length) return poses;
      // All backends (Wasm, WebGPU, WebGL2) use the canonical qvina r^2 table for final pose rescoring
      const scored: Array<{ pose: Pose; total: number; intra: number }> = [];
      for (const p of poses) {
        const inter = directInter(recAtoms, expLig.xs, p.coords, true);
        const intra = intraEnergy(expLig.intra, p.coords, 1000, true);
        if (!Number.isFinite(inter) || !Number.isFinite(intra)) return poses;
        scored.push({ pose: p, total: inter + intra, intra });
      }
      scored.sort((a, b) => a.total - b.total);
      const bestIntra = scored[0].intra;
      const heavy = heavyIndices(expLig.xs);
      const bestCoords = scored[0].pose.coords;
      return scored.map((s, k) => ({
        ...s.pose,
        affinity: Math.round(((s.total - bestIntra) / expLig.torsDiv) * 1000) / 1000,
        rmsdLower: k === 0 ? 0 : Math.round(heavyRmsdLower(bestCoords, s.pose.coords, heavy, expLig.xs) * 1000) / 1000,
        rmsdUpper: k === 0 ? 0 : Math.round(heavyRmsdUpper(bestCoords, s.pose.coords, heavy) * 1000) / 1000,
      }));
    },

    canonicalLigand(i: number, fallback: Ligand, poses?: Pose[]): Ligand {
      const matched = poses?.length ? matchCandidate(i, poses) : getLigandCandidates(i)?.[0];
      if (matched) return matched.ligand;
      return {
        ...fallback,
        name: sanitizeName(fallback.name),
        atoms: fallback.atoms.map((a) => ({ ...a, type: a.type.slice(0, 8) })),
      };
    },
  };
}
