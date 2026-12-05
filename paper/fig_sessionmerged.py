"""Build Figure 4 (fig_sessionmerged.pdf, fig_sessionmerged.svg, fig_sessionmerged.png) via the vector schematic engine.
Data source: sweep300_20261205_{quick,normal}_{1..5}.log (300/300 ChEMBL+ZINC ligands docked across 5 devices, rho=0.951)."""
import os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEM = os.path.expanduser("~/.agents/skills/schematic-figure/foundation/tools/render.mjs")
PROJ = os.path.join(HERE, "schematics")
FIG = os.path.join(PROJ, "figure", "fig_session.js")

subprocess.run(["node", SCHEM, "--root", PROJ, "--fig", FIG, "--out", HERE, "--dpi", "450"], check=True)
for extra in ("fig_sessionmerged-thumb.png", "manifest.json"):
    p = os.path.join(HERE, extra)
    if os.path.exists(p):
        os.remove(p)
