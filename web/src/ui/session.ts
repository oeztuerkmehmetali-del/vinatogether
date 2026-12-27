// Session file: everything needed to read the run as a methods section and to re-run it (inputs, settings, outputs).
import type { Ligand, Pose } from '../core/types';
import type { Box } from './client';

export interface SessionRow {
  name: string;
  smiles: string;
  /** Ligand exactly as given: the SMILES string or the uploaded file text. */
  input: string;
  inputFormat: string;
  /** What was docked: prepared molfile (or the uploaded file when Prepare was skipped); null when preparation failed. */
  dockedText: string | null;
  status: string;
  secs: number | null;
  /** ISO times this computer started and finished docking the ligand; null when not docked here. */
  started: string | null;
  finished: string | null;
  ligand: Ligand | null;
  poses: Pose[];
}

export interface RunSettings {
  engine: string;
  /** Percent of the ligands that start on the GPU lane; the rest on the CPU lane, both at the same time. 0 or 100 = one engine. */
  gpuShare?: number;
  version: string;
  quickShare: number;
  wideMode?: boolean;
  spacing?: number;
  exhaustiveness: number;
  seed: number;
  numModes: number;
  ph?: number;
  box: Box;
  prepared: boolean;
  environment: string;
  startedAt: string;
  /** Set when an interrupted run was continued, possibly on another machine or engine. */
  resumed?: boolean;
}

const r3 = (a: ArrayLike<number>) => Array.from(a, (x) => Math.round(x * 1000) / 1000);

export function buildSession(
  receptor: { name: string; format: string; original: string; used: string },
  rows: SessionRow[],
  s: RunSettings,
) {
  return {
    format: 'webdock-session/1',
    created: new Date().toISOString(),
    methods: {
      summary:
        'Docking with an in-browser re-implementation of QuickVina 2 (Vina scoring, qvina-style Monte-Carlo/BFGS search). ' +
        'Search on 0.375 A grids per atom type; final poses re-scored with the exact direct sum over receptor atoms. ' +
        'Printed affinity = (E_inter + E_intra - E_intra of the best pose) / (1 + 0.05846 * rotatable bonds); for the best pose this is the inter-molecular energy alone.',
      engine: s.engine,
      ...(s.gpuShare != null && s.gpuShare > 0 && s.gpuShare < 100 ? { gpuShare: s.gpuShare, laneNote: `GPU and CPU searched at the same time: ${s.gpuShare} percent of the ligands started on the GPU (${s.engine}), the rest on the CPU; each row's status names its engine` } : {}),
      precision: s.engine === 'webgpu' || s.engine === 'webgl' ? 'scoring in f32 on the GPU' : 'scoring with f32 grids and coordinates in WebAssembly, f64 bookkeeping',
      parity: s.wideMode
        ? 'Blind (QVina-W) runs single-threaded per ligand across parallel WebAssembly workers so QuickVina-W spatial octree history remains sequential and deterministic'
        : 'engines agree within a tolerance (fixed-pose score 0.05 kcal/mol, best affinity 0.5 kcal/mol), not bit-identically; WebAssembly single- and multi-threaded runs are byte-identical',
      searchVersion: s.version,
      quickShare: s.quickShare,
      ...(s.wideMode ? { wideMode: true, wideNote: 'Blind (QVina-W): shared 3D spatial octree history across chains in WebAssembly CPU (GPU lane disabled in blind mode); designed for wide/whole-protein search spaces' } : {}),
      ...(s.spacing && s.spacing !== 0.375 ? { gridSpacing: s.spacing } : {}),
      quickNote: s.wideMode
        ? (s.quickShare === 0
          ? 'VinaTogether blind standard (QuickVina-W): full search with shared spatial octree'
          : 'VinaTogether blind quick (QuickVina-W + early stop): chains stop after this share without a new best pose; RESULT-CHANGING (Standard recommended for blind pose accuracy)')
        : s.quickShare === 0 ? 'VinaTogether standard: qvina search as is'
        : s.engine === 'webgpu' || s.engine === 'webgl' ? 'VinaTogether quick: total search steps scaled to this share of the full budget (no per-chain early stop on the GPU); RESULT-CHANGING versus VinaTogether standard'
          : 'VinaTogether quick: each chain stops once this share of its own step budget passes without a new best pose; RESULT-CHANGING versus VinaTogether standard (qvina as-is)',
      exhaustiveness: s.exhaustiveness,
      seed: s.seed,
      numModes: s.numModes,
      searchBox: { center: s.box.center, size: s.box.size, unit: 'Angstrom' },
      receptorPreparation: s.prepared
        ? `PROPKA 3-inspired empirical residue pKa estimation at pH ${(s.ph ?? 7.4).toFixed(1)} followed by reduce -BUILD (Apache-2.0, Wasm) with 36 added ion, cofactor, and PTM dictionaries (60 entries total) for Asn/Gln/His flips and H-bond network optimisation`
        : 'receptor used as uploaded (no preparation run)',
      ligandPreparation: s.prepared
        ? 'Open Babel (GPL-2.0, Wasm): largest fragment, hydrogens stripped then rule-based protonation at the selected pH; lazy-loaded RDKit (BSD-3-Clause, Wasm) ETKDGv3 + MMFF94s multi-pucker 3D embedding (up to 4 ring/tertiary-amide conformers) on SMILES/2D inputs'
        : 'ligands used as uploaded (no preparation run)',
      boxNote: 'box as set in the panel (auto from ligand span + 10 A, min 25, max 60; or a clicked pocket + 10 A per side; or typed values)',
      environment: s.environment,
      startedAt: s.startedAt,
      ...(s.resumed ? { resumed: 'the run was interrupted and continued (possibly on another machine); each ligand is docked from the start with the same seed, and its status names the engine that docked it' } : {}),
    },
    inputs: {
      receptor: { name: receptor.name, format: receptor.format, original: receptor.original, used: receptor.used },
      ligands: rows.map((r) => ({ name: r.name, smiles: r.smiles || null, format: r.inputFormat, original: r.input })),
    },
    outputs: rows.map((r) => ({
      name: r.name,
      status: r.status,
      seconds: r.secs,
      started: r.started,
      finished: r.finished,
      dockedLigand: r.dockedText,
      atoms: r.ligand?.atoms.map((a) => ({ type: a.ad ?? a.type })) ?? null,
      poses: r.poses.map((p, i) => ({
        mode: i + 1,
        affinityKcalMol: p.affinity,
        rmsdLowerBound: p.rmsdLower,
        rmsdUpperBound: p.rmsdUpper,
        coordsXYZ: r3(p.coords),
      })),
    })),
  };
}
