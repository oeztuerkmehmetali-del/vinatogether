"""Build Figure 1 (fig_design.pdf, fig_design.svg, fig_design.png) via the headless-Chrome vector schematic engine."""
import os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEM = os.path.expanduser("~/.agents/skills/schematic-figure/foundation/tools/render.mjs")
PROJ = os.path.join(HERE, "schematics")
FIG = os.path.join(PROJ, "figure", "fig_design.js")

subprocess.run(["node", SCHEM, "--root", PROJ, "--fig", FIG, "--out", HERE, "--dpi", "450"], check=True)
for extra in ("fig_design-thumb.png", "manifest.json"):
    p = os.path.join(HERE, extra)
    if os.path.exists(p):
        os.remove(p)
