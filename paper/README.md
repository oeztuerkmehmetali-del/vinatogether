# VinaTogether Manuscript (`paper/`)

LaTeX source, measured benchmark macros, figure-generation scripts, and compiled 10-page publication PDF (`VinaTogether_paper.pdf`, mirrored to `web/public/VinaTogether_paper.pdf`).

## Contents

| File | Description |
| :--- | :--- |
| `main.tex` | Full manuscript and Extended Methods E1–E4 (`10` pages, two-column, sequential references 1–39) |
| `numbers.tex` | Verified CASF-2016 numeric macros imported by `main.tex` |
| `fig_design.py`, `fig_design.{svg,pdf,png}` | Figure 1 architecture overview (`schematics/figure/fig_design.js`) |
| `fig_costpose.py`, `fig_costpose.{pdf,png}` | Figure 2 pocket speed–accuracy Pareto, flexibility strata, and 6-core blind grid breakdown |
| `fig_screening.py`, `fig_screening.{pdf,png}` | Figure 3 CASF-2016 scoring, cluster ranking, and exact tie-averaged 57-target cross-docking screening |
| `fig_sessionmerged.py`, `fig_sessionmerged.{svg,pdf,png}` | Figure 4 live 1-to-5 device browser pooling (`schematics/figure/fig_session.js`) |
| `VinaTogether_paper.pdf` | Final compiled 10-page PDF (0 Type 3 fonts, 0 overfull boxes) |

## Rebuilding Figures & PDF

```bash
# Regenerate data-driven Figures 2 & 3 directly from archived benchmark data:
python3 paper/fig_costpose.py
python3 paper/fig_screening.py

# Regenerate vector schematic PDFs/PNGs (Figures 1 & 4):
python3 paper/fig_design.py
python3 paper/fig_sessionmerged.py

# Compile 10-page manuscript PDF (3 passes) and clean intermediates:
cd paper && pdflatex -interaction=nonstopmode main.tex && pdflatex -interaction=nonstopmode main.tex && pdflatex -interaction=nonstopmode main.tex
cp -f main.pdf VinaTogether_paper.pdf && cp -f main.pdf ../web/public/VinaTogether_paper.pdf
rm -f main.aux main.log main.out main.pdf
```
