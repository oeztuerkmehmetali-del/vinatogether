# webdock — shared contract (authoritative, do not change without Main)

Browser molecular docking: WebGPU/WebGL2 engines with a WebAssembly CPU fallback, no backend compute.
Web app root `web/` inside the `vinatogether` repository. Vite + TypeScript. All compute in Web Workers.

## 0. Correctness policy (read first)

The brief asks the GPU and Wasm engines to output **identical** poses and scores. That is not
achievable and nothing in this repo may claim it:

- WebGPU compute is f32 (f64 does not exist in WGSL/WebGPU core).
- AutoDock Vina / scip-qvina is f64 (`src/lib/common.h:45 typedef double fl`).
- Measured on scip-qvina perf-0.7 (2026-11-24): switching the grid kernel, and separately the whole program, to single
  precision changed docking output on 5/5 ligands. Best energies stayed within 0.1 kcal/mol and top
  poses within 0.42 A in normal mode, but output was never byte-identical.

**Therefore the parity target is a tolerance, not equality:**

| Quantity | Target | How checked |
|---|---|---|
| Score of a *given fixed pose* (scoring only, no search) | abs diff <= 0.05 kcal/mol vs the Wasm engine | `src/engines/webgpu/engine.test.ts`, `src/prep/refscore.test.ts` |
| Best affinity of a full docking run, same seed | abs diff <= 0.5 kcal/mol | `src/engines/wasm/wasm.test.ts`, `src/share/verify.ts` |
| Top pose geometry | heavy-atom RMSD <= 2.0 A | `src/engines/wasm/wasm.test.ts` |
| Single-threaded vs multi-threaded Wasm, same seed (Standard / Quick) | byte-identical | `src/engines/wasm/wasm.test.ts` |
| Blind / Wide mode (`wideMode: true`, QuickVina-W octree, Wasm CPU only) | opt-in non-deterministic on `wasm-mt` (thread insertion order varies) | unit + native Wasm tests |

Search trajectories diverge between engines (different RNG stream and f32 rounding), so pose-by-pose
equality is out of scope. Any README/UI text saying "identical results" is a defect.

## 1. Data contract (both engines consume exactly this)

TypeScript types live in `src/core/types.ts` and are the single source of truth. Workers exchange
these as **Transferable ArrayBuffers**; never structured-clone large arrays.

```ts
// Receptor affinity grid, one map per ligand atom type + one desolvation/electrostatic map.
export interface GridSet {
  origin: [number, number, number];   // A, lower corner of the box
  spacing: number;                    // A, uniform (default 0.375)
  dims: [number, number, number];     // number of points per axis
  types: string[];                    // Vina atom type names, index matches `maps`
  maps: Float32Array[];               // length types.length, each dims[0]*dims[1]*dims[2], x fastest
}

export interface LigandAtom { x: number; y: number; z: number; type: string; charge: number; }

export interface Ligand {
  name: string;
  atoms: LigandAtom[];
  // torsion tree, flattened: parent[i] = index of the atom this branch rotates about, -1 = root
  rotatableBonds: Array<{ a: number; b: number; moves: Uint32Array }>;
}

export interface DockRequest {
  grids: GridSet;
  ligand: Ligand;
  box: { center: [number, number, number]; size: [number, number, number] };
  exhaustiveness: number;   // default 8 = number of independent MC chains
  seed: number;             // engines must be deterministic given this seed
  numModes: number;         // default 9
}

export interface Pose { coords: Float32Array; /* 3*natoms */ affinity: number; /* kcal/mol */ rmsdLower: number; rmsdUpper: number; }
export interface DockResult { backend: 'webgpu' | 'webgl' | 'wasm-mt' | 'wasm-st'; poses: Pose[]; elapsedMs: number; }
```

Every engine implements:
```ts
export interface DockingEngine {
  readonly backend: DockResult['backend'];
  init(): Promise<void>;
  dock(req: DockRequest, onProgress?: (frac: number) => void): Promise<DockResult>;
  dispose(): void;
  /** Score fixed coordinates (3*natoms, Angstrom) with the same scoring terms; used for parity tests. kcal/mol. */
  scorePose(grids: GridSet, ligand: Ligand, coords: Float32Array): Promise<number>;
}
```

## 2. Worker protocol

One worker per concern, message shape `{ id: number; kind: string; payload: unknown }`, replies
`{ id; ok: boolean; payload | error }`. Workers: `prep.worker.ts` (Phase 2) and `dock.worker.ts`
(hosts whichever engine was selected). The main thread never computes.
Message kinds (fixed): prep worker `parseLigand`, `parseReceptor`, `buildGrids`, and the shell convenience
kind `prepare` ({receptor, ligand, box} -> {grids, ligand}); dock worker `init` ({backend}), `dock` (DockRequest),
`scorePose`. Progress = reply with payload `{progress: number}`.

Grid ingestion: both engines consume the SAME f32 `GridSet` built by the prep worker (not Vina's own f64 grids),
so the fixed-pose parity test isolates engine arithmetic. Parity against native qvina2.1 is checked separately
against its own output within the tolerances above.


## 3. Ownership (do not edit another slice's files)

| Slice | Owns |
|---|---|
| Shell | `index.html`, `vite.config.ts`, `src/main.ts`, `src/ui/**`, `src/core/capabilities.ts`, headers, deploy config |
| Shell (also sole owner of) | `package.json`, `package-lock.json`, `tsconfig*.json`; other slices request dependencies via Main |
| Prep | `src/workers/prep.worker.ts`, `src/prep/**` |
| GPU | `src/engines/webgpu/**` including `.wgsl` |
| Wasm | `src/engines/wasm/**`, `wasm/` build scripts |
| Main (me) | `src/core/types.ts`, `CONTRACT.md`, `src/**/*.test.ts`, integration |

`src/core/types.ts` is written by Main and is read-only to slices. If a slice needs a change,
message Main; do not edit it.

## 4. Scoring function (both engines must implement the same terms)

Vina scoring, surface distance d = r - R1 - R2:
- gauss1   = exp(-(d/0.5)^2),                weight -0.0356
- gauss2   = exp(-((d-3)/2)^2),              weight -0.00516
- repulsion= d<0 ? d^2 : 0,                  weight  0.840
- hydrophobic = linear ramp 1 at d<=0.5 to 0 at d>=1.5, hydrophobic pairs only, weight -0.0351
- hbond    = linear ramp 1 at d<=-0.7 to 0 at d>=0, donor/acceptor pairs only, weight -0.587
- cutoff 8 A; final affinity = e / (1 + 0.05846 * numRotatableBonds)

Reference implementation to read (C++, authoritative): `../engine/src/lib/everything.cpp` (and `wasm/vendor/lib/everything.cpp`),
weights in `current_weights.cpp`, grid interpolation in `grid.cpp` / `grid_avx2.cpp`.

## 5. Rules for every slice

- Evidence: every performance or correctness claim needs an executed run pasted into your report.
  Unmeasured = label ESTIMATED.
- Bounded reads; no raw dumps of the qvina tree.
- Do not install system packages without saying so; node deps go in this repo.
- Keep the tab responsive: no compute on the main thread.
- Report to Main: terse, file paths + line refs + what you ran + what it printed.
