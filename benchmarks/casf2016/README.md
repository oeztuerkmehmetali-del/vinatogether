# CASF-2016 Native & Browser Wasm Benchmarks (`benchmarks/casf2016/`)

Complete preparation, execution, and statistical evaluation suite for all 5 native C++ tracks (`101,574` dockings across 6 engines) and the 57-complex browser WebAssembly (`wd-st.wasm`, `f32` grids) redocking parity validation. See [`../README.md`](../README.md) for the complete paper-to-codebase index.

## Benchmark Hardware & Engine Provenance

- **Workstation (`host` in `run_meta.json`: `DESKTOP-5NF2QKO`):** Intel Core i7-14700K (`x86_64`), CPUs 0–3 reserved, `nice 19`, `ionice -c 3`.
  - **Phase 1 (cognate pocket, cognate blind, 6-thread scaling):** 6 dedicated physical P-cores without SMT (`cpu_affinity: [4, 6, 8, 10, 12, 14]`).
  - **Phase 2 (`57 × 285` forward screening):** 12 single-threaded workers on the same 6 physical P-cores.
- **Engines:**
  - `qv21`: Official prebuilt `QuickVina 2.1` Linux x86-64 release binary (MD5 `f70169f5`).
  - `qvw`: Upstream `QuickVina-W` compiled on the same GCC 15 + Boost toolchain as VinaTogether (MD5 `9f649cea`).
  - `vt_std`, `vt_w`, `vt_std_quick`, `vt_w_quick`: VinaTogether C++ binary built with GCC 15 (`-O3 -DNDEBUG -flto -ffp-contract=off`). *(Note: `run_meta.json` records `/home/ai/casf2016/bin/vt12`, md5 `668aada4…`, from the 2026-12-03/04 benchmark host; the later local rebuild `engine/build/qvina2` differs in md5.)*

## Labeled Directory Layout

| Role | Path | Paper Target(s) | Purpose |
| :--- | :--- | :--- | :--- |
| **[DOCS]** | `EXTERNAL.md` | All CASF-2016 tables & figs | Instructions for downloading the official CASF-2016 Core Set archive (`> 50 MB`) |
| **[INPUTS]** | `inputs/prep_meta.json`, `inputs/prep_timings.tsv` | Tables 1–2; Figs 2–3; Extended Fig. E2 | Preparation metadata, SHA-256 of `CoreSet.dat`, per-complex heavy-atom and rotatable-bond counts |
| **[SCRIPTS]** | `scripts/prep_casf2016.py` | All CASF-2016 tracks | Prepares 285 receptors (`obabel -xr`), ligands (RDKit + Meeko `rigid_macrocycles=True`), boxes, and manifests (plus `--make-smoke` fixture) |
| **[SCRIPTS]** | `scripts/run_casf2016.py`, `scripts/run_campaign.py`, `scripts/launch_local.sh` | Tables 1–2; Methods E1; Figs 2–3; Extended Fig. E2 | Crash-safe, interleaved per-complex 6-engine docking runner, multi-track orchestrator, and turnkey launcher |
| **[SCRIPTS]** | `scripts/eval_casf2016.py`, `scripts/eval_tieavg.py` | Tables 1–2; Methods E1; Figs 2–3; Extended Fig. E2 | Symmetry-corrected pose RMSD, scoring $R$, cluster ranking $\rho$, exact tie-averaged screening metrics, paired 57-target CIs, and `SCREENING_POST_ANALYSIS.md` |
| **[SCRIPTS]** | `scripts/run_browser_wasm_rep57.mjs`, `scripts/run_browser_webgpu_rep57.py`, `scripts/eval_browser_propka_rep57.py` | Section 2.6; Extended Figure E1 & Methods E2 | Validates browser `wd-st.wasm`, hardware WebGPU (`webgpu_std`/`webgpu_quick`), `propka.ts` vs PROPKA 3.5.1, and end-to-end browser prep (`mol2` & 1D SMILES) across all 57 CASF-2016 families |
| **[SCRIPTS]** | `scripts/eval_qv21_gcc15_rep57.py` | Section 2.2; Extended Figure E2 & Methods E1 | Isolates GCC 15 + LTO vs C++ refactoring on upstream `QVina_2.1` / `scip-qvina` and evaluates 3-seed stochastic variance across all 6 engines on 57 families |
| **[RUNS]** | `runs/` (5 tracks × 6 engines) | Tables 1, 2; Ext.\ Fig.\ E2; Methods E1; Figs 2–3 | Archived raw per-complex/per-pair `scores.tsv`, `rmsds.tsv`, `progress.tsv`, `run_meta.json`, `scoring.dat` (mapped below) |
| **[RESULTS]** | `results/` (20 files) | Tables 1, 2; Ext.\ Figs.\ E1–E2; Methods E1–E3; Figs 2–3 | Aggregated JSON/TSV evaluation reports, paired CIs, compiler/pure-refactoring & 3-seed TSVs, browser Wasm/WebGPU/prep parity TSVs, and `SCREENING_POST_ANALYSIS.md` (mapped below) |

## Track & Result Mapping to Paper Figures and Tables

