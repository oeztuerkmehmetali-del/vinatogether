# VinaTogether Native Docking Engine (`engine/`)

Unified, refactored C++ molecular docking engine for **VinaTogether**, derived from the Apache-2.0 Quantori fork of QuickVina 2 (`scip-qvina`, commit `a75c260`), AutoDock Vina (Trott & Olson, 2010), QuickVina 2 (Alhossary et al., 2015), and QuickVina-W (Hassan et al., 2017).

## Labeled Directory Layout

| Role | Path | Description |
| :--- | :--- | :--- |
| **[SOURCE]** | `src/lib/`, `src/main/main.cpp` | Refactored C++14/17 docking core, AVX2 grid interpolation, lock-striped global octree, and CLI |
| **[BUILD]** | `CMakeLists.txt` | Portable CMake Release build (`-O3 -DNDEBUG -ffp-contract=off -flto=auto`) |
| **[TEST]** | `test_batch_wide.sh` | Determinism self-test verifying `--batch --wide --cpu 8` matches `--cpu 1` bit-for-bit |
| **[OUTPUT]** | `build/qvina2` (gitignored) | Compiled native CLI executable used by `benchmarks/casf2016/` |

## Key Additions Over Upstream
- **Exact Vina torsional-entropy scoring:** Restored active-rotor registration in PDBQT parsing so `--score_only` matches AutoDock Vina, QuickVina 2.1, and QuickVina-W to 5 decimal places.
- **Trajectory-preserving CPU optimisations:** Contiguous visited-pose ring buffer, zero-allocation BFGS optimiser, FMA-free AVX2 grid interpolation (`-ffp-contract=off`), and row-parallel Boost.Thread grid construction.
- **Unified pocket & blind search:** Standard (`--wide` off) and QuickVina-W lock-striped global octree (`--wide` on, matching single-threaded QuickVina-W bit-for-bit and eliminating multi-thread crashes), paired with optional flexibility-scaled early stopping (`--early_stop_share 0.20`).
- **Deterministic multi-ligand Wide batch mode:** `--batch ... --wide` builds the shared receptor grid across all CPUs and schedules strictly 1 thread per ligand across parallel workers so multi-core batch runs match `--cpu 1` bit-for-bit even when `--cpu` exceeds the ligand count.

## Build & Self-Test

```bash
cd engine
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/qvina2 --help
bash test_batch_wide.sh ./build/qvina2
```

## License & Upstream Attribution
Licensed under the **Apache License, Version 2.0** (see [`../LICENSE`](../LICENSE) and [`../THIRD_PARTY_LICENSES.md`](../THIRD_PARTY_LICENSES.md)).

Please cite AutoDock Vina (Trott & Olson, *J Comput Chem* 31, 455–461, 2010), QuickVina 2 (Alhossary et al., *Bioinformatics* 31, 2214–2216, 2015), QuickVina-W (Hassan et al., *Sci Rep* 7, 15451, 2017), and VinaTogether.
