"""Build Figure 4 (fig_sessionmerged.pdf, fig_sessionmerged.svg, fig_sessionmerged.png).
Data source: sweep300_20261205_{quick,normal}_{1..5}.log (300/300 ChEMBL+ZINC ligands docked across 5 devices, rho=0.951)."""
import os, shutil, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEM = os.environ.get(
    "SCHEMATIC_RENDERER",
    os.path.expanduser("~/.agents/skills/schematic-figure/foundation/tools/render.mjs"),
)
PROJ = os.path.join(HERE, "schematics")
FIG = os.path.join(PROJ, "figure", "fig_session.js")
SVG = os.path.join(HERE, "fig_sessionmerged.svg")
PDF = os.path.join(HERE, "fig_sessionmerged.pdf")
PNG = os.path.join(HERE, "fig_sessionmerged.png")

if os.path.exists(SCHEM) and shutil.which("node"):
    subprocess.run(["node", SCHEM, "--root", PROJ, "--fig", FIG, "--out", HERE, "--dpi", "450"], check=True)
    for extra in ("fig_sessionmerged-thumb.png", "manifest.json"):
        p = os.path.join(HERE, extra)
        if os.path.exists(p):
            os.remove(p)
elif shutil.which("rsvg-convert") and os.path.exists(SVG):
    subprocess.run(["rsvg-convert", "-f", "pdf", "-o", PDF, SVG], check=True)
    subprocess.run(["rsvg-convert", "-f", "png", "-d", "450", "-p", "450", "-o", PNG, SVG], check=True)
elif os.path.exists(PDF) and os.path.exists(PNG):
    print("Schematic renderer not installed; pre-rendered vector fig_sessionmerged.pdf and fig_sessionmerged.png verified present.")
else:
    raise FileNotFoundError("Missing fig_sessionmerged.svg/pdf; set SCHEMATIC_RENDERER or install librsvg2-bin.")
