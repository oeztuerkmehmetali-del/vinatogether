# VinaTogether Manuscript (`paper/`)

LaTeX source, measured benchmark macros, figure-generation scripts, and compiled 10-page publication PDF (`VinaTogether_paper.pdf`, mirrored to `web/public/VinaTogether_paper.pdf`).

## Labeled Directory Layout

| Role | Path | Description |
| :--- | :--- | :--- |
| **[SOURCE]** | `main.tex`, `numbers.tex` | Full LaTeX manuscript & Extended Methods E1–E4 (`10` pages, sequential references 1–39) plus measured CASF-2016 macros |
| **[SOURCE]** | `schematics/figure/fig_{design,session}.js` | Declarative vector schematic definitions for Figures 1 & 4 |
| **[SCRIPTS]** | `fig_design.py`, `fig_costpose.py`, `fig_screening.py`, `fig_sessionmerged.py` | Reproducible figure generators for Figures 1–4 reading directly from `../benchmarks/` |
| **[OUTPUT]** | `fig_*.{svg,pdf,png}` | Rendered publication-ready vector/raster figures embedded by `main.tex` |
| **[OUTPUT]** | `VinaTogether_paper.pdf` | Final compiled 10-page manuscript PDF (0 Type 3 fonts, 0 overfull boxes; mirrored to `../web/public/VinaTogether_paper.pdf`) |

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
