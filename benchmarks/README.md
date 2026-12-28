# VinaTogether Benchmarks & Paper Reproduction Index (`benchmarks/`)

Complete, self-contained traceability map linking every figure, table, and Supplementary Information validation in the VinaTogether manuscript (`paper/VinaTogether_paper.pdf`) to its exact `[INPUTS]`, `[SCRIPTS]`, `[RUNS]`, `[RESULTS]`, and `[OUTPUT]` files.

---

## Paper Figure & Table Traceability Map

| Paper Element | Scope | `[INPUTS]` | `[SCRIPTS]` | `[RUNS]` / `[RESULTS]` | `[OUTPUT]` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Figure 1** (`fig:design`) | Platform & unified engine architecture | [`paper/schematics/figure/fig_design.js`](../paper/schematics/figure/fig_design.js) | [`paper/fig_design.py`](../paper/fig_design.py) | Pre-rendered [`paper/fig_design.svg`](../paper/fig_design.svg) | [`paper/fig_design.pdf`](../paper/fig_design.pdf) |
| **Table 1** (`tab:phase1`) | 285-complex CASF-2016 pocket & blind redocking accuracy and single-core runtime | Official CASF-2016 ([`EXTERNAL.md`](casf2016/EXTERNAL.md)), [`casf2016/inputs/`](casf2016/inputs/) | [`prep_casf2016.py`](casf2016/scripts/prep_casf2016.py), [`run_casf2016.py`](casf2016/scripts/run_casf2016.py), [`eval_casf2016.py`](casf2016/scripts/eval_casf2016.py) | [`runs/cognate_pocket_e8_t1/`](casf2016/runs/cognate_pocket_e8_t1/), [`runs/cognate_blind_e16_t1/`](casf2016/runs/cognate_blind_e16_t1/), [`results/cognate_*`](casf2016/results/) | [`paper/main.tex`](../paper/main.tex), [`paper/numbers.tex`](../paper/numbers.tex) |
| **Figure 2A–B** (`fig:costpose`) | Pocket speed–accuracy Pareto & flexibility-stratified Top-1 pose recovery | [`casf2016/inputs/prep_timings.tsv`](casf2016/inputs/prep_timings.tsv) | [`paper/fig_costpose.py`](../paper/fig_costpose.py) | [`runs/cognate_pocket_e8_t1/`](casf2016/runs/cognate_pocket_e8_t1/), [`results/cognate_pocket_e8_t1.json`](casf2016/results/cognate_pocket_e8_t1.json) | [`paper/fig_costpose.pdf`](../paper/fig_costpose.pdf) |
| **Figure 2C** (`fig:costpose`) | Six-core blind grid-setup vs search breakdown across 57 cluster reps | [`casf2016/inputs/prep_meta.json`](casf2016/inputs/prep_meta.json) | [`paper/fig_costpose.py`](../paper/fig_costpose.py) | [`runs/rep57_blind_e16_t6/`](casf2016/runs/rep57_blind_e16_t6/), [`results/scaling_blind_e16.json`](casf2016/results/scaling_blind_e16.json) | [`paper/fig_costpose.pdf`](../paper/fig_costpose.pdf) |
| **Table 2** (`tab:screening`) | 57 × 285 CASF-2016 cross-docking screening (exact tie-averaged ROC-AUC, BEDROC$_{80.5}$, EF$_{1\%}$, runtime) | Official CASF-2016 ([`EXTERNAL.md`](casf2016/EXTERNAL.md)), [`casf2016/inputs/prep_timings.tsv`](casf2016/inputs/prep_timings.tsv) | [`run_casf2016.py`](casf2016/scripts/run_casf2016.py), [`eval_tieavg.py`](casf2016/scripts/eval_tieavg.py) | [`runs/screening_pocket_e8_t1/`](casf2016/runs/screening_pocket_e8_t1/), [`results/screening_pocket_e8_t1_paired.tsv`](casf2016/results/screening_pocket_e8_t1_paired.tsv), [`results/SCREENING_POST_ANALYSIS.md`](casf2016/results/SCREENING_POST_ANALYSIS.md) | [`paper/main.tex`](../paper/main.tex), [`paper/numbers.tex`](../paper/numbers.tex) |
| **Figure 3A–C** (`fig:screening`) | Cognate scoring $R$, cluster ranking $\rho$, raw & size-controlled screening, and paired $\Delta$ vs QuickVina 2.1 | [`casf2016/inputs/prep_timings.tsv`](casf2016/inputs/prep_timings.tsv) | [`eval_tieavg.py`](casf2016/scripts/eval_tieavg.py), [`paper/fig_screening.py`](../paper/fig_screening.py) | [`runs/cognate_pocket_e8_t1/`](casf2016/runs/cognate_pocket_e8_t1/), [`runs/screening_pocket_e8_t1/`](casf2016/runs/screening_pocket_e8_t1/), [`results/screening_pocket_e8_t1*`](casf2016/results/) | [`paper/fig_screening.pdf`](../paper/fig_screening.pdf) |
| **Figure 4A–B** (`fig:sessionresults`) | Live 1→5 device WebRTC pooling on PDB `3PTB` (`300` ChEMBL + ZINC compounds) | [`browser_p2p/inputs/3PTB.pdb`](browser_p2p/inputs/3PTB.pdb), [`zinc300.{sdf,smi}`](browser_p2p/inputs/) | [`run_phone5.mjs`](browser_p2p/scripts/run_phone5.mjs), [`paper/fig_sessionmerged.py`](../paper/fig_sessionmerged.py) | [`results/sweep300_20261205_*.log`](browser_p2p/results/), [`results/scores300_20261205_*_5.json`](browser_p2p/results/) | [`paper/fig_sessionmerged.pdf`](../paper/fig_sessionmerged.pdf) |
| **Supplementary Table S1** (`tab:sys_params`) | Technical parameters for engine builds, browser prep, peer rooms with local physical pose verification, and CASF-2016 benchmarks | Codebase & benchmark specs | [`paper/main.tex`](../paper/main.tex) | [`paper/main.tex`](../paper/main.tex) | [`paper/main.tex`](../paper/main.tex) |
| **Supplementary Figure S1** (`tab:ext_stats`) | Scoring $R$, cluster $\rho$, blind $\le 4$ Å, 57-family cluster bootstrap 95% CIs, 3-seed stability ($N=57$), and size-controlled screening | [`casf2016/inputs/`](casf2016/inputs/) | [`paper/fig_ext_stats.py`](../paper/fig_ext_stats.py), [`eval_casf2016.py`](casf2016/scripts/eval_casf2016.py), [`eval_tieavg.py`](casf2016/scripts/eval_tieavg.py), [`eval_qv21_gcc15_rep57.py`](casf2016/scripts/eval_qv21_gcc15_rep57.py) | [`results/cognate_*`](casf2016/results/), [`results/screening_pocket_e8_t1*`](casf2016/results/), [`results/SCREENING_POST_ANALYSIS.md`](casf2016/results/SCREENING_POST_ANALYSIS.md), [`multiseed_rep57_pocket_e8.tsv`](casf2016/results/multiseed_rep57_pocket_e8.tsv) | [`paper/fig_ext_stats.pdf`](../paper/fig_ext_stats.pdf) |
| **Supplementary Figure S2** (`tab:browser_val`) | 57-family browser Wasm & WebGPU parity and end-to-end browser preparation (`mol2` & SMILES) | Prepared + raw CASF-2016 57 reps | [`paper/fig_ext_browser.py`](../paper/fig_ext_browser.py), [`run_browser_wasm_rep57.mjs`](casf2016/scripts/run_browser_wasm_rep57.mjs), [`run_browser_webgpu_rep57.py`](casf2016/scripts/run_browser_webgpu_rep57.py) | [`browser_{wasm,webgpu,prep_e2e}_rep57_pocket_e8.tsv`](casf2016/results/) | [`paper/fig_ext_browser.pdf`](../paper/fig_ext_browser.pdf) |
| **Supplementary Table S2** (`tab:p2p_devices`) | 5-device hardware inventory, workload share, and post-prep / end-to-end sequential scaling on PDB `3PTB` | [`browser_p2p/inputs/3PTB.pdb`](browser_p2p/inputs/3PTB.pdb), [`zinc300.sdf`](browser_p2p/inputs/zinc300.sdf) | [`run_phone5.mjs`](browser_p2p/scripts/run_phone5.mjs) | [`sweep300_20261205_*.log`](browser_p2p/results/), [`scores300_20261205_*_5.json`](browser_p2p/results/) | [`paper/main.tex`](../paper/main.tex) |
| **Supplementary Note S1** | 57-family 1T vs 6T scaling (pocket & blind), toolchain isolation (`QVina_2.1` GCC 15 bit-parity), iso-compute early-stopping ablation (`exh=2,3` & `f`), & bit-exact `--batch --wide` self-test | Official CASF-2016 ([`EXTERNAL.md`](casf2016/EXTERNAL.md)); [`web/src/prep/__fixtures__/`](../web/src/prep/__fixtures__/) | [`run_casf2016.py`](casf2016/scripts/run_casf2016.py), [`eval_casf2016.py`](casf2016/scripts/eval_casf2016.py), [`eval_qv21_gcc15_rep57.py`](casf2016/scripts/eval_qv21_gcc15_rep57.py), [`eval_early_stop_rep57.py`](casf2016/scripts/eval_early_stop_rep57.py), [`engine/test_batch_wide.sh`](../engine/test_batch_wide.sh) | [`runs/rep57_*`](casf2016/runs/), [`results/scaling_*.json`](casf2016/results/), [`qv21_gcc15_rep57_pocket_e8.tsv`](casf2016/results/qv21_gcc15_rep57_pocket_e8.tsv), [`early_stop_ablation_rep57.tsv`](casf2016/results/early_stop_ablation_rep57.tsv) | [`paper/main.tex`](../paper/main.tex) |
| **Supplementary Note S3** | `propka.ts` vs PROPKA 3.5.1 (7,306 residues across 57 families), size-corrected rankings `N1`–`N7` (Eqs S7–S11), & local physical pose verification | Raw CASF-2016 57 reps; [`web/src/`](../web/src/), [`web/deploy/`](../web/deploy/) | [`eval_browser_propka_rep57.py`](casf2016/scripts/eval_browser_propka_rep57.py), `cd web && npx vitest run` | [`browser_propka_rep57.tsv`](casf2016/results/browser_propka_rep57.tsv), [`SECURITY.md`](../SECURITY.md) | [`paper/main.tex`](../paper/main.tex) |
| **Supplementary Note S4** | 300-compound `3PTB` live Quick/Standard/QV2.1 ranking correlation & deterministic seed-42 Wasm affinity parity | [`web/public/example-session.json`](../web/public/example-session.json) | [`run_3ptb_wasm_affinities.mjs`](browser_p2p/scripts/run_3ptb_wasm_affinities.mjs) | [`scores300_20261205_*_5.json`](browser_p2p/results/), [`scores300_3ptb_std_vs_quick_affinities.tsv`](browser_p2p/results/scores300_3ptb_std_vs_quick_affinities.tsv) | [`paper/main.tex`](../paper/main.tex) |

