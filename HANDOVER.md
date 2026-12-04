# VinaTogether — Complete From-Scratch Reproduction & Handover Guide

**Last Updated:** 2026-12-04  
**Unified Hub Path:** `/home/mehmet/projects/vinatogether`

This document provides complete, self-contained instructions to reproduce **every binary, WebAssembly module, browser bundle, security check, CASF-2016 benchmark track, multi-device P2P scaling run, manuscript figure, PDF, and live server deployment** from scratch.

---

## 1. Repository & Sync Architecture

VinaTogether spans three Git repositories unified via `/home/mehmet/projects/vinatogether/` so that active file-watchers and daily backups never break:

1. **Browser Application (`web_app/` -> `/home/mehmet/projects/webdock`):**
   - Standalone Git repo (`branch: master`).
   - Watched continuously by systemd user unit `~/.config/systemd/user/sharevina-sync-home.service`, which executes `/home/mehmet/projects/webdock/scripts/sync-home.sh --watch` (`inotifywait` on `src public wasm samples index.html vite.config.ts package.json`).
2. **Native C++ Engine (`native_engine/` -> `/home/mehmet/projects/bioinformatics/docking/qvina`):**
   - Authoritative C++17 source lives in `native_engine/scip-qvina/` (`tag: perf-0.10`, commit `0918d25`).
   - Production binary: `native_engine/build/wide-10/qvina` (aliased as `vt12` in benchmarks and `outputs/engine_binaries/vt12`).
   - Upstream QuickVina-W reference binary: `native_engine/build/upstream-qvina-w/qvina-w`.
   - Upstream QuickVina 2.1 reference binary: `/home/mehmet/.local/bin/qvina2.1`.
3. **CASF-2016 Benchmark & Manuscript (`benchmarks/casf2016/` & `manuscript/` -> `/home/mehmet/projects/bioinformatics/docking/{casf2016,sharevina_paper}`):**
   - Tracked inside `/home/mehmet/projects/bioinformatics/docking`, which is mirrored daily to private off-site GitHub (`backup-docking`) via `~/.local/bin/github-mirror` (`github-mirror.timer`).

---

## 2. Prerequisites & Pinned Toolchain Versions

To reproduce every artifact deterministically on Ubuntu 22.04 / 24.04 x86_64:

| Component | Version Used | Local Path / Package |
|---|---|---|
| C++ Compiler & Build | `g++` (C++17, OpenMP, AVX2, LTO), `cmake >= 3.22`, `ninja` | `/usr/bin/c++`, `/usr/bin/cmake`, `/usr/bin/ninja` |
| Boost Libraries | System headers (`/usr/include/boost`) + shared libs (`program_options`, `system`, `filesystem`, `thread`, `serialization`) | `BOOST_INCLUDEDIR=/usr/include`, `BOOST_LIBRARYDIR=/home/mehmet/miniconda3/envs/g4sp/lib` (or `/usr/lib/x86_64-linux-gnu`) |
| Emscripten SDK | **Pinned `3.1.74`** | `/home/mehmet/software/emsdk` (`./emsdk install 3.1.74 && ./emsdk activate 3.1.74`) |
| Node.js & npm | **Node `v22.23.2`** | `/home/mehmet/.nvm/versions/node/v22.23.2/bin` |
| Python & Cheminformatics | Python `3.11+`, `numpy`, `scipy`, `pandas`, `matplotlib`, **`rdkit==2026.03.3`**, **`meeko==0.8.0`** | `/home/mehmet/software/envs-r+mcp-tools/mcp-tools/bin/python3` |
| Open Babel CLI | **`Open Babel 3.1.0`** | `/home/mehmet/.local/bin/obabel` |
| LaTeX | TeX Live (`pdflatex`, `booktabs`, `hyperref`, `amsmath`, `graphicx`, `xcolor`, `array`) | `/usr/bin/pdflatex` |

---

## 3. Reproducing the Native C++ Engines from Scratch

### 3.1 Build VinaTogether (`vt12` = `scip-qvina` `perf-0.10`)
`vt12` unifies **QuickVina 2.1** (default) and **QuickVina-W** (`--wide`) in one binary with AVX2 energy-only line-search grid interpolation, hoisted BFGS/visited buffers, flat precalculate arena, `-flto`, exact Vina `num_tors_div` (`DISTANCE_ROTOR`) torsion scaling, and stagnation early stopping (`--early_stop_steps 1100` / `--early_stop_share`).

