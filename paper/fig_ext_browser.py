"""Generate Supplementary Figure S2 (fig_ext_browser.pdf / .png) for the VinaTogether paper.
Visual replacement for Supplementary Table S3 (57 non-redundant CASF-2016 families, exh 8, seed 20260101)
preserving every exact metric (Top-1, Top-3, Median RMSD, Pearson R, MAE vs native C++ f64).
Unified Liberation Sans (TrueType embedded) + Wong colorblind-safe palette matching Figs. 2, 3 & S1.
"""
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.transforms import offset_copy

def panel_title(ax, letter, title, size=9.2, y=1.045):
    ax.text(0.0, y, letter, transform=ax.transAxes, fontsize=size, fontweight="bold",
            color=INK, ha="left", va="bottom")
    t_off = offset_copy(ax.transAxes, fig=ax.figure, x=11.0, y=0.0, units="points")
    ax.text(0.0, y, title, transform=t_off, fontsize=size, fontweight="normal",
            color=INK, ha="left", va="bottom")

plt.rcParams.update({
    "font.family": "sans-serif",
    "font.sans-serif": ["Liberation Sans", "Arial", "Helvetica"],
    "pdf.fonttype": 42,
    "ps.fonttype": 42,
    "font.size": 8.4,
    "axes.labelsize": 8.4,
    "xtick.labelsize": 7.6,
    "ytick.labelsize": 7.6,
    "legend.fontsize": 7.0,
    "axes.linewidth": 0.7,
    "xtick.major.width": 0.65,
    "ytick.major.width": 0.65,
    "xtick.major.size": 2.8,
    "ytick.major.size": 2.8,
    "axes.edgecolor": "#1F242B",
    "text.color": "#1F242B",
    "axes.labelcolor": "#1F242B",
    "xtick.color": "#1F242B",
    "ytick.color": "#1F242B",
})

INK = "#1F242B"
BLUE = "#0072B2"
SKY = "#56B4E9"
GREEN = "#009E73"
ORANGE = "#D55E00"
PURPLE = "#6A51A3"
MUTED = "#64748B"
GRID = "#E6EBF0"
BAND = "#F4F6F9"

# Dynamically load all 9 rows from archived 57-family browser benchmark TSVs
RES_DIR = Path(__file__).resolve().parent.parent / "benchmarks" / "casf2016" / "results"
df_wasm = pd.read_csv(RES_DIR / "browser_wasm_rep57_pocket_e8.tsv", sep="\t")
df_gpu = pd.read_csv(RES_DIR / "browser_webgpu_rep57_pocket_e8.tsv", sep="\t")
df_prep = pd.read_csv(RES_DIR / "browser_prep_e2e_rep57_pocket_e8.tsv", sep="\t")

def _summarize(r1, r3, aff, ref_aff=None):
    t1 = 100.0 * float(np.mean(r1 <= 2.0))
    t3 = 100.0 * float(np.mean(r3 <= 2.0))
    med = float(np.median(r1))
    if ref_aff is None:
        return t1, t3, med, None, None
    R = float(np.corrcoef(aff, ref_aff)[0, 1])
    mae = float(np.mean(np.abs(aff - ref_aff)))
    return t1, t3, med, R, mae

def _wasm_row(mode):
    sub = df_wasm[df_wasm["mode"] == mode]
    assert len(sub) == 57
    return _summarize(sub["wasm_rmsd1"].to_numpy(), sub["wasm_rmsd3"].to_numpy(),
                      sub["wasm_aff"].to_numpy(), sub["native_aff"].to_numpy())

def _gpu_fallback_row(gpu_mode, wasm_mode):
    g = df_gpu[df_gpu["mode"] == gpu_mode].set_index("pdb")
    w = df_wasm[df_wasm["mode"] == wasm_mode].set_index("pdb")
    assert len(g) == 57
    r1, r3, aff, naff = [], [], [], []
    for pdb, row in g.iterrows():
        if int(row["ok"]) == 1:
            r1.append(float(row["gpu_rmsd1"])); r3.append(float(row["gpu_rmsd3"]))
            aff.append(float(row["gpu_aff"])); naff.append(float(row["native_aff"]))
        else:
            wr = w.loc[pdb]
            r1.append(float(wr["wasm_rmsd1"])); r3.append(float(wr["wasm_rmsd3"]))
            aff.append(float(wr["wasm_aff"])); naff.append(float(wr["native_aff"]))
    return _summarize(np.array(r1), np.array(r3), np.array(aff), np.array(naff))

def _prep_row(pipe):
    sub = df_prep[df_prep["pipeline"] == pipe]
    assert len(sub) == 57
    return _summarize(sub["rmsd1"].to_numpy(), sub["rmsd3"].to_numpy(),
                      sub["aff"].to_numpy(), sub["native_aff"].to_numpy())