---

## Benchmark Suites

| Suite | Role Layout | Detailed Guide |
| :--- | :--- | :--- |
| **`casf2016/`** | `[INPUTS]` `inputs/` · `[SCRIPTS]` `scripts/` · `[RUNS]` `runs/` · `[RESULTS]` `results/` | [`benchmarks/casf2016/README.md`](casf2016/README.md) — 6-engine native C++ CASF-2016 tracks (`101,574` dockings) & 57-complex browser Wasm parity |
| **`browser_p2p/`** | `[INPUTS]` `inputs/` · `[SCRIPTS]` `scripts/` · `[RESULTS]` `results/` | [`benchmarks/browser_p2p/README.md`](browser_p2p/README.md) — live 1→5 device WebRTC pooling on `3PTB` & 300-compound Wasm affinity parity |

---

## End-to-End Paper Reproduction (Zero Complexity)

### 1. Offline Full-Paper Verification (Under 1 Minute, Zero External Downloads)

Recomputes exact tie-averaged Table 2 / Supplementary Figure S1 / paired CIs from archived raw runs, regenerates Figures 1–4 and Supplementary Figures S1–S2, compiles the 12-page manuscript PDF, and runs all 269 browser unit, physics, export, and security tests (plus 5 relay tests):

```bash
# A. Recompute exact tie-averaged Table 2, Supplementary Figure S1, paired CIs, and SCREENING_POST_ANALYSIS.md (< 3 s):
python3 benchmarks/casf2016/scripts/eval_tieavg.py

# B. Regenerate publication Figures 1–4 and Supplementary Figures S1–S2 from archived benchmark data:
python3 paper/fig_design.py
python3 paper/fig_costpose.py
python3 paper/fig_screening.py
python3 paper/fig_sessionmerged.py
python3 paper/fig_ext_browser.py
python3 paper/fig_ext_stats.py

# C. Compile the 12-page manuscript PDF (3 passes) and remove LaTeX intermediates:
(cd paper && pdflatex -interaction=nonstopmode main.tex >/dev/null && pdflatex -interaction=nonstopmode main.tex >/dev/null && pdflatex -interaction=nonstopmode main.tex >/dev/null && cp -f main.pdf VinaTogether_paper.pdf && rm -f main.aux main.log main.out main.pdf)

# D. Run all 269 browser unit, physics, export, and security tests plus 5 relay tests:
(cd web && npm ci && npx vitest run && pytest -q deploy/test_nostr_relay.py)
```

