// Zero-trust verification of docking results received from peers in a shared campaign.
// Every participant already holds the SHA-256-verified receptor, ligand inputs, and search box.
// Finding a low-energy pose is expensive (Monte Carlo + BFGS), whereas checking covalent geometry
// and computing exact Vina direct-sum + intramolecular energy takes < 0.3 ms per ligand.
import type { Backend, Ligand, Pose, ReceptorAtoms } from '../core/types';
import { directInter, UNSCORED } from '../engines/webgpu/directScore';
import { parseReceptor, receptorAtomsNear } from '../prep/api';
import { XS_NAMES } from '../prep/atomTypes';
import { buildIntraPairs, intraEnergy, type IntraPairs } from '../prep/intra';
import { prepareMolecule, type MolFormat } from '../prep/molecule';
import { parseLigandPdbqt } from '../prep/pdbqt';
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
/** Extra margin beyond half-box extent (Angstrom) allowed for pose centroid when flexible tails overhang the box. */
export const BOX_CENTROID_MARGIN = 12;
/** 1–3 bond-angle distance invariance tolerance (Angstrom): rigid-rotor Vina preserves all 1–3 distances up to f32 rounding. */
export const ANGLE_DIST_TOLERANCE = 0.375;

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
  torsDiv: number;
  bonds: Array<{ a: number; b: number; r0: number }>;
  angles: Array<{ a: number; b: number; r0: number }>;
}

const VALID_TYPE_RE = /^[A-Za-z_]{1,8}$/;
const sanitizeName = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 256);

export interface ResultVerifier {
  /** Returns true iff `unpacked` is structurally sound and (when campaign inputs are real structures) physically matches Vina energy & geometry for ligand `i`. */
  verify(i: number, unpacked: unknown): unpacked is VerifiedPayload;
  /** Returns the canonical locally-derived Ligand for index `i` when available, else a sanitized copy of the peer's Ligand. */
  canonicalLigand(i: number, fallback: Ligand): Ligand;
}

