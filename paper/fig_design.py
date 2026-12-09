"""Build Figure 1 (fig_design.pdf, fig_design.svg, fig_design.png).
Uses SCHEMATIC_RENDERER when available to recompile schematics/figure/fig_design.js;
on clean clones without the schematic runtime, converts or verifies the self-contained fig_design.svg."""
import os, shutil, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEM = os.environ.get(
    "SCHEMATIC_RENDERER",
    os.path.expanduser("~/.agents/skills/schematic-figure/foundation/tools/render.mjs"),
)
PROJ = os.path.join(HERE, "schematics")
FIG = os.path.join(PROJ, "figure", "fig_design.js")
SVG = os.path.join(HERE, "fig_design.svg")
PDF = os.path.join(HERE, "fig_design.pdf")
PNG = os.path.join(HERE, "fig_design.png")

if os.path.exists(SCHEM) and shutil.which("node"):
    subprocess.run(["node", SCHEM, "--root", PROJ, "--fig", FIG, "--out", HERE, "--dpi", "450"], check=True)
    for extra in ("fig_design-thumb.png", "manifest.json"):
        p = os.path.join(HERE, extra)
        if os.path.exists(p):
            os.remove(p)
elif shutil.which("rsvg-convert") and os.path.exists(SVG):
    subprocess.run(["rsvg-convert", "-f", "pdf", "-o", PDF, SVG], check=True)
    subprocess.run(["rsvg-convert", "-f", "png", "-d", "450", "-p", "450", "-o", PNG, SVG], check=True)
elif os.path.exists(PDF) and os.path.exists(PNG):
    print("Schematic renderer not installed; pre-rendered vector fig_design.pdf and fig_design.png verified present.")
else:
    raise FileNotFoundError("Missing fig_design.svg/pdf; set SCHEMATIC_RENDERER or install librsvg2-bin.")
