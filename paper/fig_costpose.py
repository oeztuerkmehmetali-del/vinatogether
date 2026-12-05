"""Generate fig_costpose.pdf and fig_costpose.png for VinaTogether paper.
Unified Nature/Bioinformatics typography (Liberation Sans = Arial/Helvetica, TrueType embedded)
and Wong color-blind-safe palette matching schematic Figures 1 & 4.
"""
import numpy as np, matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams.update({
    "font.family": "sans-serif",
    "font.sans-serif": ["Liberation Sans", "Arial", "Helvetica"],
    "pdf.fonttype": 42,
    "ps.fonttype": 42,
    "font.size": 8.0,
    "axes.labelsize": 8.0,
    "xtick.labelsize": 7.2,
    "ytick.labelsize": 7.2,
    "legend.fontsize": 6.6,
    "axes.linewidth": 0.7,
    "xtick.major.width": 0.65,
    "ytick.major.width": 0.65,
    "xtick.major.size": 3.0,
    "ytick.major.size": 3.0,
    "axes.edgecolor": "#1F242B",
    "text.color": "#1F242B",
    "axes.labelcolor": "#1F242B",
    "xtick.color": "#1F242B",
    "ytick.color": "#1F242B",
})

INK = "#1F242B"
BLUE = "#0072B2"
PURPLE = "#88419D"
GREEN = "#009E73"
ORANGE = "#D55E00"
GREY_DARK = "#4A525D"
GREY_MID = "#86909C"

fig = plt.figure(figsize=(6.9, 2.75))

axA = fig.add_axes([0.075, 0.23, 0.245, 0.63])
axB = fig.add_axes([0.395, 0.23, 0.245, 0.63])
axC = fig.add_axes([0.755, 0.23, 0.23, 0.63])

# ==========================================
# Panel A: Speed vs Top-1 pose accuracy (N = 285)
# ==========================================
runtimes_pocket = [14.29, 25.27, 8.55, 11.20, 3.25, 3.97]
top1_pocket = [62.8, 61.1, 61.1, 61.1, 55.4, 58.9]
labels = ["QV 2.1", "QV-W", "VT Std (1.7×)", "VT Wide (1.3×)", "VT Quick (4.4×)", "VT W-Quick (3.6×)"]
colors = [GREY_DARK, GREY_MID, BLUE, PURPLE, GREEN, ORANGE]

axA.grid(axis="y", color="#EBEEF2", linewidth=0.55, zorder=0)

for rt, t1, lbl, col in zip(runtimes_pocket, top1_pocket, labels, colors):
    axA.scatter(rt, t1, s=36, color=col, edgecolor="white", linewidth=0.65, zorder=3)
    if "QV 2.1" in lbl:
        axA.annotate(lbl, (rt, t1), xytext=(0, 6), textcoords="offset points", fontsize=6.6, ha="center", color=col, fontweight="bold")
    elif "QV-W" in lbl:
        axA.annotate(lbl, (rt, t1), xytext=(-2, 6), textcoords="offset points", fontsize=6.6, ha="center", color=col)
    elif "Std" in lbl:
        axA.annotate(lbl, (rt, t1), xytext=(-4, 6), textcoords="offset points", fontsize=6.6, ha="center", color=col, fontweight="bold")
    elif "Wide" in lbl and "W-Quick" not in lbl:
        axA.annotate(lbl, (rt, t1), xytext=(4, -12), textcoords="offset points", fontsize=6.6, ha="center", color=col)
    else:
        axA.annotate(lbl, (rt, t1), xytext=(6, -2.5), textcoords="offset points", fontsize=6.6, fontweight="bold", ha="left", color=col)

axA.set_xscale("log")
axA.set_xlim(2.5, 33)
axA.set_xticks([3, 5, 10, 25])
axA.set_xticklabels(["3", "5", "10", "25"])
axA.minorticks_off()
axA.set_xlabel("Mean single-core runtime (s)")
axA.set_ylabel("Top-1 pose accuracy (≤ 2 Å, %)")
axA.set_title("A   Speed vs accuracy", loc="left", fontweight="bold", fontsize=8.5, pad=8)
axA.set_ylim(52, 66)
for sp in ("top", "right"):
    axA.spines[sp].set_visible(False)

