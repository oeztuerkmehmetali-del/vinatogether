# VinaTogether — Unified Project Hub

Single entry point unifying the **browser application**, **native C++ engine**, **CASF-2016 & P2P benchmarks**, **inputs**, **outputs**, **scripts**, and **manuscript** without moving underlying Git repositories or interrupting background live-sync (`sharevina-sync-home.service`) and off-site backup (`github-mirror`) services.

For complete end-to-end reproduction instructions from a blank machine, read **[HANDOVER.md](file:///home/mehmet/projects/vinatogether/HANDOVER.md)**.

---

## Labeled Directory Map

### 1. Core Components
| Path | Underlying Git Root | Purpose |
|---|---|---|
| `web_app/` | `/home/mehmet/projects/webdock` | Browser docking app (WebGPU, WebGL2, Wasm-MT, Wasm-ST), client-side prep, WebRTC P2P mesh & zero-trust pose verifier |
| `native_engine/` | `/home/mehmet/projects/bioinformatics/docking/qvina` (`scip-qvina` `perf-0.10`) | Native C++17 / OpenMP / AVX2 VinaTogether (`vt12`) & QuickVina-W builds + bit-exact verification suite |
| `manuscript/` | `/home/mehmet/projects/bioinformatics/docking/sharevina_paper` | LaTeX manuscript (`main.tex`), quantitative macro sheet (`numbers.tex`), Figure 4 script, and compiled `main.pdf` |

### 2. Benchmarks (`benchmarks/`)
| Path | Purpose |
|---|---|
| `benchmarks/casf2016/` | Official 285-complex (57-cluster) CASF-2016 6-engine benchmark (`qv21`, `qvw`, `vt_std`, `vt_std_quick`, `vt_w`, `vt_w_quick`) |
| `benchmarks/browser_p2p_scaling/` | 1-to-5 device heterogeneous WebRTC P2P screening benchmark harness (`series_win.mjs`) and clean run logs (`clean_*.log`) |

### 3. Inputs (`inputs/`)
| Path | Contents |
|---|---|
| `inputs/casf2016_raw_archive/` | Unmodified `CASF2016.tar.gz` and extracted `CASF2016/` (`CoreSet.dat` SHA-256 `16d21363...`) |
| `inputs/casf2016_prepared_285/` | Deterministic 285/285 prepared receptors (`obabel -xr`), Meeko `0.8.0` ligands, pocket/blind boxes, and track manifests |
| `inputs/engine_golden_2p3u/` | PDB `2P3U` receptor/ligands and bit-exact golden PDBQTs (`exh4_seed{7,42,2024}.pdbqt`) for native C++ engine parity checks |
| `inputs/web_sample_complexes/` | Bundled browser test complexes (`3PTB.pdb`, `BEN.sdf`, factor Xa, etc.) |

### 4. Outputs (`outputs/`)
| Path | Contents |
|---|---|
| `outputs/engine_binaries/qvina2.1` | Reference QuickVina 2.1 executable (`1.00×` primary baseline) |
| `outputs/engine_binaries/qvina-w` | Reference upstream QuickVina-W executable (blind-docking baseline) |
| `outputs/engine_binaries/vt12` | Production VinaTogether C++ executable (`scip-qvina` tag `perf-0.10`; runs Standard and `--wide` + `--early_stop_steps`) |
| `outputs/wasm_engine_dist/` | Compiled Emscripten `3.1.74` docking modules (`wd-mt.{js,wasm}`, `wd-st.{js,wasm}`) |
| `outputs/web_bundle_dist/` | Production static web build synced to `home`, `nikon`, and `bwcloud-tools` (`https://192-52-42-129.sslip.io/`) |
| `outputs/casf2016_docking_runs/` | Raw docked poses (`.out.pdbqt`), `scores.tsv`, `progress.tsv`, and `status.json` across all CASF-2016 tracks |
| `outputs/casf2016_evaluation_reports/` | Evaluated CASF-2016 metrics (`*.json`) and 5,000-resample paired cluster bootstrap differences (`*_paired.tsv`) |
| `outputs/manuscript_main.pdf` | Compiled 10-page manuscript PDF |

### 5. Scripts (`scripts/`)
| Script | Role |
|---|---|
| `scripts/casf2016_1_prepare_inputs.py` | `[STEP 1]` Prepare all 285 CASF-2016 complexes, pocket/blind boxes, and manifests from `CASF2016.tar.gz` |
| `scripts/casf2016_2_run_track.py` | `[STEP 2]` Atomic, crash-safe, interleaved 6-engine runner for a single manifest/track |
| `scripts/casf2016_3_run_campaign.py` | `[STEP 3]` Campaign orchestrator for Phase 1 (cognate + 6T scaling) and Phase 2 (16,245-pair forward screening) |
| `scripts/casf2016_4_evaluate.py` | `[STEP 4]` Full CASF-2016 evaluator (Docking, Scoring, Ranking, Forward Screening, size-controlled residuals, paired bootstrap CIs) |
| `scripts/casf2016_launch_local.sh` | CPU-pinned local CASF-2016 campaign launcher |
| `scripts/casf2016_sync_nikon.sh` | Remote `nikon` CASF-2016 controller (`push`, `start`, `status`, `stop`, `pull`, `eval`) |
| `scripts/engine_verify_parity.sh` | Build native C++ engine and verify bit-exact output identity against `inputs/engine_golden_2p3u/` |
| `scripts/wasm_build_engine.sh` | Compile `wd-st` / `wd-mt` / `native` docking cores from `web_app/wasm/` |
| `scripts/wasm_build_{obabel,reduce,fpocket}.sh` | Compile client-side preparation Wasm tools into `web_app/public/tools/` |
| `scripts/web_check_isolation.mjs` | Headless Chrome `crossOriginIsolated === true` check |
| `scripts/web_check_compat.mjs` | Multi-browser end-to-end docking harness across WebGPU, WebGL2, Wasm-MT, and Wasm-ST |
| `scripts/web_sync_home.sh` | Live `inotifywait` rebuild + rsync watcher (`sharevina-sync-home.service`) |
| `scripts/web_sync_all.sh` | Atomic multi-host build + deploy (`home`, `nikon`, `bwcloud-tools`) |
| `scripts/p2p_scaling_harness.mjs` | Multi-machine headless Chrome WebRTC P2P session scaling runner |
| `scripts/paper_fig_session.py` | Regenerates Manuscript Figure 4 (`fig_sessionmerged.pdf` / `.png`) |