### 2. Browser WebAssembly Validation (Minutes)

```bash
# Paired 300-compound 3PTB browser Wasm Standard vs Quick affinity check (Supplementary Note S4; use --limit 3 for a ~70 s smoke test):
node benchmarks/browser_p2p/scripts/run_3ptb_wasm_affinities.mjs --limit 3 --out /tmp/smoke_3ptb.tsv

# 57-complex CASF-2016 browser Wasm f32-grid parity check (Supplementary Note S3; requires CASF-2016 prep below):
node benchmarks/casf2016/scripts/run_browser_wasm_rep57.mjs
```

### 3. Full Raw Native CASF-2016 & Live Multi-Device Campaigns

```bash
# Build native C++ engine and run the Supplementary Note S1 bit-exact batch self-test:
(cd engine && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j && ./test_batch_wide.sh ./build/qvina2)

# Prepare and run all 5 native CASF-2016 tracks (101,574 dockings; requires CASF-2016 per benchmarks/casf2016/EXTERNAL.md):
python3 benchmarks/casf2016/scripts/prep_casf2016.py --casf-dir /path/to/CASF-2016 --out-dir benchmarks/casf2016/inputs/prep --screening
bash benchmarks/casf2016/scripts/launch_local.sh start paper

# Run live 1-to-5 device WebRTC pooling sweep on PDB 3PTB (Figure 4; requires SSH hosts + mobile peer):
PRESET=normal REMOTE="desktop,workstation,cloud" WIN_REMOTE="desktop" \
  node benchmarks/browser_p2p/scripts/run_phone5.mjs https://vinatogether.192-52-42-129.sslip.io/
```
