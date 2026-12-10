# CASF-2016 Native & Browser Wasm Benchmarks (`benchmarks/casf2016/`)

Complete preparation, execution, and statistical evaluation suite for all 5 native C++ tracks (`101,574` dockings across 6 engines) and the 57-complex browser WebAssembly (`wd-st.wasm`, `f32` grids) redocking parity validation reported in Tables 1, 2, E1, E2 and Figures 2–3.

## Benchmark Hardware & Engine Provenance

- **Workstation (`host` in `run_meta.json`: `DESKTOP-5NF2QKO`):** Intel Core i7-14700K (`x86_64`), CPUs 0–3 reserved, `nice 19`, `ionice -c 3`.
  - **Phase 1 (cognate pocket, cognate blind, 6-thread scaling):** 6 dedicated physical P-cores without SMT (`cpu_affinity: [4, 6, 8, 10, 12, 14]`).
  - **Phase 2 (`57 × 285` forward screening):** 12 single-threaded workers on the same 6 physical P-cores.
- **Engines:**
  - `qv21`: Official prebuilt `QuickVina 2.1` Linux x86-64 release binary (MD5 `f70169f5`).
  - `qvw`: Upstream `QuickVina-W` compiled on the same GCC 15 + Boost toolchain as VinaTogether (MD5 `9f649cea`).
  - `vt_std`, `vt_w`, `vt_std_quick`, `vt_w_quick`: VinaTogether C++ binary (`engine/build/qvina2`, built with GCC 15 `-O3 -DNDEBUG -flto -ffp-contract=off`).

## Labeled Directory Layout

| Role | Path | Purpose |
| :--- | :--- | :--- |
| **[DOCS]** | `EXTERNAL.md` | Instructions for downloading the official CASF-2016 Core Set archive (`> 50 MB`) |
| **[INPUTS]** | `inputs/prep_meta.json`, `inputs/prep_timings.tsv` | Preparation metadata, SHA-256 of `CoreSet.dat`, per-complex heavy-atom and rotatable-bond counts |
| **[SCRIPTS]** | `scripts/prep_casf2016.py` | Prepares all 285 receptors (`obabel -xr`), ligands (RDKit + Meeko `rigid_macrocycles=True`), boxes, and manifests (plus `--make-smoke` fixture) |
| **[SCRIPTS]** | `scripts/run_casf2016.py`, `scripts/run_campaign.py`, `scripts/launch_local.sh` | Crash-safe, interleaved per-complex 6-engine docking runner, multi-track orchestrator, and turnkey launcher |
| **[SCRIPTS]** | `scripts/eval_casf2016.py`, `scripts/eval_tieavg.py` | Symmetry-corrected pose RMSD, scoring $R$, cluster ranking $\rho$, exact tie-averaged forward-screening metrics, paired 57-target bootstrap CIs, and `results/SCREENING_POST_ANALYSIS.md` |
| **[SCRIPTS]** | `scripts/run_browser_wasm_rep57.mjs` | Runs production `wd-st.wasm` (`f32` grids) across the 57 official CASF-2016 representatives to regenerate `results/browser_wasm_rep57_pocket_e8.tsv` |
| **[RUNS]** | `runs/` | Archived per-complex and per-pair raw `scores.tsv`, `rmsds.tsv`, `progress.tsv`, and `run_meta.json` across all 5 tracks × 6 engines |
| **[RESULTS]** | `results/` | Aggregated JSON/TSV evaluation reports, exact tie-averaged paired CIs, browser Wasm parity TSV, and `SCREENING_POST_ANALYSIS.md` |

## Reproducing All Metrics & Tables

1. **Recompute exact tie-averaged Table 2, Extended Table E2, and `SCREENING_POST_ANALYSIS.md` from archived raw runs (takes < 3 s):**
   ```bash
   python3 benchmarks/casf2016/scripts/eval_tieavg.py
   ```
2. **Re-run all 5 native CASF-2016 tracks from scratch** (after fetching CASF-2016 per `EXTERNAL.md` and building `engine/`):
   ```bash
   python3 benchmarks/casf2016/scripts/prep_casf2016.py --casf-dir /path/to/CASF-2016 --out-dir benchmarks/casf2016/inputs/prep --screening
   bash benchmarks/casf2016/scripts/launch_local.sh start paper
   ```
3. **Re-run the 57-complex browser WebAssembly (`f32` grid) validation:**
   ```bash
   node benchmarks/casf2016/scripts/run_browser_wasm_rep57.mjs
   ```
