# VinaTogether

**Zero-install collaborative molecular docking — pool laptops, desktops, and smartphones directly in the browser over one encrypted link.**

Mehmet Ali Öztürk ([E-mail](mailto:mehmet.oeztuerk@biologie.uni-freiburg.de) · [ORCID](https://orcid.org/0000-0002-0840-1402)) and Simon J. Elsässer ([E-mail](mailto:simon.elsasser@bio.uni-freiburg.de) · [ORCID](https://orcid.org/0000-0001-8724-4849))  
Institute for Biology II & Center for Integrative Biological Signalling Studies (CIBSS), University of Freiburg

[![Live Web App](https://img.shields.io/badge/Live%20Web%20App-Open%20VinaTogether-004a99?style=for-the-badge)](https://vinatogether.192-52-42-129.sslip.io/)
[![Paper PDF](https://img.shields.io/badge/Manuscript-PDF%20(12%20pp)-1a7f4b?style=for-the-badge)](paper/VinaTogether_paper.pdf)
[![Paper TeX](https://img.shields.io/badge/Source-.tex-4b5563?style=for-the-badge)](web/public/VinaTogether_paper.tex)
[![Security Brief](https://img.shields.io/badge/Security%20%26%20GDPR-IT%20%2F%20CISO%20Brief-00346d?style=for-the-badge)](SECURITY.md)
[![License](https://img.shields.io/badge/License-MIT%20%2F%20Apache--2.0%20%28%2B%20Third--Party%29-555555?style=for-the-badge)](LICENSE)

*Interim public instance above; permanent University of Freiburg address `https://vinatogether.cibss.uni-freiburg.de` pending campus DNS provisioning.*

---

## The Problem

Structure-based virtual screening helps researchers prioritise candidate ligands before wet-lab synthesis, yet widely used docking engines remain slow on a single computer and require command-line installation, external structure-preparation tools, or institutional clusters. Existing browser tools run on a single computer's CPU in one tab, leaving the collective GPU and CPU capacity of a laboratory's everyday laptops, desktops, and smartphones unused.

**VinaTogether** removes both walls in one open browser platform:

- **Pool everyday devices with zero install:** Share one encrypted link so colleagues or students contribute their laptops, desktops, and smartphones directly in the browser — no installation, no accounts, and no compute server.

- **Faster docking on standard hardware:** An accelerated core handles both targeted pocket and whole-protein searches, with an optional early-stopping preset for rapid library triage.

- **Complete, shareable, reviewable screens:** Detect binding sites, prepare proteins and ligands, inspect 3D hits, resume interrupted runs, and share portable session files for reproducibility or peer review — all inside one tab.

<p align="center"><img src="paper/fig_design.png" width="96%" alt="Figure 1. VinaTogether architecture"></p>

---

## Performance & Take-Home Summary

### 1. Native C++ Engine Benchmarks on CASF-2016 (`N = 285` complexes & `57 × 285` screening)

Evaluated head-to-head via the native C++ CLI on identical prepared inputs, boxes, and random seeds (16,245 cross-target pairs per engine).

| Engine | Best Use | Pocket Top-1 | Speed | Blind Top-1 | EF₁% | Flexible (10+) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **QuickVina 2.1** | Pocket baseline | **62.8%** | 1.00× | 23.2% | **8.05** | **35.6%** |
| **QuickVina-W** | Blind baseline | 61.1% | 0.57× | **29.1%** | 7.69 | 31.1% |
| **VT Standard** | Fast full pocket | 61.1% | 1.67× | 25.6% | 7.82 | 33.3% |
| **VT Wide** | Exact QV-W *(1.6× blind)* | 61.1% | 1.28× | **29.1%** | 7.69 | 31.1% |
| **VT Wide-Quick** | Balanced triage | 58.9% | 3.60× | 18.6% | 7.10 | 33.3% |
| **VT Quick** | Fastest triage | 55.4% | **4.40×** | 20.0% | 5.83 | 22.2% |

<sub>Published CASF-2016 baselines: Vina EF₁% = 7.70 (Su et al., 2019), 52.3% pocket Top-1 (Cai et al., 2024), 34–47% Vina / 35–44% QV-W single-chain homomer blind (Che & Zhang, 2025); SMINA 47.3%, QV2.1 35.8%, QV-W 35.5% (Lacour et al., 2026).</sub>

### 2. Live 5-Device Browser Pooling (`N = 300` ChEMBL + ZINC, PDB 3PTB)

| Preset | 1 Laptop | 5 Devices | Pool Speedup | End-to-End | Ranking Agreement |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **VT Standard** | 5.6 min *(336 s)* | **1.3 min** *(78 s)* | **4.3×** | 4.0× *(86 s)* | ρ = 0.939 vs QV 2.1 |
| **VT Quick** | 1.7 min *(100 s)* | **34 s** | **2.9×** *(9.9× vs 1-dev Std)* | 8.4× *(41 s)* | ρ = 0.951 · 5/5 top-5 |

All **300/300** compounds finished with zero pose rejections across desktop, cloud, and mobile browsers. In separate 57-family CASF-2016 checks, the browser WebAssembly and WebGPU backends matched native desktop docking accuracy (Extended Figure E1).

---

## Key Figures

> *Tip: click any figure on GitHub to inspect it at full resolution.*

### Flexibility-scaled early stopping & six-core blind grid scaling

Early stopping speeds up known-pocket docking **3.6–4.4×** while preserving flexible-ligand recovery in Wide-Quick, and parallel grid setup lifts six-core blind scaling close to **90%** efficiency.

<p align="center"><img src="paper/fig_costpose.png" width="96%" alt="Figure 2. Runtime vs accuracy, flexibility strata, and six-core blind grid scaling"></p>

### Cross-docking virtual screening across 57 protein families (16,245 pairs per engine)

Full-budget modes preserve QuickVina 2.1 and QuickVina-W hit rankings at **1.7–2.2×** their speed, while **Wide-Quick** accelerates screening nearly **4×** with only a slight dip in overall AUC (exact CIs shown in panel C and Extended Figure E2).

<p align="center"><img src="paper/fig_screening.png" width="96%" alt="Figure 3. CASF-2016 scoring, ranking, and cross-docking enrichment"></p>

### Live heterogeneous 5-device browser pooling

Adding a desktop PC, Linux workstation, cloud VM, and smartphone to the host laptop over one WebRTC room link compresses a 300-compound screen **4.3×** in Standard mode and **2.9×** in Quick mode without stragglers.

<p align="center"><img src="paper/fig_sessionmerged.png" width="92%" alt="Figure 4. Live 1-to-5 device browser pooling"></p>

---

## Extended Figures (Supplementary Information)

Complex benchmark tables are shown as data-verified vector figures (original Extended Tables E2–E3 remain revertible via `\useSIFiguresfalse` in `paper/main.tex` or git tag [`si-tables-v1`](https://github.com/oeztuerkmehmetali-del/vinatogether/tree/si-tables-v1)). **Extended Table E1** (technical parameters) and **Extended Table E2** (5-device pooling) stay compact tables in the PDF.

<p align="center"><img src="paper/fig_ext_browser.png" width="96%" alt="Extended Figure E1. Browser backend and prep validation (N = 57)"></p>
<p align="center"><sub><b>Extended Figure E1.</b> Browser docking backends and end-to-end preparation redocking across 57 CASF-2016 families.</sub></p>

<p align="center"><img src="paper/fig_ext_stats.png" width="96%" alt="Extended Figure E2. Extended CASF-2016 statistics and three-seed stability"></p>
<p align="center"><sub><b>Extended Figure E2.</b> Three-seed stability, blind recovery ≤ 4 Å, McNemar tests, size-controlled screening, and paired 95% CIs.</sub></p>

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

> **Two builds, same algorithm:** `engine/` builds the full native C++ desktop CLI (`AVX2`, `Boost.Thread`, filesystem I/O); `web/wasm/vendor/lib/` is its intentionally trimmed Emscripten/WebAssembly snapshot (`f32` grids, `f64` bookkeeping, exact rescoring; see [`web/wasm/README.md`](web/wasm/README.md)). Both implement identical Vina scoring, Quick early stopping, and Wide octree search.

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
npx vitest run          # Runs all 265 unit, physics, export, and zero-trust security tests
npm run build           # Produces static production bundle in web/dist/
npm run preview         # Local COOP/COEP preview server
```

---

## Reproduce Benchmarks, Figures & Paper PDF

Every figure, table, and Extended Methods check in the manuscript is mapped directly to its exact inputs, scripts, raw runs, and results in **[`benchmarks/README.md`](benchmarks/README.md)**:

| Paper Display | Script | Archived Data |
| :--- | :--- | :--- |
| **Figure 1** · Architecture | [`fig_design.py`](paper/fig_design.py) | [`fig_design.js`](paper/schematics/figure/fig_design.js) |
| **Table 1 & Fig. 2** · Poses & 6-core | [`fig_costpose.py`](paper/fig_costpose.py) | [`casf2016/`](benchmarks/casf2016/README.md) |
| **Table 2 & Fig. 3** · 57 × 285 screen | [`eval_tieavg.py`](benchmarks/casf2016/scripts/eval_tieavg.py) · [`fig_screening.py`](paper/fig_screening.py) | [`screening_pocket_e8_t1/`](benchmarks/casf2016/runs/screening_pocket_e8_t1/) |
| **Fig. 4 & Table E2** · 5-device pool | [`run_phone5.mjs`](benchmarks/browser_p2p/scripts/run_phone5.mjs) · [`fig_sessionmerged.py`](paper/fig_sessionmerged.py) | [`browser_p2p/`](benchmarks/browser_p2p/README.md) |
| **Extended Fig. E1** · Browser parity | [`fig_ext_browser.py`](paper/fig_ext_browser.py) | [`casf2016/results/`](benchmarks/casf2016/results/) |
| **Extended Fig. E2** · Stats & 3-seed | [`fig_ext_stats.py`](paper/fig_ext_stats.py) | [`casf2016/results/`](benchmarks/casf2016/results/) |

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

All structure preparation and molecular docking run inside the browser's hardware-isolated WebAssembly/WebGPU sandbox; no receptor, ligand, or pose data are uploaded to our web server. Shared multi-device sessions require explicit user consent before opening network connections, use our self-hosted zero-retention signaling relay on bwCloud (University of Freiburg) with ephemeral in-memory room identities (`identity: 'none'`), authenticate peer results with ephemeral **ECDSA P-256** signatures, and physically re-evaluate every incoming 3D pose locally (`< 0.1 ms/pose`; `~0.7–1.1 ms` per 9-mode ligand with signature verification) before accepting it. See [`SECURITY.md`](SECURITY.md) for the full University IT, CISO, and GDPR architecture brief.

## License

- **Native C++ & Wasm docking engine (`engine/`, `wd-*.wasm`):** Apache-2.0 ([`engine/LICENSE`](engine/LICENSE)), derived from AutoDock Vina, QuickVina 2, QuickVina-W, and `scip-qvina` (contains zero AutoDock 4 or Scripps MGLTools / AutoDockTools code).
- **First-party browser app (`web/src/`), WebGPU/WebGL2 engines, clean-room TypeScript receptor pKa module, benchmarks, and paper scripts:** MIT ([`LICENSE`](LICENSE)).
- **Bundled third-party standalone Wasm modules & datasets carry distinct upstream terms:** `Open Babel` (`obabel.wasm`) is **GPL-2.0-only** (with `Eigen 3.4.0` headers under **MPL-2.0**; strong copyleft applies if redistributing or embedding a bundle containing `obabel.wasm`), `RDKit` (`rdkit_etkdg.wasm`, lazy-loaded on SMILES/2D inputs, including `RingDecomposerLib`) is **BSD-3-Clause**, `reduce` is **Apache-2.0 + UC Regents notice**, `fpocket` is **MIT + Qhull + UIUC VMD plugin headers**, `3Dmol.js` is **BSD-3-Clause** (bundling MIT/Zlib sub-packages), and the built-in 300-compound ChEMBL demo set (`example-session.json`, `zinc300`) is **CC BY-SA 3.0** (ShareAlike). See [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md) for complete notices, commercial/redistribution boundaries, and corresponding GPL-2.0 source downloads.

## Funding & Acknowledgements

This work was supported by the **Claude AI for Science program (Anthropic)** and the **Google Antigravity for Science program (Google)**. S.J.E. was supported by **Carl-Zeiss-Stiftung, Germany**. We acknowledge support by the state of Baden-Württemberg through **bwHPC** and **bwCloud** (project `fr-03760a70`) for hosting the public VinaTogether server.