```bash
cd /home/mehmet/projects/vinatogether/native_engine
git -C scip-qvina checkout perf-0.10   # commit 0918d25

BOOST_LIB="${BOOST_LIBRARYDIR:-/home/mehmet/miniconda3/envs/g4sp/lib}"
cmake -S scip-qvina -B build/wide-10 -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DNEEDEX=ON \
  -DBOOST_INCLUDEDIR=/usr/include \
  -DBOOST_LIBRARYDIR="$BOOST_LIB" \
  -DBoost_NO_BOOST_CMAKE=ON
ninja -C build/wide-10 qvina
```

### 3.2 Verify Bit-Exact Parity Against Golden PDBQTs
Runs single-ligand docking across seeds `42`, `7`, and `2024` against `bench/golden/exh4_seed*.pdbqt` and 5-ligand multi-threaded (`--cpu 24`) batch docking at `--early_stop_steps 0` and `1100`:

```bash
cd /home/mehmet/projects/vinatogether/native_engine
BOOST_LIBRARYDIR=/home/mehmet/miniconda3/envs/g4sp/lib \
  bash bench/verify_build.sh verify-check scip-qvina wide-10
rm -rf build/verify-check
```

### 3.3 Engine Command-Line Modes Used in the Paper
- **QuickVina 2.1 Baseline (`qv21`):** `qvina2.1 --receptor rec.pdbqt --ligand lig.pdbqt ...`
- **QuickVina-W Baseline (`qvw`):** `qvina-w --receptor rec.pdbqt --ligand lig.pdbqt ...`
- **VinaTogether Standard (`vt_std`):** `vt12 --receptor rec.pdbqt --ligand lig.pdbqt ...`
- **VinaTogether Standard Quick (`vt_std_quick`):** `vt12 --early_stop_steps 1100 --receptor rec.pdbqt --ligand lig.pdbqt ...`
- **VinaTogether Wide (`vt_w`):** `vt12 --wide --receptor rec.pdbqt --ligand lig.pdbqt ...`
- **VinaTogether Wide Quick (`vt_w_quick`):** `vt12 --wide --early_stop_steps 1100 --receptor rec.pdbqt --ligand lig.pdbqt ...`

---

## 4. Reproducing the Browser Application & Wasm Modules from Scratch

### 4.1 Build WebAssembly Docking Cores (`wd-st` & `wd-mt`)
Requires Emscripten `3.1.74` (`~/software/emsdk/emsdk_env.sh`) and `/usr/include/boost` headers:

```bash
cd /home/mehmet/projects/vinatogether/web_app
bash wasm/build.sh st     # -> wasm/dist/wd-st.{js,wasm} (SIMD128, single-thread fallback)
bash wasm/build.sh mt     # -> wasm/dist/wd-mt.{js,wasm} (SIMD128 + SharedArrayBuffer pthreads)
bash wasm/build.sh native # -> wasm/build/native/wdtest  (optional native C API parity binary)
```

### 4.2 Build Client-Side Preparation Wasm Modules (Optional — Prebuilt in `public/tools/`)
Only needed if modifying upstream C/C++ preparation tools (`OpenBabel`, `Reduce`, `fpocket`):

```bash
cd /home/mehmet/projects/vinatogether/web_app/tools
bash build-obabel.sh
bash build-reduce.sh
bash build-fpocket.sh
```

### 4.3 Install Dependencies, Run All 230 Unit & Security Tests, and Build Production Bundle
```bash
export PATH="/home/mehmet/.nvm/versions/node/v22.23.2/bin:$PATH"
cd /home/mehmet/projects/vinatogether/web_app

npm ci
npm test                  # Runs 27 test suites (230 tests), including adversarial P2P security.test.ts
npm run build             # Runs strict `tsc --noEmit` + `vite build` -> dist/
npm run check:isolation   # Verifies COOP/COEP `crossOriginIsolated === true` in headless Chrome
node scripts/check-compat.mjs --only=chrome-gpu,firefox  # End-to-end WebGPU, WebGL2, Wasm-MT, Wasm-ST under strict CSP
```

---

