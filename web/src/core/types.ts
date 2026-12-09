// Shared data contract for all docking engines. Authoritative spec: CONTRACT.md.
// Written and owned by Main; engine slices read this file but do not edit it.

export type Backend = 'webgpu' | 'webgl' | 'wasm-mt' | 'wasm-st';

/** One receptor affinity map set, computed once per protein on the CPU. */
export interface GridSet {
  /** Lower corner of the box, Angstrom. */
  origin: [number, number, number];
  /** Uniform grid spacing, Angstrom. */
  spacing: number;
  /** Number of points per axis. */
  dims: [number, number, number];
  /** Vina atom type names; index matches `maps`. */
  types: string[];
  /** One map per type, `dims[0]*dims[1]*dims[2]` values, x fastest. */
  maps: Float32Array[];
}

export interface LigandAtom {
  x: number;
  y: number;
  z: number;
  /** Vina atom type name, must appear in `GridSet.types`. */
  type: string;
  /** AutoDock atom type (C, A, OA, HD, ...); the Wasm engine needs it, XS `type` loses H-bond-donor H identity. */
  ad: string;
  charge: number;
}

export interface RotatableBond {
  /** Axis atom indices in `LigandAtom`s (the bond a-b). */
  a: number;
  b: number;
  /** Atom indices that move when this bond rotates (the child side). */
  moves: Uint32Array;
}

export interface Ligand {
  name: string;
  atoms: LigandAtom[];
  rotatableBonds: RotatableBond[];
}

/** Receptor atoms for exact (grid-free) rescoring of final poses and scorePose. */
export interface ReceptorAtoms {
  /** 3 * n Angstrom. */
  xyz: Float32Array;
  /** Per atom index into `typeNames` (not into GridSet.types); 255 = not scored. */
  types: Uint8Array;
  /** XS type names that `types` indexes (Prep: the 17 XS_NAMES). Omitted = XS_NAMES order. */
  typeNames?: string[];
}

export interface DockRequest {
  grids: GridSet;
  ligand: Ligand;
  box: { center: [number, number, number]; size: [number, number, number] };
  /** Number of independent Monte-Carlo chains. Default 8. */
  exhaustiveness: number;
  /** Engines are deterministic given this seed and their own backend. */
  seed: number;
  /** Number of poses to report. Default 9. */
  numModes: number;
  /** Quick version: stop a chain after this fraction (0..1) of its own step budget passes without a new best pose. 0/undefined = normal version, identical to qvina. RESULT-CHANGING. */
  quickShare?: number;
  /** Blind / wide search space mode: enables QuickVina-W's shared spatial octree across chains (runs 1 thread per ligand across parallel Wasm workers for deterministic sequential octree history). */
  wideMode?: boolean;
  /** Overrides the receptor given to init(); enables exact rescoring for this request. */
  receptor?: ReceptorAtoms;
}

export interface Pose {
  /** 3 * natoms, Angstrom. */
  coords: Float32Array;
  /** kcal/mol. */
  affinity: number;
  rmsdLower: number;
  rmsdUpper: number;
}

export interface DockResult {
  backend: Backend;
  /** Sorted best-first. */
  poses: Pose[];
  elapsedMs: number;
}

export interface DockingEngine {
  readonly backend: Backend;
  /** `receptor` enables exact direct-sum rescoring; without it scores are the interpolated grid values. */
  init(receptor?: ReceptorAtoms): Promise<void>;
  dock(req: DockRequest, onProgress?: (frac: number) => void): Promise<DockResult>;
  dispose(): void;
  scorePose(grids: GridSet, ligand: Ligand, coords: Float32Array): Promise<number>;
}

/** Worker message envelope (CONTRACT.md section 2). */
export interface WorkerRequest<K extends string = string, P = unknown> {
  id: number;
  kind: K;
  payload: P;
}

export interface WorkerReply<P = unknown> {
  id: number;
  ok: boolean;
  payload?: P;
  error?: string;
}