nat_sub = df_wasm[df_wasm["mode"] == "wasm_std"]
ROWS = [
    ("Native C++ Standard (64-bit)",     *_summarize(nat_sub["native_rmsd1"].to_numpy(), nat_sub["native_rmsd3"].to_numpy(), nat_sub["native_aff"].to_numpy()), "wasm"),
    ("Browser Wasm Standard (32-bit)",   *_wasm_row("wasm_std"), "wasm"),
    ("Browser Wasm Wide-Quick (32-bit)", *_wasm_row("wasm_w_quick"), "wasm"),
    ("Browser Wasm Quick (32-bit)",      *_wasm_row("wasm_quick"), "wasm"),
    ("WebGPU Standard + fallback*",      *_gpu_fallback_row("webgpu_std", "wasm_std"), "gpu"),
    ("WebGPU Quick + fallback*",         *_gpu_fallback_row("webgpu_quick", "wasm_quick"), "gpu"),
    ("Browser prep: 3D MOL2",            *_prep_row("browser_prep_3d"), "prep"),
    ("Browser prep: 1D SMILES (1 conf)", *_prep_row("browser_prep_smiles_1p"), "prep"),
    ("Browser prep: 1D SMILES (multi)",  *_prep_row("browser_prep_smiles"), "prep"),
]

# Reverse so first row sits at top
rows = ROWS[::-1]
n = len(rows)
y = np.arange(n, dtype=float)
# Add tiny visual gaps between groups (prep: 0,1,2; gpu: 3,4; wasm: 5,6,7,8)
y = np.array([0.0, 1.0, 2.0,  3.35, 4.35,  5.70, 6.70, 7.70, 8.70])

VAL_FS = 6.8  # Uniform inline numeric label size matching Figs. 2, 3 & S1

fig = plt.figure(figsize=(6.9, 3.60))
axA = fig.add_axes([0.242, 0.215, 0.258, 0.665])
axB = fig.add_axes([0.526, 0.215, 0.160, 0.665])
axC = fig.add_axes([0.710, 0.215, 0.130, 0.665])
axD = fig.add_axes([0.864, 0.215, 0.124, 0.665])

# Subtle horizontal dividers between groups
for ax in (axA, axB, axC, axD):
    ax.axhspan(-0.5, 2.5, color=BAND, alpha=0.55, zorder=0, lw=0)
    ax.axhspan(5.2, 9.2, color=BAND, alpha=0.55, zorder=0, lw=0)
    ax.grid(axis="x", color=GRID, linewidth=0.55, zorder=0)
    ax.set_ylim(-0.55, 9.25)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.tick_params(axis="y", length=0)

# Group color helper
GROUP_COL = {"wasm": BLUE, "gpu": GREEN, "prep": ORANGE}

# ---- Panel A: Top-1 and Top-3 pose recovery (%) ----
axA.axvline(63.2, color=MUTED, linestyle="--", linewidth=0.85, zorder=1)
for yi, (lbl, t1, t3, rmsd, r, mae, grp) in zip(y, rows):
    col = INK if grp == "wasm" and "Native" in lbl else GROUP_COL[grp]
    axA.plot([t1, t3], [yi, yi], color=col, linewidth=1.55, alpha=0.75, zorder=2)
    axA.scatter([t1], [yi], s=32, color=col, edgecolor="white", linewidth=0.45, zorder=4,
                label="Top-1" if yi == y[-1] else None)
    axA.scatter([t3], [yi], s=26, facecolor="white", edgecolor=col, linewidth=1.15, marker="s", zorder=3,
                label="Top-3" if yi == y[-1] else None)
    axA.text(t1 - 0.9, yi, f"{t1:.1f}", ha="right", va="center", fontsize=VAL_FS, color=INK,
             bbox=dict(boxstyle="square,pad=0.08", facecolor="white", edgecolor="none", alpha=0.88), zorder=5)
    axA.text(t3 + 0.9, yi, f"{t3:.1f}", ha="left", va="center", fontsize=VAL_FS, color=MUTED,
             bbox=dict(boxstyle="square,pad=0.08", facecolor="white", edgecolor="none", alpha=0.88), zorder=5)

axA.set_yticks(y)
axA.set_yticklabels([r[0] for r in rows], fontsize=7.4)
# Bold native reference label
axA.get_yticklabels()[-1].set_fontweight("bold")
axA.set_xlim(42, 84)
axA.set_xticks([45, 55, 65, 75])
axA.set_xlabel("Pose recovery ≤ 2 Å (%)")
panel_title(axA, "A", "Top-1 & Top-3 (57/57)")

# Legend for Panel A (compact, centered above)
from matplotlib.lines import Line2D
leg_handles = [
    Line2D([0], [0], marker="o", color="none", markerfacecolor=INK, markeredgecolor="white",
           markersize=5.6, label="Top-1 (%)"),
    Line2D([0], [0], marker="s", color="none", markerfacecolor="white", markeredgecolor=INK,
           markeredgewidth=1.1, markersize=4.9, label="Top-3 (%)"),
    Line2D([0], [0], color=MUTED, linestyle="--", linewidth=0.9, label="Native ref."),
]
axA.legend(handles=leg_handles, loc="lower left", bbox_to_anchor=(-0.04, -0.315),
           ncol=3, frameon=False, handletextpad=0.3, columnspacing=0.70, fontsize=7.0)