export function createResultVerifier(
  receptor: MolInput | null,
  ligands: readonly MolInput[],
  box: Box,
  numModes: number,
): ResultVerifier {
  const modeCap = Math.max(1, Math.min(Number.isFinite(numModes) ? Math.floor(numModes) : 9, MAX_MODES_CAP));
  let recParsed: ReceptorAtoms | null | undefined; // undefined = not tried yet, null = unparseable (e.g. synthetic unit-test fixture)
  const ligCache = new Map<number, CachedLigand | null>();

  const getReceptor = (): ReceptorAtoms | null => {
    if (recParsed !== undefined) return recParsed;
    if (!receptor) { recParsed = null; return null; }
    try {
      const r = parseReceptor(receptor.text, receptor.format);
      // Match receptor atom coverage to allowed pose centroid margin (+ 8 A Vina cutoff)
      const expanded: Box = { center: box.center, size: [box.size[0] + 2 * BOX_CENTROID_MARGIN, box.size[1] + 2 * BOX_CENTROID_MARGIN, box.size[2] + 2 * BOX_CENTROID_MARGIN] };
      recParsed = receptorAtomsNear(r, expanded);
    } catch {
      recParsed = null;
    }
    return recParsed;
  };

  const getLigand = (i: number): CachedLigand | null => {
    if (ligCache.has(i)) return ligCache.get(i)!;
    const m = ligands[i];
    if (!m) { ligCache.set(i, null); return null; }
    try {
      const parsed = m.format === 'pdbqt'
        ? parseLigandPdbqt(m.text, sanitizeName(m.name))
        : prepareMolecule(m.text, m.format as MolFormat);
      const { ligand, numTors, neighbors } = parsed;
      const n = ligand.atoms.length;
      const xs = Uint8Array.from(ligand.atoms, (a) => {
        const idx = XS_NAMES.indexOf(a.type as (typeof XS_NAMES)[number]);
        return idx < 0 ? UNSCORED : idx;
      });
      const bonds: Array<{ a: number; b: number; r0: number }> = [];
      const angles: Array<{ a: number; b: number; r0: number }> = [];
      const angleSeen = new Set<number>();
      for (let a = 0; a < n; a++) {
        const nbrs = neighbors[a];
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
      const cached: CachedLigand = { ligand: { ...ligand, name: sanitizeName(m.name || ligand.name) }, xs, intra, torsDiv: 1 + 0.05846 * numTors, bonds, angles };
      ligCache.set(i, cached);
      return cached;
    } catch {
      ligCache.set(i, null);
      return null;
    }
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
      const expLig = getLigand(i);
      const recAtoms = getReceptor();
      if (!expLig || !recAtoms) return false;

      const n = expLig.ligand.atoms.length;
      if (u.ligand.atoms.length !== n) return false;
      for (let a = 0; a < n; a++) {
        if (u.ligand.atoms[a].type !== expLig.ligand.atoms[a].type) return false;
      }

      // Verify covalent bond lengths & box proximity on every submitted pose
      for (const p of u.poses) {
        let cx = 0, cy = 0, cz = 0;
        for (let a = 0; a < n; a++) {
          cx += p.coords[3 * a];
          cy += p.coords[3 * a + 1];
          cz += p.coords[3 * a + 2];
        }
        cx /= n; cy /= n; cz /= n;
        if (
          Math.abs(cx - box.center[0]) > box.size[0] / 2 + BOX_CENTROID_MARGIN ||
          Math.abs(cy - box.center[1]) > box.size[1] / 2 + BOX_CENTROID_MARGIN ||
          Math.abs(cz - box.center[2]) > box.size[2] / 2 + BOX_CENTROID_MARGIN
        ) return false;

        for (const { a, b, r0 } of expLig.bonds) {
          const dx = p.coords[3 * a] - p.coords[3 * b];
          const dy = p.coords[3 * a + 1] - p.coords[3 * b + 1];
          const dz = p.coords[3 * a + 2] - p.coords[3 * b + 2];
          if (Math.abs(Math.hypot(dx, dy, dz) - r0) > BOND_LENGTH_TOLERANCE) return false;
        }
        for (const { a, b, r0 } of expLig.angles) {
          const dx = p.coords[3 * a] - p.coords[3 * b];
          const dy = p.coords[3 * a + 1] - p.coords[3 * b + 1];
          const dz = p.coords[3 * a + 2] - p.coords[3 * b + 2];
          if (Math.abs(Math.hypot(dx, dy, dz) - r0) > ANGLE_DIST_TOLERANCE) return false;
        }
      }

      // Exact physical Vina energy check across both qvina LUT (Wasm/WebGL) and analytical (WebGPU) formulas
      const poses = u.poses;
      for (let k = 1; k < poses.length; k++) {
        if (poses[k].affinity + 1e-3 < poses[k - 1].affinity) return false;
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
        for (let k = 0; k < poses.length; k++) {
          // Pose 0 must be the lowest-total-energy pose so a clashing pose 0 cannot fabricate negative scores for poses 1..N
          if (k > 0 && totals[k] + tolTotal < totals[0]) return false;
          const expectedAff = (totals[k] - bestIntra) / expLig.torsDiv;
          if (!Number.isFinite(expectedAff) || Math.abs(poses[k].affinity - expectedAff) > SCORE_TOLERANCE_KCAL) return false;
        }
        return true;
      };

      return checkFormula(true, 1000) || checkFormula(true, Infinity) || checkFormula(false, Infinity);
    },

    canonicalLigand(i: number, fallback: Ligand): Ligand {
      const expLig = getLigand(i);
      if (expLig) return expLig.ligand;
      return {
        ...fallback,
        name: sanitizeName(fallback.name),
        atoms: fallback.atoms.map((a) => ({ ...a, type: a.type.slice(0, 8) })),
      };
    },
  };
}