## 5. Reproducing the CASF-2016 6-Engine Benchmark from Scratch

### 5.1 Verify Raw CASF-2016 Input Archive
Place official `CASF2016.tar.gz` in `benchmarks/casf2016/inputs/raw/` and extract:
```bash
cd /home/mehmet/projects/vinatogether/benchmarks/casf2016
tar -xzf inputs/raw/CASF2016.tar.gz -C inputs/raw/
sha256sum inputs/raw/CASF2016/power_ranking/CoreSet.dat
# Expected: 16d21363f368b0d92fca3c70c35627d11efa2ed5169b7c97e21cdf9aca80d9da
```

### 5.2 Step 1 — Deterministic Receptor, Ligand & Box Preparation (`285/285` Complexes)
Prepares all 285 receptors (`obabel -xr`), all 285 crystal ligands (`RDKit 2026.03.3` + `Meeko 0.8.0`, `rigid_macrocycles=True`, preserving crystal heavy-atom coordinates for symmetry-corrected RMSD), pocket boxes (crystal ligand heavy-atom bbox + `8 Å` pad per side, min `22.5 Å`), whole-protein blind boxes (receptor heavy-atom bbox + `6 Å` pad per side), and track manifests:

```bash
cd /home/mehmet/projects/vinatogether/benchmarks/casf2016
python3 prep_casf2016.py \
  --raw-dir inputs/raw/CASF2016 \
  --out-dir inputs/prep \
  --jobs 8
# Verify inputs/prep/prep_meta.json reports "prepared_ok": 285, "prepared_failed": 0
```

### 5.3 Step 2 & 3 — Run All Benchmark Tracks (Local or Remote `nikon`)

#### Option A: Remote Execution on `nikon` (8 Homogeneous P-Cores / 16 Threads, CPUs 0–3 Reserved)
```bash
cd /home/mehmet/projects/vinatogether/benchmarks/casf2016
bash sync_nikon.sh push     # Bundles qvina2.1, qvina-w, vt12 + Boost/gomp .so + inputs/prep -> nikon:~/casf2016/
bash sync_nikon.sh start    # Starts/resumes crash-safe Phase 1 + Phase 2 campaign on nikon (idempotent!)
bash sync_nikon.sh status   # Inspects live progress, worker CPU pinning, and failure count
```

#### Option B: Local Standalone Execution
```bash
cd /home/mehmet/projects/vinatogether/benchmarks/casf2016
bash launch_local.sh start
bash launch_local.sh status
```

#### Tracks Executed Automatically by `run_campaign.py`
1. **`cognate_pocket_e8_t1`:** 285 cognate complexes, pocket box, `exhaustiveness=8`, `--cpu 1` × 6 engines (`1,710` dockings) -> Docking Power (Pocket), Scoring Power (`R`, `SD`), Ranking Power (`ρ`, `τ`, `PI`).
2. **`cognate_blind_e16_t1`:** 285 cognate complexes, whole-protein receptor box, `exhaustiveness=16`, `--cpu 1` × 6 engines (`1,710` dockings) -> Whole-Protein Blind Docking Power.
3. **`rep57_pocket_e8_t6`:** 57 official cluster representatives, pocket box, `exhaustiveness=8`, `--cpu 6` × 6 engines (`342` dockings) -> Multi-core 1T vs 6T Pocket Scaling.
4. **`rep57_blind_e16_t6`:** 57 official cluster representatives, whole-protein box, `exhaustiveness=16`, `--cpu 6` × 6 engines (`342` dockings) -> Multi-core 1T vs 6T Blind Scaling.
5. **`screening_pocket_e8_t1` (Phase 2):** Official `57 targets × 285 ligands = 16,245` forward-screening pairs per engine (`97,470` dockings total), pocket box, `exhaustiveness=8`, `--cpu 1` -> Forward Screening (`ROC-AUC`, `adj logAUC`, `BEDROC α=80.5`, `EF1/5/10%`, decoy-only size-controlled linear-residual metrics).