# ---- Panel B: Median RMSD (Å) ----
axB.axvline(1.05, color=MUTED, linestyle="--", linewidth=0.85, zorder=1)
for yi, (lbl, t1, t3, rmsd, r, mae, grp) in zip(y, rows):
    col = INK if "Native" in lbl else GROUP_COL[grp]
    axB.plot([0, rmsd], [yi, yi], color=col, linewidth=1.2, alpha=0.45, zorder=2)
    axB.scatter([rmsd], [yi], s=30, color=col, edgecolor="white", linewidth=0.45, zorder=4)
    if rmsd < 1.00:
        axB.text(rmsd - 0.08, yi, f"{rmsd:.2f}", ha="right", va="center", fontsize=VAL_FS, color=INK,
                 bbox=dict(boxstyle="square,pad=0.06", facecolor="white", edgecolor="none", alpha=0.88), zorder=5)
    elif rmsd < 1.05:
        axB.text(1.12, yi, f"{rmsd:.2f}", ha="left", va="center", fontsize=VAL_FS, color=INK,
                 bbox=dict(boxstyle="square,pad=0.06", facecolor="white", edgecolor="none", alpha=0.88), zorder=5)
    else:
        axB.text(rmsd + 0.07, yi, f"{rmsd:.2f}", ha="left", va="center", fontsize=VAL_FS, color=INK,
                 bbox=dict(boxstyle="square,pad=0.06", facecolor="white", edgecolor="none", alpha=0.88), zorder=5)

axB.set_yticks(y)
axB.set_yticklabels([])
axB.set_xlim(0.45, 2.42)
axB.set_xticks([0.5, 1.0, 1.5, 2.0])
axB.set_xlabel("Median RMSD (Å)")
panel_title(axB, "B", "Median RMSD")

# ---- Panel C: Pearson R vs native C++ (anchored at 0 for proportional bar lengths) ----
for yi, (lbl, t1, t3, rmsd, r, mae, grp) in zip(y, rows):
    if r is None:
        axC.text(0.06, yi, "ref.", ha="left", va="center", fontsize=VAL_FS, color=MUTED, style="italic")
        continue
    col = GROUP_COL[grp]
    axC.barh(yi, r, height=0.56, color=col, alpha=0.86, zorder=3)
    axC.text(r + 0.03, yi, f"{r:.3f}", ha="left", va="center", fontsize=VAL_FS, color=INK)

axC.set_yticks(y)
axC.set_yticklabels([])
axC.set_xlim(0.0, 1.38)
axC.set_xticks([0.0, 0.5, 1.0])
axC.set_xticklabels(["0", "0.5", "1.0"])
axC.set_xlabel("Pearson R")
panel_title(axC, "C", "Affinity R")

# ---- Panel D: MAE vs native C++ (kcal/mol) ----
for yi, (lbl, t1, t3, rmsd, r, mae, grp) in zip(y, rows):
    if mae is None:
        axD.text(0.06, yi, "ref.", ha="left", va="center", fontsize=VAL_FS, color=MUTED, style="italic")
        continue
    col = GROUP_COL[grp]
    axD.barh(yi, mae, height=0.56, color=col, alpha=0.86, zorder=3)
    axD.text(mae + 0.018, yi, f"{mae:.2f}", ha="left", va="center", fontsize=VAL_FS, color=INK)

axD.set_yticks(y)
axD.set_yticklabels([])
axD.set_xlim(0.0, 1.02)
axD.set_xticks([0.0, 0.25, 0.50, 0.75])
axD.set_xticklabels(["0", "0.25", "0.5", "0.75"])
axD.set_xlabel("MAE (kcal/mol)")
panel_title(axD, "D", "Affinity MAE")

# Color legend for groups centered across B-D
grp_handles = [
    Line2D([0], [0], color=BLUE, lw=4.5, label="Wasm (32-bit)"),
    Line2D([0], [0], color=GREEN, lw=4.5, label="WebGPU + fallback"),
    Line2D([0], [0], color=ORANGE, lw=4.5, label="Browser prep"),
]
fig.legend(handles=grp_handles, loc="lower right", bbox_to_anchor=(0.985, 0.016),
           ncol=3, frameon=False, handlelength=1.1, columnspacing=1.0, fontsize=7.0)

out_dir = Path(__file__).resolve().parent
fig.savefig(out_dir / "fig_ext_browser.pdf")
fig.savefig(out_dir / "fig_ext_browser.png", dpi=300)
print("Saved fig_ext_browser.pdf and fig_ext_browser.png")