# ==========================================
# Panel B: Pocket accuracy by ligand flexibility (all 6 engines, matching Panel A colors)
# ==========================================
x = np.arange(3)
width = 0.132
b_qv21 = [69.6, 66.4, 35.6]
b_qvw = [70.4, 63.2, 31.1]
b_std = [68.7, 64.0, 33.3]
b_wide = [70.4, 63.2, 31.1]
b_quick = [67.8, 56.0, 22.2]
b_wq = [68.7, 59.2, 33.3]

axB.grid(axis="y", color="#EBEEF2", linewidth=0.55, zorder=0)
axB.bar(x - 2.5 * width, b_qv21, width, label="QV 2.1", color=GREY_DARK, zorder=3)
axB.bar(x - 1.5 * width, b_qvw, width, label="QV-W", color=GREY_MID, zorder=3)
axB.bar(x - 0.5 * width, b_std, width, label="VT Std", color=BLUE, zorder=3)
axB.bar(x + 0.5 * width, b_wide, width, label="VT Wide", color=PURPLE, zorder=3)
axB.bar(x + 1.5 * width, b_quick, width, label="VT Quick", color=GREEN, zorder=3)
axB.bar(x + 2.5 * width, b_wq, width, label="VT W-Quick", color=ORANGE, zorder=3)

axB.set_xticks(x)
axB.set_xticklabels(["0–4\n(n = 115)", "5–9\n(n = 125)", "10+\n(n = 45)"])
axB.set_ylabel("Top-1 accuracy (%)")
axB.set_title("B   Accuracy by rotatable bonds", loc="left", fontweight="bold", fontsize=8.5, pad=8)
axB.set_ylim(0, 94)
axB.legend(frameon=False, fontsize=5.8, loc="upper right", ncol=2, columnspacing=0.6, handlelength=0.9, handletextpad=0.3, borderpad=0.15)
for sp in ("top", "right"):
    axB.spines[sp].set_visible(False)

# ==========================================
# Panel C: Six-core scaling (N = 57 reps, Blind)
# ==========================================
engines = ["QV 2.1", "QV-W", "VT Std", "VT Wide", "VT Quick", "VT W-Quick"]
grid_s = [3.02, 2.75, 0.35, 0.35, 0.35, 0.35]
search_s = [6.37, 6.08, 3.93, 4.00, 1.59, 1.60]
totals = [g + s for g, s in zip(grid_s, search_s)]
total_labels = ["9.4 s", "8.8 s", "4.3 s", "4.4 s", "1.9 s", "2.0 s"]

y_pos = np.arange(len(engines))
axC.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
axC.barh(y_pos, grid_s, height=0.66, color=GREY_MID, label="Grid setup", zorder=3)
axC.barh(y_pos, search_s, height=0.66, left=grid_s, color=BLUE, label="MC search", zorder=3)

for i, tot in enumerate(totals):
    axC.text(tot + 0.25, y_pos[i], total_labels[i], va="center", ha="left", fontsize=6.6, fontweight="bold", color=INK)

axC.set_yticks(y_pos)
axC.set_yticklabels(engines)
axC.invert_yaxis()
axC.set_xlim(0, 11.4)
axC.set_xlabel("6-core blind runtime (s)")
axC.set_title("C   Six-core scaling", loc="left", fontweight="bold", fontsize=8.5, pad=8)
axC.legend(frameon=False, fontsize=6.2, loc="lower right", handlelength=1.0, handletextpad=0.35, borderpad=0.2)
for sp in ("top", "right"):
    axC.spines[sp].set_visible(False)

from pathlib import Path
OUT_DIR = Path(__file__).resolve().parent
fig.savefig(OUT_DIR / "fig_costpose.pdf", bbox_inches="tight")
fig.savefig(OUT_DIR / "fig_costpose.png", dpi=350, bbox_inches="tight")
print("Successfully generated fig_costpose.pdf and fig_costpose.png")
