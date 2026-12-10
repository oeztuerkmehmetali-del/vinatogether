# CASF-2016 Native & Browser Wasm Benchmarks (`benchmarks/casf2016/`)

Complete preparation, execution, and statistical evaluation suite for all 5 native C++ tracks (`101,574` dockings across 6 engines) and the 57-complex browser WebAssembly (`wd-st.wasm`, `f32` grids) redocking parity validation. See [`../README.md`](../README.md) for the complete paper-to-codebase index.

## Benchmark Hardware & Engine Provenance

- **Workstation (`host` in `run_meta.json`: `DESKTOP-5NF2QKO`):** Intel Core i7-14700K (`x86_64`), CPUs 0–3 reserved, `nice 19`, `ionice -c 3`.
  - **Phase 1 (cognate pocket, cognate blind, 6-thread scaling):** 6 dedicated physical P-cores without SMT (`cpu_affinity: [4, 6, 8, 10, 12, 14]`).
  - **Phase 2 (`57 × 285` forward screening):** 12 single-threaded workers on the same 6 physical P-cores.
- **Engines:**
  - `qv21`: Official prebuilt `QuickVina 2.1` Linux x86-64 release binary (MD5 `f70169f5`).
  - `qvw`: Upstream `QuickVina-W` compiled on the same GCC 15 + Boost toolchain as VinaTogether (MD5 `9f649cea`).
  - `vt_std`, `vt_w`, `vt_std_quick`, `vt_w_quick`: VinaTogether C++ binary (`engine/build/qvina2`, built with GCC 15 `-O3 -DNDEBUG -flto -ffp-contract=off`).

## Labeled Directory Layout

| Role | Path | Paper Target(s) | Purpose |
| :--- | :--- | :--- | :--- |
| **[DOCS]** | `EXTERNAL.md` | All CASF-2016 tables & figs | Instructions for downloading the official CASF-2016 Core Set archive (`> 50 MB`) |
| **[INPUTS]** | `inputs/prep_meta.json`, `inputs/prep_timings.tsv` | Tables 1, 2, E2; Figs 2–3 | Preparation metadata, SHA-256 of `CoreSet.dat`, per-complex heavy-atom and rotatable-bond counts |
| **[SCRIPTS]** | `scripts/prep_casf2016.py` | All CASF-2016 tracks | Prepares 285 receptors (`obabel -xr`), ligands (RDKit + Meeko `rigid_macrocycles=True`), boxes, and manifests (plus `--make-smoke` fixture) |
| **[SCRIPTS]** | `scripts/run_casf2016.py`, `scripts/run_campaign.py`, `scripts/launch_local.sh` | Tables 1, 2, E1, E2; Figs 2–3 | Crash-safe, interleaved per-complex 6-engine docking runner, multi-track orchestrator, and turnkey launcher |
| **[SCRIPTS]** | `scripts/eval_casf2016.py`, `scripts/eval_tieavg.py` | Tables 1, 2, E1, E2; Figs 2–3 | Symmetry-corrected pose RMSD, scoring $R$, cluster ranking $\rho$, exact tie-averaged screening metrics, paired 57-target CIs, and `SCREENING_POST_ANALYSIS.md` |
| **[SCRIPTS]** | `scripts/run_browser_wasm_rep57.mjs` | Section 2.6; Extended Methods E2 | Runs production `wd-st.wasm` (`f32` grids) across 57 CASF-2016 reps to regenerate `results/browser_wasm_rep57_pocket_e8.tsv` |
| **[RUNS]** | `runs/` (5 tracks × 6 engines) | Tables 1, 2, E1, E2; Figs 2–3 | Archived raw per-complex/per-pair `scores.tsv`, `rmsds.tsv`, `progress.tsv`, `run_meta.json`, `scoring.dat` (mapped below) |
| **[RESULTS]** | `results/` (14 files) | Tables 1, 2, E1, E2; Figs 2–3; E2 | Aggregated JSON/TSV evaluation reports, paired CIs, browser Wasm parity TSV, and `SCREENING_POST_ANALYSIS.md` (mapped below) |

## Track & Result Mapping to Paper Figures and Tables

| Track (`runs/`) | Archived Result File(s) (`results/`) | Scope | Paper Target(s) |
| :--- | :--- | :--- | :--- |
| `runs/cognate_pocket_e8_t1/` | `cognate_pocket_e8_t1.{json,_paired.tsv}` | 285 crystal pockets, exh 8, 1 thread (`1,710` dockings) | **Table 1**, **Figure 2A–B**, **Figure 3A**, **Extended Table E1** (1T baseline), **Extended Table E2** |
| `runs/cognate_blind_e16_t1/` | `cognate_blind_e16_t1.{json,_paired.tsv}` | 285 whole-protein blind boxes, exh 16, 1 thread (`1,710` dockings) | **Table 1**, **Extended Table E1** (1T baseline), **Extended Table E2** |
| `runs/rep57_pocket_e8_t6/` | `rep57_pocket_e8_t6.{json,_paired.tsv}`, `scaling_pocket_e8.json` | 57 cluster reps, pocket exh 8, 6 P-cores (`342` dockings) | **Extended Table E1** (pocket 6T scaling) |
| `runs/rep57_blind_e16_t6/` | `rep57_blind_e16_t6.{json,_paired.tsv}`, `scaling_blind_e16.json` | 57 cluster reps, blind exh 16, 6 P-cores (`342` dockings) | **Figure 2C** (6T blind grid vs search), **Extended Table E1** (blind 6T scaling) |
| `runs/screening_pocket_e8_t1/` | `screening_pocket_e8_t1.{json,_paired.tsv}`, `SCREENING_POST_ANALYSIS.md` | 57 targets × 285 ligands, exh 8, 1 thread (`97,470` dockings) | **Table 2**, **Figure 3B–C**, **Extended Table E2** |
| *(Browser Wasm `wd-st.wasm`)* | `browser_wasm_rep57_pocket_e8.tsv` | 57 cluster reps, pocket exh 8, `f32` browser grids (`171` dockings) | **Section 2.6**, **Extended Methods E2** |

## Reproducing All Metrics & Tables

1. **Recompute exact tie-averaged Table 2, Extended Table E2, and `SCREENING_POST_ANALYSIS.md` from archived raw runs (< 3 s):**
   ```bash
   python3 benchmarks/casf2016/scripts/eval_tieavg.py
   ```
2. **Re-run all 5 native CASF-2016 tracks from scratch** (after fetching CASF-2016 per `EXTERNAL.md` and building `engine/`):
   ```bash
   python3 benchmarks/casf2016/scripts/prep_casf2016.py --casf-dir /path/to/CASF-2016 --out-dir benchmarks/casf2016/inputs/prep --screening
   bash benchmarks/casf2016/scripts/launch_local.sh start paper
   ```
3. **Re-run the 57-complex browser WebAssembly (`f32` grid) validation (Extended Methods E2):**
   ```bash
   node benchmarks/casf2016/scripts/run_browser_wasm_rep57.mjs
   ```
