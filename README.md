# VinaTogether: Fast Molecular Docking in the Browser by Sharing the Compute of Many Devices

Mehmet Ali Öztürk ([ORCID 0000-0002-0840-1402](https://orcid.org/0000-0002-0840-1402)) and Simon J. Elsässer ([ORCID 0000-0001-8724-4849](https://orcid.org/0000-0001-8724-4849)).
**Live web app:** [https://192-52-42-129.sslip.io/vinatogether/](https://192-52-42-129.sslip.io/vinatogether/) · **Paper:** [`paper/VinaTogether_paper.pdf`](paper/VinaTogether_paper.pdf).

This repository holds the complete native C++ docking engine, zero-install WebAssembly/WebGPU browser application, CASF-2016 and multi-device P2P benchmark suites, figure scripts, and LaTeX manuscript.

## The problem

Structure-based virtual screening helps researchers prioritise candidate ligands before wet-lab synthesis, yet widely used docking tools remain slow on a single computer and require command-line installation, external structure-preparation utilities, or institutional clusters. Existing browser tools run slowly on a single CPU thread in one tab, leaving the collective GPU and CPU capacity of a laboratory's everyday laptops, desktops, and smartphones unused.

VinaTogether addresses both bottlenecks in one open platform: an overhead-free C++/WebAssembly/WebGPU docking core supporting both pocket and whole-protein search modes, paired with serverless WebRTC browser sessions where colleagues join via a single URL or QR code and every returned peer pose is physically re-scored in real time.

<p align="center"><img src="paper/fig_design.png" alt="Figure 1. VinaTogether architecture: zero-install browser pooling and unified accelerated docking core." width="95%"></p>

## What we found

Engine acceleration and peer-to-peer multi-device pooling act orthogonally and multiply in practice.

| Benchmark Track | Measure | QuickVina 2.1 | QuickVina-W | VinaTogether | Take-home |
|---|---|---|---|---|---|
| **1. Known Pocket** (`N = 285`) | Top-1 ≤ 2 Å / Speed | **62.8%** (1.00×) | 61.1% (0.57×) | **61.1%** Standard (1.67×)<br>58.9% Wide-Quick (**3.60×**)<br>55.4% Quick (**4.40×**) | 1.7× faster at full budget; Wide-Quick reaches 3.6× while preserving 10+ bond flexible ligands (**33.3%** vs 35.6%) |
| **2. Whole-Protein Blind** (`N = 285`) | Top-1 ≤ 2 Å / Speed | 23.2% (1.00×) | **29.1%** (1.06×) | **29.1%** Wide (**1.70×**)<br>25.6% Standard (1.73×) | Bit-for-bit identical to QuickVina-W at 1.7× faster than QV2.1 (>2× faster than QV-W on pockets) |
| **3. Six-Core Blind Scaling** (`N = 57`) | Grid Setup / 6T Efficiency | 3.02 s (69.3%) | 2.75 s (70.0%) | **0.35 s** (**89.5%**) | Row-parallel Boost.Thread grid construction cuts grid setup 8.6×; run blind campaigns 1 thread/ligand for best octree accuracy |
| **4. Forward Screening** (`57 × 285`) | Top-1% EF$_{1\%}$ / Speed | 7.89 (1.00×) | **8.19** (0.62×) | 7.94 Standard (1.73×)<br>**8.19** Wide (1.40×)<br>7.37 Wide-Quick (**3.89×**) | Matches published bare AutoDock Vina (`EF1% = 7.70`, Su et al. 2019); Wide-Quick matches QV2.1 within 95% bootstrap CI and leads size-controlled `EF1%,SC` (**8.23**) |
| **5. Live 5-Device Browser** (`N = 300`) | 1→5 Devices Wall Time | — | — | Standard: **336 s → 78 s (4.3×)**<br>Quick: **100 s → 34 s (2.9×)** | 300/300 compounds prepared at pH 7.4 and physically verified (0 rejections); Quick vs Standard Spearman **ρ = 0.951**, identical top-5 hits |

*Published CASF-2016 de novo docking reference baselines (external protocols):* AutoDock Vina `52.3%` pocket Top-1 (Cai et al. 2024, RDKit 3D), `34–47%` blind Top-1 (Che & Zhang 2025, monomer chains, exh 8–64), `EF1% = 7.70` (Su et al. 2019); SMINA `47.3%`, QuickVina 2.1 `35.8%`, QuickVina-W `35.5%` (Lacour et al. 2026, single SMILES-rebuilt conformers via Gypsum-DL). Full preparation analysis is in [`paper/VinaTogether_paper.pdf`](paper/VinaTogether_paper.pdf).

### 1. Flexibility-scaled early stopping & multi-core grid parallelisation

Scaling stagnation patience to 20% of each ligand's degree-of-freedom step budget accelerates known-pocket docking 3.6–4.4×, while pairing global-octree memory with DOF patience in **Wide-Quick** protects highly flexible ligands (10+ rotatable bonds). Row-parallel grid setup cuts six-core blind grid construction 8.6× (3.02 s → 0.35 s).

<p align="center"><img src="paper/fig_costpose.png" alt="Figure 2. Runtime vs pose accuracy, flexible-ligand recovery, and six-core blind grid scaling." width="100%"></p>

### 2. Virtual screening across 57 protein families

Across all 16,245 cross-target pairs of CASF-2016, **VinaTogether Standard** matches QuickVina 2.1 early hit enrichment in 1.73× less time, **VinaTogether Wide** reproduces QuickVina-W identically at 2.24× its speed, and **Wide-Quick** runs 3.89× faster than QuickVina 2.1 with paired differences statistically indistinguishable across 5,000 cluster bootstrap resamples.

<p align="center"><img src="paper/fig_screening.png" alt="Figure 3. CASF-2016 scoring, cluster ranking, and 57-target forward screening enrichment." width="100%"></p>

### 3. Live heterogeneous 5-device browser pooling

Pooling a host laptop, desktop PC, Linux workstation, cloud VM, and smartphone over a single WebRTC room link compressed a 300-compound ChEMBL + ZINC screen on trypsin (PDB 3PTB) 4.3× in Standard mode (5.6 min → 78 s) and 2.9× in Quick mode (100 s → 34 s), with zero pose verification rejections.

<p align="center"><img src="paper/fig_sessionmerged.png" alt="Figure 4. Live 1-to-5 device browser pooling across laptop, desktop, workstation, cloud VM, and smartphone." width="95%"></p>

## Repository layout

```
vinatogether/
  README.md                       Landing page, build guide, and full reproduction instructions
  engine/                         Native C++ docking engine (scip-qvina perf-0.10: AVX2, row-parallel grids, --wide octree, --early_stop_share)
  web/                            Zero-install browser app (WebGPU, WebGL2, SIMD128 Wasm, PROPKA3/reduce/fpocket/obabel, WebRTC P2P, 234 unit tests)
    public/example-session.json   Completed 3PTB trypsin example session (4 docked ligands, 9 modes each)
    public/VinaTogether_paper.pdf Compiled manuscript linked directly in the browser UI
    deploy/bwcloud-user-data.yaml Production nginx configuration (COOP/COEP/CORP/CSP)
  benchmarks/
    casf2016/
      scripts/                    CASF-2016 input prep, interleaved docking runner, and paired cluster-bootstrap evaluator
      results/                    Verified evaluation TSV/MD tables and paired bootstrap CIs (N = 285 & 57 × 285)
      EXTERNAL.md                 Instructions to obtain the official CASF-2016 Core Set archive
    browser_p2p/
      results/                    Live 1→5 device 300-molecule sweep logs and score JSONs (Quick & Standard)
  paper/
    main.tex, numbers.tex         LaTeX manuscript source and measured benchmark macros
    VinaTogether_paper.pdf        Compiled 11-page manuscript PDF
    fig_*.py, fig_*.{pdf,png}     Figure generation scripts and rendered vector/raster outputs
    schematics/                   Vector schematic source definitions (Fig 1 & Fig 4)
```

## Build and test the tools

### 1. Native C++ docking engine (`engine/`)

Requires CMake ≥ 3.16, a C++17 compiler (GCC 12+ or Clang 15+), and Boost (`program_options`, `system`, `filesystem`, `thread`).

```bash
cd engine
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/qvina2 --help
```

### 2. Browser web application (`web/`)

Requires Node.js ≥ 20 and npm.

```bash
cd web
npm install
npx vitest run          # Runs all 234 unit, physics, and zero-trust security tests
npm run build           # Produces static production bundle in web/dist/
npm run preview         # Local HTTPS/COOP-COEP preview server
```

## Reproduce the benchmarks and paper PDF

### Rebuild the manuscript PDF (offline, seconds)

Requires a TeX Live installation (`pdflatex` with `mathptmx`, `tgtermes`, `tgheros`, `tgcursor`, `booktabs`, `titlesec`).

```bash
cd paper
pdflatex -interaction=nonstopmode main.tex
pdflatex -interaction=nonstopmode main.tex
```

### Regenerate numeric figures from stored results (offline)

Requires Python 3.10+, `numpy`, `pandas`, and `matplotlib`.

```bash
cd paper
python3 fig_costpose.py
python3 fig_screening.py
```

### Re-run the full CASF-2016 benchmark from raw structures

Follow [`benchmarks/casf2016/EXTERNAL.md`](benchmarks/casf2016/EXTERNAL.md) to prepare the 285 CASF-2016 complexes, then run:

```bash
cd benchmarks/casf2016
python3 scripts/run_campaign.py --prep inputs/prep --out runs/
python3 scripts/eval_casf2016.py --prep inputs/prep --runs runs/ --out results/
```

## Funding and acknowledgements

This work was supported by the **Claude AI for Science program (Anthropic)** and the **Google Antigravity for Science program (Google)**. S.J.E. was supported by **Carl-Zeiss-Stiftung, Germany**. We acknowledge support by the state of Baden-Württemberg through **bwHPC** and **bwCloud** (project `fr-03760a70`) for hosting the public VinaTogether server.

## Contact

- **Mehmet Ali Öztürk** — `mehmet.oeztuerk@biologie.uni-freiburg.de` ([ORCID 0000-0002-0840-1402](https://orcid.org/0000-0002-0840-1402))
- **Simon J. Elsässer** — ([ORCID 0000-0001-8724-4849](https://orcid.org/0000-0001-8724-4849))
- Institute for Biology & Center for Integrative Biological Signalling Studies (CIBSS), University of Freiburg, Germany.