### 5.4 Step 4 — Pull Results & Compute 5,000-Resample Paired Bootstrap Reports
```bash
cd /home/mehmet/projects/vinatogether/benchmarks/casf2016
bash sync_nikon.sh eval
```
Produces in `outputs/casf2016_evaluation_reports/` (`benchmarks/casf2016/reports/`):
- `cognate_pocket_e8_t1.json` & `cognate_pocket_e8_t1_paired.tsv`
- `cognate_blind_e16_t1.json` & `cognate_blind_e16_t1_paired.tsv`
- `rep57_pocket_e8_t6.json` & `rep57_pocket_e8_t6_paired.tsv`
- `rep57_blind_e16_t6.json` & `rep57_blind_e16_t6_paired.tsv`
- `scaling_pocket_e8.json` & `scaling_blind_e16.json`
- `screening_pocket_e8_t1.json` & `screening_pocket_e8_t1_paired.tsv`

---

## 6. Reproducing the Multi-Device Browser P2P Scaling Benchmark

To run automated multi-machine WebRTC P2P screening across local + SSH hosts (`home`, `nikon`, `bwcloud-tools`):

```bash
cd /home/mehmet/projects/vinatogether/benchmarks/browser_p2p_scaling
# Single laptop host:
PRESET=quick  LIB=/path/to/300_ligands.sdf node series_win.mjs https://192-52-42-129.sslip.io/
# 4-machine P2P mesh (laptop + desktop + workstation + cloud VM):
REMOTE=home,nikon,bwcloud-tools PRESET=normal LIB=/path/to/300_ligands.sdf MAXS=1800 \
  node series_win.mjs https://192-52-42-129.sslip.io/
```
*(For the 5-device run in Figure 4, open the printed `#join=...` session URL on a mobile browser while `series_win.mjs` starts.)*

---

## 7. Reproducing Manuscript Figures & PDF from Scratch

```bash
cd /home/mehmet/projects/vinatogether/manuscript

# 1. Regenerate Figure 4 (P2P session work share & 1-to-5 device run-time scaling):
python3 fig_sessionmerged.py

# 2. Update quantitative macros in numbers.tex (after CASF-2016 Phase 2 eval finishes) and compile PDF:
pdflatex -interaction=nonstopmode -halt-on-error main.tex
pdflatex -interaction=nonstopmode -halt-on-error main.tex
```
Verify zero undefined references/citations or overfull boxes:
```bash
grep -E "Warning|Undefined|Overfull" main.log || echo "CLEAN_BUILD"
```

---

## 8. Live Sync & Production Server Operations

### 8.1 Local Live File-Watcher (`sharevina-sync-home.service`)
Automatically rebuilds `web_app/` and rsyncs to `home:~/webdock/` whenever source files change:
```bash
systemctl --user status sharevina-sync-home.service
# Unit file: ~/.config/systemd/user/sharevina-sync-home.service
# ExecStart=/home/mehmet/projects/webdock/scripts/sync-home.sh --watch
```

### 8.2 Deploy to All Serving Hosts (`home`, `nikon`, `bwcloud-tools`)
*Note: While a CPU benchmark is active on `nikon`, restrict `SYNC_HOSTS` to `home bwcloud`.*
```bash
export PATH="/home/mehmet/.nvm/versions/node/v22.23.2/bin:$PATH"
cd /home/mehmet/projects/vinatogether/web_app
SYNC_HOSTS="home bwcloud" bash scripts/sync-all.sh
# Once nikon benchmark is idle:
bash scripts/sync-all.sh
```

### 8.3 Production Cloud VM (`bwcloud-tools` — Freiburg `fr-03760a70`)
- **Floating IP:** `192.52.42.129` (`192-52-42-129.fip.2.fr.bwcloud-os-instance.de`)
- **Live HTTPS Endpoint:** `https://192-52-42-129.sslip.io/` (Freiburg RZ DNS request prepared for `vinatogether.uni-freiburg.de`)
- **Web root:** `/srv/vinatogether/dist/` served by `nginx` (`/etc/nginx/sites-available/vinatogether`, cloud-init template in `web_app/deploy/bwcloud-user-data.yaml`)
- **Required HTTP Security & Isolation Headers (both `/` and `/assets/`):**
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Embedder-Policy: require-corp`
  - `Cross-Origin-Resource-Policy: same-origin`
  - `Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`
  - `Strict-Transport-Security: max-age=31536000`
  - `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`
- **Verify Live Deployment:**
  ```bash
  curl -sSI https://192-52-42-129.sslip.io/ | grep -iE "HTTP/|cross-origin|content-security-policy"
  ```