| Track (`runs/`) | Archived Result File(s) (`results/`) | Scope | Paper Target(s) |
| :--- | :--- | :--- | :--- |
| `runs/cognate_pocket_e8_t1/` | `cognate_pocket_e8_t1.{json,_paired.tsv}` | 285 crystal pockets, exh 8, 1 thread (`1,710` dockings) | **Table 1**, **Figure 2A–B**, **Figure 3A**, **Extended Fig.\ E2**, **Methods E1** |
| `runs/cognate_blind_e16_t1/` | `cognate_blind_e16_t1.{json,_paired.tsv}` | 285 whole-protein blind boxes, exh 16, 1 thread (`1,710` dockings) | **Table 1**, **Extended Fig.\ E2**, **Methods E1** |
| `runs/rep57_pocket_e8_t6/` | `rep57_pocket_e8_t6.{json,_paired.tsv}`, `scaling_pocket_e8.json` | 57 cluster reps, pocket exh 8, 6 P-cores (`340/342` done; 2 QVW segfaults) | **Extended Methods E1** (pocket 6T scaling) |
| `runs/rep57_blind_e16_t6/` | `rep57_blind_e16_t6.{json,_paired.tsv}`, `scaling_blind_e16.json` | 57 cluster reps, blind exh 16, 6 P-cores (`342` dockings) | **Figure 2C** (6T blind grid vs search), **Extended Methods E1** (blind 6T scaling) |
| `runs/screening_pocket_e8_t1/` | `screening_pocket_e8_t1.{json,_paired.tsv}`, `SCREENING_POST_ANALYSIS.md` | 57 targets × 285 ligands, exh 8, 1 thread (`97,470` dockings) | **Table 2**, **Figure 3B–C**, **Extended Fig.\ E2** |
| *(Browser Wasm `wd-st.wasm`)* | `browser_wasm_rep57_pocket_e8.tsv` | 57 cluster reps, pocket exh 8, `f32` browser grids (`171` dockings) | **Section 2.6**, **Extended Fig.\ E1** |
| *(Browser WebGPU `WebGPUEngine`)* | `browser_webgpu_rep57_pocket_e8.tsv` | 57 cluster reps, pocket exh 8, AMD Radeon 890M (`webgpu_std` & `webgpu_quick`) | **Section 2.6**, **Extended Fig.\ E1** |
| *(Browser `propka.ts` vs PROPKA 3.5.1)* | `browser_propka_rep57.tsv` | 7,306 paired ionizable residues across 57 families (`98.6%` overall [7,202/7,306]; `33.1%` [47/142] on shifted ASP/GLU/HIS/CYS, `32.5%` [50/154] across all 7 types, recall `64.1%`; `MAE 0.47`, `RMSE 0.91 pKa`, `R = 0.977`) | **Section 2.6**, **Extended Methods E2** |
| *(Browser E2E prep + Wasm)* | `browser_prep_e2e_rep57_pocket_e8.tsv` | 57 cluster reps prepared completely in Chrome (`3D .mol2` & `1D SMILES` -> `wd-st.wasm`) | **Section 2.6**, **Extended Fig.\ E1** |
| *(Compiler, `scip-qvina` & 3-seed controls)* | `qv21_gcc15_rep57_pocket_e8.tsv`, `scip_qvina_gcc15_rep57_pocket_e8.tsv`, `multiseed_rep57_pocket_e8.tsv` | Interleaved GCC 15 `QVina_2.1` (`1.08×` compiler), `scip-qvina a75c260` (`1.57×` pure refactoring), & 3-seed variance (`1,026` dockings) | **Section 2.2**, **Extended Fig.\ E2**, **Methods E1** |

## Reproducing All Metrics & Tables

1. **Recompute exact tie-averaged Table 2, Extended Fig. E2 (Table E3 toggle-off), and `SCREENING_POST_ANALYSIS.md` from archived raw runs (< 3 s):**
   ```bash
   python3 benchmarks/casf2016/scripts/eval_tieavg.py
   ```
2. **Re-run all 5 native CASF-2016 tracks from scratch** (after fetching CASF-2016 per `EXTERNAL.md` and building `engine/`):
   ```bash
   python3 benchmarks/casf2016/scripts/prep_casf2016.py --casf-dir /path/to/CASF-2016 --out-dir benchmarks/casf2016/inputs/prep --screening
   bash benchmarks/casf2016/scripts/launch_local.sh start paper
   ```
3. **Re-run the 57-complex browser Wasm, WebGPU, PROPKA, and end-to-end preparation validations (Section 2.6 & Extended Methods E2):**
   ```bash
   node benchmarks/casf2016/scripts/run_browser_wasm_rep57.mjs
   python3 benchmarks/casf2016/scripts/run_browser_webgpu_rep57.py --mode webgpu
   python3 benchmarks/casf2016/scripts/eval_browser_propka_rep57.py --raw-dir /path/to/CASF-2016/coreset
   python3 benchmarks/casf2016/scripts/run_browser_webgpu_rep57.py --mode e2e-prep --raw-dir /path/to/CASF-2016/coreset
   ```
4. **Re-run the compiler (`QVina_2.1` GCC 15), pure-refactoring (`scip-qvina a75c260` GCC 15), and 3-seed variance controls (Section 2.2 & Extended Methods E1):**
   ```bash
   python3 benchmarks/casf2016/scripts/eval_qv21_gcc15_rep57.py --mode compiler --prep-dir benchmarks/casf2016/inputs/prep --bin-dir /path/to/bins --out benchmarks/casf2016/results/qv21_gcc15_rep57_pocket_e8.tsv
   python3 benchmarks/casf2016/scripts/eval_qv21_gcc15_rep57.py --mode scip --prep-dir benchmarks/casf2016/inputs/prep --bin-dir /path/to/bins --out benchmarks/casf2016/results/scip_qvina_gcc15_rep57_pocket_e8.tsv
   python3 benchmarks/casf2016/scripts/eval_qv21_gcc15_rep57.py --mode multiseed --prep-dir benchmarks/casf2016/inputs/prep --bin-dir /path/to/bins --out benchmarks/casf2016/results/multiseed_rep57_pocket_e8.tsv
   ```
