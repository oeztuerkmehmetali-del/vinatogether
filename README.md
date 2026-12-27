# VinaTogether

**Fast molecular docking in the browser by sharing the compute of many devices**

Mehmet Ali Öztürk ([ORCID 0000-0002-0840-1402](https://orcid.org/0000-0002-0840-1402)) and Simon J. Elsässer ([ORCID 0000-0001-8724-4849](https://orcid.org/0000-0001-8724-4849))
Institute for Biology & Center for Integrative Biological Signalling Studies (CIBSS), University of Freiburg

[![Live Web App](https://img.shields.io/badge/Live%20Web%20App-Open%20VinaTogether-004a99?style=for-the-badge)](https://vinatogether.192-52-42-129.sslip.io/)
[![Paper PDF](https://img.shields.io/badge/Manuscript-PDF%20(12%20pp)-1a7f4b?style=for-the-badge)](paper/VinaTogether_paper.pdf)
[![Paper TeX](https://img.shields.io/badge/Source-.tex-4b5563?style=for-the-badge)](web/public/VinaTogether_paper.tex)
[![Security Brief](https://img.shields.io/badge/Security%20%26%20GDPR-IT%20%2F%20CISO%20Brief-00346d?style=for-the-badge)](SECURITY.md)
[![License](https://img.shields.io/badge/License-MIT%20%2F%20Apache--2.0%20%28%2B%20Third--Party%29-555555?style=for-the-badge)](LICENSE)

*Interim public instance above; permanent University of Freiburg address `https://vinatogether.cibss.uni-freiburg.de` pending campus DNS provisioning.*

---

## The Problem

Structure-based virtual screening helps researchers prioritise candidate ligands before wet-lab synthesis, yet widely used docking engines remain slow on a single computer and require command-line installation, external structure-preparation tools, or institutional clusters. Existing browser tools run slowly on a single CPU thread in one tab, leaving the collective GPU and CPU capacity of a laboratory's everyday laptops, desktops, and smartphones unused.

**VinaTogether** solves both bottlenecks in one open platform:
- **Accelerated unified engine:** A refactored C++ and WebAssembly docking core uniting QuickVina 2 pocket search, QuickVina-W whole-protein blind search, row-parallel multicore grid setup, and flexibility-scaled early stopping, complemented by WebGPU pocket shaders in the browser.
- **Zero-install collaborative browser app:** Prepares receptors (PROPKA 3-inspired pKa + `reduce.wasm`) and ligands (`obabel.wasm` + lazy-loaded RDKit ETKDGv3/MMFF94s multi-pucker `rdkit_etkdg.wasm` on SMILES/2D inputs) at a user-selectable pH (default `7.4`), detects pockets (`fpocket.wasm`), and pools laptops, desktops, and smartphones over one encrypted WebRTC link with zero compute server.
- **Reproducible sharing & peer review:** Verifies shared-room inputs with **SHA-256**, physically rescores every returned pose locally (`< 0.3 ms`), autosaves progress, and exports portable `.json` session files (plus `.csv` and PyMOL `.p1m`) so interrupted screens resume anywhere and completed runs can be reopened for sharing or peer review.

![Figure 1. VinaTogether architecture: zero-install browser pooling and unified accelerated docking core.](paper/fig_design.png)

---

## Performance & Take-Home Summary

### 1. Native C++ Engine Benchmarks on CASF-2016 (`N = 285` crystal complexes & `57 × 285` screening)

Each engine was evaluated head-to-head via the native C++ CLI on identical prepared CASF-2016 inputs, boxes, and random seeds (16,245 cross-target screening pairs per engine).

| Engine | Pocket Top-1 (≤ 2 Å) | Pocket Speed | Blind Top-1 (≤ 2 Å) | Screening EF₁% (tie-avg.) | Flexible (10+ bonds, *n*=45) | Take-home |
|---|---:|---:|---:|---:|---:|---|
| **QuickVina 2.1** (baseline) | **62.8%** | 1.00× | 23.2% | **8.05** | **35.6%** | Reference pocket baseline |
| **QuickVina-W** (baseline) | 61.1% | 0.57× | **29.1%** | 7.69 | 31.1% | Reference blind baseline |
| **VinaTogether Standard** (ours) | 61.1% | 1.67× | 25.6% | 7.82 | 33.3% | Full-budget pocket search at 1.67–1.73× speed |
| **VinaTogether Wide** (ours) | 61.1% | 1.28× | **29.1%** | 7.69 | 31.1% | Single-thread bit-for-bit QuickVina-W parity at **1.60×** on blind boxes (1.62× median; QVW's intended use) and **2.26×** on known pockets (1.79× median) on the same GCC 15 toolchain |
| **VinaTogether Wide-Quick** (ours) | 58.9% | 3.60× | 18.6% | 7.10 | 33.3% | Rapid pocket triage (3.60–3.89× faster) with modest accuracy trade-off (−3.9 pp Top-1, −1.39 pp AUC) |
| **VinaTogether Quick** (ours) | 55.4% | **4.40×** | 20.0% | 5.83 | 22.2% | Maximum throughput (4.40–4.52×) trading higher accuracy loss for peak speed |

*External published CASF-2016 baselines:* Official AutoDock Vina ensemble-rescoring `EF₁% = 7.70` (Su et al., 2019), `52.3%` pocket Top-1 (Cai et al., 2024, RDKit 3D), `34–47%` blind Top-1 (Che & Zhang, 2025, homomer-stripped chains, `+2 Å` box, exh 8 & 64); SMINA `47.3%`, QuickVina 2 `35.8%`, QuickVina-W `35.5%` (Lacour et al., 2026, single SMILES-rebuilt conformers).

### 2. VinaTogether Live 5-Device Browser Pooling (`N = 300` ChEMBL + ZINC compounds on PDB 3PTB)

| VinaTogether Mode | 1 Device (Laptop, post-prep / total) | 5 Devices (4 PCs + Phone, post-prep / total) | Multi-Device Speed-up | Quick vs Standard Parity | Top-Hit Consistency |
|---|---:|---:|---:|---:|---|
| **VinaTogether Standard** (ours) | 336 s / 345 s | **78 s / 86 s** | **4.3×** (4.0× end-to-end) | ref. (Standard) | Top-5 led by `CHEMBL354419` |
| **VinaTogether Quick** (ours) | 100 s / 107 s | **34 s / 41 s** | **2.9×** (2.6× end-to-end; 9.9× / 8.4× vs 1-device Standard) | **ρ = 0.951** vs Standard | Identical top-5 set (`5/5`, `CHEMBL354419` #1) |

All **300/300** compounds prepared cleanly at pH 7.4 across x86 CPU, WebGPU, and mobile ARM peers with **0 pose verification rejections**. Separately, compiling the engine to browser WebAssembly on single-precision (`f32`) grids matched native double-precision C++ across all 57 official CASF-2016 cluster representatives (`benchmarks/casf2016/results/browser_wasm_rep57_pocket_e8.tsv`: Standard Top-1 `64.9%` vs `63.2%`, identical `73.7%` Top-3 and `1.05 Å` median RMSD, affinity Pearson `R = 0.971`).

---

## Key Figures

> *Tip: click any figure on GitHub to inspect it at full resolution.*

### Flexibility-scaled early stopping & six-core blind grid scaling

Scaling stagnation patience to 20% of each ligand's degree-of-freedom budget accelerates known-pocket docking **3.6–4.4×** with a measurable speed–accuracy trade-off (−3.9 pp pocket Top-1 in **Wide-Quick**, −7.4 pp in **Quick**; on 10+ rotatable bonds, *n*=45, Wide-Quick recovered 15/45 vs 10/45 for Quick). Combining single-thread spatial neighbour-list refactoring (2.3×, 3.32 s → 1.42 s) with row-parallel Boost.Thread grid construction (4.0× across 6 cores to 0.35 s) cuts six-core blind grid setup **8.5×** relative to six-thread QuickVina 2.1 (3.02 s → 0.35 s), lifting end-to-end six-core parallel efficiency to **89.5%**.

![Figure 2. Runtime vs pose accuracy, flexible-ligand recovery, and six-core blind grid scaling.](paper/fig_costpose.png)

### Cross-docking virtual screening across 57 protein families (16,245 pairs per engine)

**VinaTogether Standard** runs 1.73× faster than QuickVina 2.1 (tie-averaged `EF₁%` 7.82 vs 8.05, `−0.23 [−1.41, +0.91]`; `ΔROC-AUC −0.95 [−1.96, −0.08]`), **VinaTogether Wide** reproduces QuickVina-W identically in single-threaded runs at 2.24× its speed (`EF₁%` 7.69), and **Wide-Quick** accelerates screening **3.89×** while trading modest full-list discrimination (`ΔROC-AUC −1.39 [−2.77, −0.25]`, tie-averaged `ΔEF₁% −0.96 [−2.83, +0.42]`).

![Figure 3. CASF-2016 scoring, cluster ranking, and 57-target forward screening enrichment.](paper/fig_screening.png)

### Live heterogeneous 5-device browser pooling

Adding a desktop PC, Linux workstation, cloud VM, and smartphone to the host laptop over one WebRTC room link compresses a 300-compound screen **4.3×** in Standard mode and **2.9×** in Quick mode without stragglers.

![Figure 4. Live 1-to-5 device browser pooling across laptop, desktop, workstation, cloud VM, and smartphone.](paper/fig_sessionmerged.png)

---

## Extended Figures (Supplementary Information)

Complex benchmark tables are presented as data-verified vector figures in the manuscript (original Extended Tables E2–E3 remain revertible via `\useSIFiguresfalse` in `paper/main.tex` or git tag [`si-tables-v1`](https://github.com/oeztuerkmehmetali-del/vinatogether/tree/si-tables-v1)). **Extended Table E1** (technical parameters & protocol) and **Extended Table E2** (5-device pooling breakdown) remain compact tables in the PDF.

### Extended Figure E1 — Browser backend & in-browser preparation validation (`N = 57`)

![Extended Figure E1. Browser docking backends and end-to-end preparation redocking across 57 CASF-2016 families.](paper/fig_ext_browser.png)

### Extended Figure E2 — Extended CASF-2016 statistics & three-seed stability

![Extended Figure E2. Three-seed stability, blind recovery ≤ 4 Å, McNemar tests, size-controlled screening, and paired 95% CIs.](paper/fig_ext_stats.png)

---

## Repository Layout

```
vinatogether/
  README.md                       Landing page, performance tables, build & reproduction guide
  SECURITY.md                     University IT, CISO & GDPR security/privacy architecture brief
  engine/                         Native C++ docking engine (scip-qvina perf-0.10)
  web/                            Zero-install browser app (WebGPU, WebGL2, Wasm, WebRTC P2P, unit + security tests)
    public/example-session.json   Completed 3PTB trypsin example session (300 ChEMBL/ZINC docked ligands, 9 modes)
    public/VinaTogether_paper.pdf Compiled 12-page manuscript PDF linked directly in the browser UI
    public/VinaTogether_paper.tex Self-contained LaTeX source linked directly in the browser UI
    deploy/bwcloud-user-data.yaml Hardened production nginx + UFW + systemd configuration (COOP/COEP/CORP/CSP)
    deploy/nostr-relay.py         Zero-retention institutional WebRTC signaling relay (ephemeral kinds 20000-29999)
  benchmarks/
    README.md                     Top-level benchmark index & quick offline verification commands
    casf2016/                     [INPUTS] inputs/ · [SCRIPTS] scripts/ · [RUNS] runs/ · [RESULTS] results/ (101,574 dockings + 57-complex Wasm parity)
    browser_p2p/                  [INPUTS] inputs/ · [SCRIPTS] scripts/ · [RESULTS] results/ (live 1→5 device sweep + 300-ligand Wasm affinities)
  paper/
    README.md                     Manuscript & figure regeneration guide
    main.tex, numbers.tex         [SOURCE] LaTeX manuscript & measured benchmark macros (with \useSIFigures toggle)
    fig_*.py, schematics/         [SCRIPTS] Figure generators & vector schematic sources (Figs 1–4 & E1–E2)
    fig_*.{svg,pdf,png}           [OUTPUT] Publication-ready figures
    VinaTogether_paper.pdf        [OUTPUT] Compiled 12-page manuscript PDF (7 pp main + refs, 5 pp Extended Methods)
```

---

## Build & Run the Tools

### 1. Native C++ Docking Engine (`engine/`)

Requires CMake ≥ 3.16, GCC 12+ / Clang 15+, and Boost (`program_options`, `system`, `filesystem`, `thread`).

```bash
cd engine
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/qvina2 --help
```

### 2. Browser Web Application (`web/`)

Requires Node.js ≥ 20 and npm.

```bash
cd web
npm install
npx vitest run          # Runs all 262 unit, physics, export, and zero-trust security tests
npm run build           # Produces static production bundle in web/dist/
npm run preview         # Local COOP/COEP preview server
```

---

## Reproduce Benchmarks, Figures & Paper PDF

Every figure, table, and Extended Methods check in the manuscript is mapped directly to its exact inputs, scripts, raw runs, and results in **[`benchmarks/README.md`](benchmarks/README.md)**:

| Paper Target | Benchmark / Script | Archived Data |
| :--- | :--- | :--- |
| **Figure 1** (architecture) | [`paper/fig_design.py`](paper/fig_design.py) | [`paper/schematics/figure/fig_design.js`](paper/schematics/figure/fig_design.js) |
| **Table 1 & Figure 2** (285-complex pocket/blind & 6T blind grid) | [`benchmarks/casf2016/README.md`](benchmarks/casf2016/README.md), [`paper/fig_costpose.py`](paper/fig_costpose.py) | `benchmarks/casf2016/runs/cognate_*`, `runs/rep57_blind_e16_t6/`, `results/scaling_blind_e16.json` |
| **Table 2 & Figure 3** (57 × 285 tie-averaged screening) | [`benchmarks/casf2016/scripts/eval_tieavg.py`](benchmarks/casf2016/scripts/eval_tieavg.py), [`paper/fig_screening.py`](paper/fig_screening.py) | `benchmarks/casf2016/runs/screening_pocket_e8_t1/`, `results/screening_pocket_e8_t1*` |
| **Figure 4** (live 1→5 device 3PTB browser pooling) | [`benchmarks/browser_p2p/scripts/run_phone5.mjs`](benchmarks/browser_p2p/scripts/run_phone5.mjs), [`paper/fig_sessionmerged.py`](paper/fig_sessionmerged.py) | `benchmarks/browser_p2p/results/sweep300_20261205_*.log`, `scores300_20261205_*_5.json` |
| **Extended Figure E2 & Methods E1, E3** (extended CASF stats, McNemar tests, 3-seed stability, 6-core scaling & compiler/fork controls) | [`paper/fig_ext_stats.py`](paper/fig_ext_stats.py), [`eval_casf2016.py`](benchmarks/casf2016/scripts/eval_casf2016.py), [`eval_tieavg.py`](benchmarks/casf2016/scripts/eval_tieavg.py), [`eval_qv21_gcc15_rep57.py`](benchmarks/casf2016/scripts/eval_qv21_gcc15_rep57.py) | `benchmarks/casf2016/runs/rep57_*`, `results/scaling_*.json`, `results/SCREENING_POST_ANALYSIS.md`, `qv21_gcc15_rep57_pocket_e8.tsv`, `scip_qvina_gcc15_rep57_pocket_e8.tsv`, `multiseed_rep57_pocket_e8.tsv` |
| **Extended Figure E1, Tables E1–E2 & Methods E2, E4** (browser Wasm/WebGPU/prep parity, `propka.ts`, security spec, 5-device & 3PTB parity) | [`paper/fig_ext_browser.py`](paper/fig_ext_browser.py), [`run_browser_webgpu_rep57.py`](benchmarks/casf2016/scripts/run_browser_webgpu_rep57.py), [`eval_browser_propka_rep57.py`](benchmarks/casf2016/scripts/eval_browser_propka_rep57.py), [`run_browser_wasm_rep57.mjs`](benchmarks/casf2016/scripts/run_browser_wasm_rep57.mjs), [`run_3ptb_wasm_affinities.mjs`](benchmarks/browser_p2p/scripts/run_3ptb_wasm_affinities.mjs) | `browser_{wasm,webgpu,prep_e2e}_rep57_pocket_e8.tsv`, `browser_propka_rep57.tsv`, `scores300_20261205_*_5.json`, `scores300_3ptb_std_vs_quick_affinities.tsv` |

### Reproduce the full paper offline (under 1 minute, zero external downloads)

```bash
# 1. Recompute exact tie-averaged Table 2, Extended Figure E2, paired CIs, and SCREENING_POST_ANALYSIS.md (< 3 s):
python3 benchmarks/casf2016/scripts/eval_tieavg.py

# 2. Regenerate publication Figures 1–4 and Extended Figures E1–E2 directly from archived benchmark data:
python3 paper/fig_design.py && python3 paper/fig_costpose.py && python3 paper/fig_screening.py && python3 paper/fig_sessionmerged.py && python3 paper/fig_ext_browser.py && python3 paper/fig_ext_stats.py

# 3. Compile the 12-page manuscript PDF (3 passes) and mirror to web/public/:
(cd paper && pdflatex -interaction=nonstopmode main.tex >/dev/null && pdflatex -interaction=nonstopmode main.tex >/dev/null && pdflatex -interaction=nonstopmode main.tex >/dev/null && cp -f main.pdf VinaTogether_paper.pdf && cp -f main.pdf ../web/public/VinaTogether_paper.pdf && rm -f main.aux main.log main.out main.pdf)
```

### Re-run full raw CASF-2016 & browser Wasm benchmarks

See [`benchmarks/README.md`](benchmarks/README.md), [`benchmarks/casf2016/README.md`](benchmarks/casf2016/README.md), and [`benchmarks/browser_p2p/README.md`](benchmarks/browser_p2p/README.md) for hardware provenance and complete step-by-step commands. Quick Wasm smoke check and full raw CASF-2016 run (after fetching CASF-2016 per [`benchmarks/casf2016/EXTERNAL.md`](benchmarks/casf2016/EXTERNAL.md) and building `engine/build/qvina2`):

```bash
# 3PTB browser Wasm Standard vs Quick affinity check (Extended Methods E4; --limit 3 smoke test):
node benchmarks/browser_p2p/scripts/run_3ptb_wasm_affinities.mjs --limit 3 --out /tmp/smoke_3ptb.tsv

# Full 5-track native CASF-2016 campaign (101,574 dockings) + 57-complex browser Wasm parity:
cd benchmarks/casf2016
python3 scripts/prep_casf2016.py --casf-dir /path/to/CASF-2016 --out-dir inputs/prep --screening
bash scripts/launch_local.sh start paper
node scripts/run_browser_wasm_rep57.mjs
```

---

## Security, Privacy & Institutional Hosting

All structure preparation and molecular docking run inside the browser's hardware-isolated WebAssembly/WebGPU sandbox; no receptor, ligand, or pose data are uploaded to our web server. Shared multi-device sessions require explicit user consent before opening network connections, use our self-hosted zero-retention signaling relay on bwCloud (University of Freiburg) with ephemeral in-memory room identities (`identity: 'none'`), authenticate peer results with ephemeral **ECDSA P-256** signatures, and physically re-evaluate every incoming 3D pose locally (`< 0.3 ms`) before accepting it. See [`SECURITY.md`](SECURITY.md) for the full University IT, CISO, and GDPR architecture brief.

## License

- **Native C++ & Wasm docking engine (`engine/`, `wd-*.wasm`):** Apache-2.0 ([`engine/LICENSE`](engine/LICENSE)), derived from AutoDock Vina, QuickVina 2, QuickVina-W, and `scip-qvina` (contains zero AutoDock 4 or Scripps MGLTools / AutoDockTools code).
- **First-party browser app (`web/src/`), WebGPU/WebGL2 engines, clean-room TypeScript receptor pKa module, benchmarks, and paper scripts:** MIT ([`LICENSE`](LICENSE)).
- **Bundled third-party standalone Wasm modules & datasets carry distinct upstream terms:** `Open Babel` (`obabel.wasm`) is **GPL-2.0-only** (with `Eigen 3.4.0` headers under **MPL-2.0**; strong copyleft applies if redistributing or embedding a bundle containing `obabel.wasm`), `RDKit` (`rdkit_etkdg.wasm`, lazy-loaded on SMILES/2D inputs, including `RingDecomposerLib`) is **BSD-3-Clause**, `reduce` is **Apache-2.0 + UC Regents notice**, `fpocket` is **MIT + Qhull + UIUC VMD plugin headers**, `3Dmol.js` is **BSD-3-Clause** (bundling MIT/Zlib sub-packages), and the built-in 300-compound ChEMBL demo set (`example-session.json`, `zinc300`) is **CC BY-SA 3.0** (ShareAlike). See [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md) for complete notices, commercial/redistribution boundaries, and corresponding GPL-2.0 source downloads.

## Funding & Acknowledgements

This work was supported by the **Claude AI for Science program (Anthropic)** and the **Google Antigravity for Science program (Google)**. S.J.E. was supported by **Carl-Zeiss-Stiftung, Germany**. We acknowledge support by the state of Baden-Württemberg through **bwHPC** and **bwCloud** (project `fr-03760a70`) for hosting the public VinaTogether server.
