# VinaTogether Manuscript (`paper/`)

LaTeX source, measured benchmark macros, figure-generation scripts, and compiled 12-page publication PDF (`VinaTogether_paper.pdf`, 7 pp main + refs and 5 pp Supplementary Information with Equations S1–S11, Supplementary Tables S1–S2, and Supplementary Figures S1–S2, mirrored to `web/public/VinaTogether_paper.pdf`). The original Supplementary Tables S2–S3 remain revertible via `\useSIFiguresfalse` in `main.tex` or git tag `si-tables-v1`. For the complete figure- and table-level benchmark traceability map, see [`../benchmarks/README.md`](../benchmarks/README.md).

## Labeled Directory Layout & Benchmark Linkage

| Role | Path | Paper Target | Benchmark Data Source |
| :--- | :--- | :--- | :--- |
| **[SOURCE]** | `main.tex`, `numbers.tex` | Full manuscript (12 pages, refs 1–39) | Tables 1–2, Equations S1–S11, Supplementary Tables S1–S2, Supplementary Figures S1–S2 & Supplementary Notes S1–S4 from [`../benchmarks/`](../benchmarks/README.md) |
| **[SOURCE]** | `schematics/figure/fig_design.js` | **Figure 1** (`fig:design`) | Architecture diagram (pre-rendered `fig_design.svg`) |
| **[SOURCE]** | `schematics/figure/fig_session.js` | **Figure 4** (`fig:sessionresults`) | [`../benchmarks/browser_p2p/results/sweep300_20261205_*.log`](../benchmarks/browser_p2p/results/) & `scores300_20261205_*_5.json` |
| **[SCRIPTS]** | `fig_design.py`, `fig_sessionmerged.py` | **Figures 1 & 4** | Compiles/converts `schematics/figure/` and `fig_{design,sessionmerged}.svg` to PDF/PNG |
| **[SCRIPTS]** | `fig_costpose.py` | **Figure 2A–C** (`fig:costpose`) | [`../benchmarks/casf2016/runs/cognate_pocket_e8_t1/`](../benchmarks/casf2016/runs/cognate_pocket_e8_t1/), [`runs/rep57_blind_e16_t6/`](../benchmarks/casf2016/runs/rep57_blind_e16_t6/), [`results/scaling_blind_e16.json`](../benchmarks/casf2016/results/scaling_blind_e16.json) |
| **[SCRIPTS]** | `fig_screening.py` | **Figure 3A–C** (`fig:screening`) | [`../benchmarks/casf2016/runs/cognate_pocket_e8_t1/`](../benchmarks/casf2016/runs/cognate_pocket_e8_t1/), [`runs/screening_pocket_e8_t1/`](../benchmarks/casf2016/runs/screening_pocket_e8_t1/), [`results/screening_pocket_e8_t1*`](../benchmarks/casf2016/results/) |
| **[SCRIPTS]** | `fig_ext_stats.py` | **Supplementary Figure S1** (`tab:ext_stats`) | [`../benchmarks/casf2016/results/multiseed_rep57_pocket_e8.tsv`](../benchmarks/casf2016/results/multiseed_rep57_pocket_e8.tsv) & screening results (revertible via `\useSIFiguresfalse`) |
| **[SCRIPTS]** | `fig_ext_browser.py` | **Supplementary Figure S2** (`tab:browser_val`) | [`../benchmarks/casf2016/results/browser_*_rep57_pocket_e8.tsv`](../benchmarks/casf2016/results/) (revertible via `\useSIFiguresfalse`) |
| **[OUTPUT]** | `fig_*.{svg,pdf,png}` | **Figures 1–4 & S1–S2** | Rendered publication-ready vector/raster figures embedded by `main.tex` |
| **[OUTPUT]** | `VinaTogether_paper.pdf` | Final manuscript PDF | Compiled 12-page PDF (0 Type 3 fonts, 0 overfull boxes; mirrored to `../web/public/VinaTogether_paper.pdf`) |

## Rebuilding Figures & PDF

```bash
# Recompute exact tie-averaged Table 2 & Supplementary Figure S1 stats from raw runs (< 3 s):
python3 benchmarks/casf2016/scripts/eval_tieavg.py

# Regenerate Figures 1–4 and Supplementary Figures S1–S2 directly from archived benchmark data:
python3 paper/fig_design.py
python3 paper/fig_costpose.py
python3 paper/fig_screening.py
python3 paper/fig_sessionmerged.py
python3 paper/fig_ext_browser.py
python3 paper/fig_ext_stats.py

# Compile 12-page manuscript PDF (3 passes) and clean intermediates:
cd paper && pdflatex -interaction=nonstopmode main.tex && pdflatex -interaction=nonstopmode main.tex && pdflatex -interaction=nonstopmode main.tex
cp -f main.pdf VinaTogether_paper.pdf && cp -f main.pdf ../web/public/VinaTogether_paper.pdf
rm -f main.aux main.log main.out main.pdf
```
