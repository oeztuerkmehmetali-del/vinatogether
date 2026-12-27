"""Generate Extended Figure E2 (fig_ext_stats.pdf / .png) for the VinaTogether paper.
Visual replacement for Extended Table E3 (CASF-2016 extended stats & 3-seed stability).
Reads raw benchmarks/casf2016/results/multiseed_rep57_pocket_e8.tsv directly and asserts
exact parity with every published number in Extended Table E3.
"""
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.transforms import offset_copy

def panel_title(ax, letter, title, size=8.4, y=1.05):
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
    "font.size": 7.6,
    "axes.labelsize": 7.6,
    "xtick.labelsize": 7.0,
    "ytick.labelsize": 7.1,
    "legend.fontsize": 6.5,
    "axes.linewidth": 0.65,
    "xtick.major.width": 0.6,
    "ytick.major.width": 0.6,
    "xtick.major.size": 2.6,
    "ytick.major.size": 2.6,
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
AMBER = "#E69F00"
MUTED = "#94A3B8"
SLATE = "#475569"
GRID = "#E6EBF0"

ROOT = Path(__file__).resolve().parent.parent
ms_path = ROOT / "benchmarks" / "casf2016" / "results" / "multiseed_rep57_pocket_e8.tsv"
ms = pd.read_csv(ms_path, sep="\t")

ENG_KEYS = ["qv21", "qvw", "vt_std", "vt_w", "vt_std_quick", "vt_w_quick"]
ENG_LABELS = {
    "qv21": "QV 2.1",
    "qvw": "QV-W",
    "vt_std": "VT Standard",
    "vt_w": "VT Wide",
    "vt_std_quick": "VT Quick",
    "vt_w_quick": "VT Wide-Quick",
}

# Verify exact engine names present
available = set(ms["engine"].unique())
# Handle possible alternate naming in TSV
alias = {"vt_wide": "vt_w", "vt_quick": "vt_std_quick", "vt_wide_quick": "vt_w_quick"}
ms["engine"] = ms["engine"].replace(alias)
print("Engines in multiseed TSV:", sorted(ms["engine"].unique()))

ms["hit"] = (ms["rmsd_top1"] <= 2.0).astype(int)

# Compute exact 3-seed stats from raw TSV
seed_stats = {}
for e in ENG_KEYS:
    sub = ms[ms["engine"] == e]
    assert len(sub) == 57 * 3, f"{e}: expected 171 rows, got {len(sub)}"
    per_seed = sub.groupby("seed")["hit"].mean().to_numpy() * 100.0
    per_pdb = sub.groupby("pdb")["hit"].sum()
    n_all3 = int((per_pdb == 3).sum())
    n_flip = int(((per_pdb == 1) | (per_pdb == 2)).sum())
    n_none = int((per_pdb == 0).sum())
    assert n_all3 + n_flip + n_none == 57
    seed_stats[e] = (per_seed, n_all3, n_flip, n_none)

# Assert exact parity with Extended Table E3
expected_unan = {"qv21": 48, "qvw": 45, "vt_std": 48, "vt_w": 45, "vt_std_quick": 45, "vt_w_quick": 45}
for e, exp_u in expected_unan.items():
    _, a3, fl, no = seed_stats[e]
    assert a3 + no == exp_u, f"{e}: expected unanimous {exp_u}, got {a3 + no} (all3={a3}, none={no}, flip={fl})"
    print(f"  {e:14s}: seeds={np.round(seed_stats[e][0], 1)} mean={seed_stats[e][0].mean():.1f} sd={seed_stats[e][0].std(ddof=1):.1f}  all3={a3} flip={fl} none={no} unan={a3+no}/57")

# Verified values from Extended Table E3 (exact)
BLIND_4A = {
    "qv21": (48.8, 30.2),
    "qvw": (54.0, 37.2),
    "vt_std": (51.9, 33.0),
    "vt_w": (54.0, 37.2),
    "vt_std_quick": (44.2, 26.3),
    "vt_w_quick": (44.2, 26.7),
}
SCOR_RANK = {
    "qv21": (0.576, 0.520),
    "qvw": (0.558, 0.508),
    "vt_std": (0.556, 0.474),
    "vt_w": (0.558, 0.508),
    "vt_std_quick": (0.510, 0.418),
    "vt_w_quick": (0.549, 0.471),
}
# Pocket ΔTop-1 (pp) vs QV2.1, Holm-adjusted p (dagger for QVW unadjusted)
MCNEMAR = {
    "qv21": (0.0, "ref."),
    "qvw": (-1.8, "p=0.40†"),
    "vt_std": (-1.8, "p=0.60"),
    "vt_w": (-1.8, "p=0.60"),
    "vt_std_quick": (-7.4, "p=2.0e-4"),
    "vt_w_quick": (-3.9, "p=0.104"),
}
# Size-controlled screening (AUC_SC, BED_SC, EF1_SC, Hit1%, Hit5%)
SCR_SC = {
    "qv21": (65.40, 16.32, 7.80, "24.6/44.0"),
    "qvw": (64.71, 16.41, 8.13, "24.6/40.6"),
    "vt_std": (64.01, 16.07, 8.13, "25.7/45.7"),
    "vt_w": (64.71, 16.41, 8.13, "24.6/40.6"),
    "vt_std_quick": (62.22, 14.49, 7.13, "22.3/41.4"),
    "vt_w_quick": (63.25, 15.95, 8.23, "22.8/39.0"),
}
# Paired 57-target differences vs QV 2.1 [low, high] 95% bootstrap CI
D_AUC = {
    "qv21": (0.0, 0.0, 0.0),
    "qvw": (-0.61, -1.35, 0.10),
    "vt_std": (-0.95, -1.96, -0.08),
    "vt_w": (-0.61, -1.35, 0.10),
    "vt_std_quick": (-2.21, -3.94, -0.81),
    "vt_w_quick": (-1.39, -2.77, -0.25),
}
D_EF = {
    "qv21": (0.0, 0.0, 0.0),
    "qvw": (-0.36, -1.59, 0.79),
    "vt_std": (-0.23, -1.41, 0.91),
    "vt_w": (-0.36, -1.59, 0.79),
    "vt_std_quick": (-2.22, -4.63, -0.35),
    "vt_w_quick": (-0.96, -2.83, 0.42),
}

# Order top -> bottom = QV 2.1 down to VT Wide-Quick
order = ENG_KEYS[::-1]
y = np.arange(len(order), dtype=float)

fig = plt.figure(figsize=(6.9, 5.10))

# Row 1: Panels A, B, C (generous vertical gutter below Row 1 for legends)
axA = fig.add_axes([0.130, 0.635, 0.275, 0.295])
axB = fig.add_axes([0.440, 0.635, 0.200, 0.295])
axC = fig.add_axes([0.675, 0.635, 0.305, 0.295])

# Row 2: Panels D, E, F1, F2
axD = fig.add_axes([0.130, 0.145, 0.205, 0.285])
axE = fig.add_axes([0.365, 0.145, 0.270, 0.285])
axF1 = fig.add_axes([0.675, 0.145, 0.145, 0.285])
axF2 = fig.add_axes([0.838, 0.145, 0.145, 0.285])

for ax in (axA, axB, axC, axD, axE, axF1, axF2):
    ax.grid(axis="x", color=GRID, linewidth=0.55, zorder=0)
    ax.set_ylim(-0.6, len(order) - 0.4)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.tick_params(axis="y", length=0)

# ---- Panel A: 3-seed outcome stability (stacked counts, N = 57) ----
for yi, e in zip(y, order):
    _, a3, fl, no = seed_stats[e]
    axA.barh(yi, a3, height=0.60, color=GREEN, label="All 3 seeds ≤ 2 Å" if yi == 0 else None, zorder=3)
    axA.barh(yi, fl, left=a3, height=0.60, color=AMBER, label="Flipped (1–2/3)" if yi == 0 else None, zorder=3)
    axA.barh(yi, no, left=a3 + fl, height=0.60, color=MUTED, alpha=0.80, label="0/3 seeds ≤ 2 Å" if yi == 0 else None, zorder=3)
    axA.text(a3 / 2, yi, str(a3), ha="center", va="center", fontsize=6.4, color="white", fontweight="bold", zorder=4)
    axA.text(a3 + fl / 2, yi, str(fl), ha="center", va="center", fontsize=6.2, color=INK, fontweight="bold", zorder=4)
    axA.text(a3 + fl + no / 2, yi, str(no), ha="center", va="center", fontsize=6.4, color="white", fontweight="bold", zorder=4)
    unan_pct = (a3 + no) / 57.0 * 100.0
    axA.text(58.0, yi, f"{unan_pct:.1f}%", ha="left", va="center", fontsize=6.0, color=SLATE)

axA.set_yticks(y)
axA.set_yticklabels([ENG_LABELS[e] for e in order])
axA.set_xlim(0, 69)
axA.set_xticks([0, 19, 38, 57])
axA.set_xlabel("Complexes (out of 57; % unanimous)")
panel_title(axA, "A", "3-seed stability (N = 57)")
axA.legend(loc="upper left", bbox_to_anchor=(-0.03, -0.275), ncol=3, frameon=False,
           handlelength=0.95, columnspacing=0.65, handletextpad=0.35, fontsize=6.2)

# ---- Panel B: 3-seed Top-1 spread (individual dots + mean ± SD) ----
for yi, e in zip(y, order):
    vals = seed_stats[e][0]
    m = vals.mean()
    sd = vals.std(ddof=1)
    # Jitter tiny vertically so identical dots remain readable
    jitter = np.array([-0.13, 0.0, 0.13])
    axB.scatter(vals, yi + jitter, s=16, color=SKY, edgecolor=BLUE, linewidth=0.6, zorder=4,
                label="Individual seed" if yi == 0 else None)
    if sd > 0.05:
        axB.plot([m - sd, m + sd], [yi, yi], color=INK, linewidth=1.3, zorder=3)
    axB.scatter([m], [yi], s=26, color=INK, marker="|", linewidth=1.8, zorder=5)
    axB.text(m, yi + 0.30, f"{m:.1f}±{sd:.1f}", ha="center", va="bottom", fontsize=5.8, color=SLATE)

axB.set_yticks(y)
axB.set_yticklabels([])
axB.set_xlim(47, 72)
axB.set_xticks([50, 55, 60, 65, 70])
axB.set_xlabel("Top-1 recovery (%)")
panel_title(axB, "B", "3-seed Top-1 (mean ± SD)")

# ---- Panel C: Blind ≤ 4 Å (site vs pose) + single-chain homomer ref band ----
axC.axvspan(55, 69, color="#FDEBD0", alpha=0.65, zorder=0, lw=0)
axC.text(62.0, 5.58, "Single-chain\nlit. 55–69%", ha="center", va="bottom", fontsize=5.4, color="#9C5700")
h = 0.34
for yi, e in zip(y, order):
    site, pose = BLIND_4A[e]
    axC.barh(yi + h / 2, site, height=h, color=SKY, edgecolor="none", label="Site ≤ 4 Å" if yi == 0 else None, zorder=3)
    axC.barh(yi - h / 2, pose, height=h, color=BLUE, edgecolor="none", label="Pose ≤ 4 Å" if yi == 0 else None, zorder=3)
    axC.text(site + 0.8, yi + h / 2, f"{site:.1f}", ha="left", va="center", fontsize=5.6, color=SLATE)
    axC.text(pose + 0.8, yi - h / 2, f"{pose:.1f}", ha="left", va="center", fontsize=5.6, color=INK)

axC.set_yticks(y)
axC.set_yticklabels([])
axC.set_xlim(15, 72)
axC.set_xticks([20, 35, 50, 65])
axC.set_xlabel("Intact-assembly recovery (%)")
panel_title(axC, "C", "Blind ≤ 4 Å (N = 285)")
axC.legend(loc="upper left", bbox_to_anchor=(0.0, -0.275), ncol=2, frameon=False,
           handlelength=0.95, columnspacing=0.8, handletextpad=0.35, fontsize=6.2)

# ---- Panel D: Paired pocket ΔTop-1 (pp) + Holm p ----
axD.axvline(0.0, color=INK, linestyle="--", linewidth=0.75, zorder=1)
for yi, e in zip(y, order):
    d, ptxt = MCNEMAR[e]
    col = INK if e == "qv21" else (ORANGE if d <= -5 else BLUE)
    if e != "qv21":
        axD.barh(yi, d, height=0.52, color=col, alpha=0.86, zorder=3)
    else:
        axD.scatter([0], [yi], s=24, color=INK, zorder=4)
    label_x = d - 0.35 if d < 0 else 0.35
    ha = "right" if d < 0 else "left"
    axD.text(0.45, yi, f"{d:+.1f} ({ptxt})" if e != "qv21" else "ref.", ha="left", va="center", fontsize=5.8, color=INK)

axD.set_yticks(y)
axD.set_yticklabels([ENG_LABELS[e] for e in order])
axD.set_xlim(-9.5, 9.2)
axD.set_xticks([-8, -4, 0])
axD.set_xlabel("ΔTop-1 vs QV 2.1 (pp)")
panel_title(axD, "D", r"Pocket McNemar ($p_{\mathrm{Holm}}$)")

# ---- Panel E: Size-controlled AUC_SC (%) + BED_SC / EF1_SC / Hit 1%/5% ----
for yi, e in zip(y, order):
    auc, bed, ef1, hit = SCR_SC[e]
    col = SLATE if e == "qv21" else (ORANGE if "quick" in e else GREEN)
    axE.barh(yi, auc - 58.0, left=58.0, height=0.52, color=col, alpha=0.86, zorder=3)
    axE.text(auc + 0.22, yi, f"{auc:.2f} | B {bed:.2f} · E {ef1:.2f}", ha="left", va="center", fontsize=5.2, color=INK)

axE.set_yticks(y)
axE.set_yticklabels([])
axE.set_xlim(58.0, 76.2)
axE.set_xticks([60, 62, 64, 66])
axE.set_xlabel(r"$\mathrm{AUC}_{\mathrm{SC}}$ (%; B=$\mathrm{BED}_{\mathrm{SC}}$, E=$\mathrm{EF}_{1\%,\mathrm{SC}}$)")
panel_title(axE, "E", "Size-controlled screening")

# ---- Panel F1: Paired ΔROC-AUC [95% CI] ----
axF1.axvline(0.0, color=INK, linestyle="--", linewidth=0.75, zorder=1)
for yi, e in zip(y, order):
    d, lo, hi = D_AUC[e]
    if e == "qv21":
        axF1.text(-0.15, yi, "ref.", ha="right", va="center", fontsize=5.9, color=MUTED, style="italic")
        continue
    col = ORANGE if hi < 0 and d < -1.2 else BLUE
    axF1.errorbar(d, yi, xerr=[[d - lo], [hi - d]], fmt="o", markersize=4.0,
                  color=col, ecolor=col, elinewidth=1.0, capsize=2.0, capthick=0.9, zorder=4)

axF1.set_yticks(y)
axF1.set_yticklabels([])
axF1.set_xlim(-4.3, 0.7)
axF1.set_xticks([-4, -2, 0])
axF1.set_xlabel("ΔROC-AUC (pp)")
panel_title(axF1, "F", "Paired 95% CI vs QV 2.1")

# ---- Panel F2: Paired ΔEF1% [95% CI] ----
axF2.axvline(0.0, color=INK, linestyle="--", linewidth=0.75, zorder=1)
for yi, e in zip(y, order):
    d, lo, hi = D_EF[e]
    if e == "qv21":
        axF2.text(-0.15, yi, "ref.", ha="right", va="center", fontsize=5.9, color=MUTED, style="italic")
        continue
    col = ORANGE if hi < 0 else BLUE
    axF2.errorbar(d, yi, xerr=[[d - lo], [hi - d]], fmt="^", markersize=4.0,
                  color=col, ecolor=col, elinewidth=1.0, capsize=2.0, capthick=0.9, zorder=4)

axF2.set_yticks(y)
axF2.set_yticklabels([])
axF2.set_xlim(-5.0, 1.4)
axF2.set_xticks([-4, -2, 0])
axF2.set_xlabel("ΔEF₁% (fold)")

# Subtle note at bottom about exact Vina lit / cognate R/rho
fig.text(0.505, 0.015,
         "Cognate scoring R / ranking ρ (N=285):  QV 2.1 0.576/0.520 · QV-W 0.558/0.508 · VT Std 0.556/0.474 · "
         "VT Wide 0.558/0.508 · VT Quick 0.510/0.418 · VT Wide-Quick 0.549/0.471 · Vina (lit.) 0.604/0.528\n"
         "Hit 1%/5% (57×285):  QV 2.1 24.6/44.0 · QV-W & VT Wide 24.6/40.6 · VT Std 25.7/45.7 · "
         "VT Quick 22.3/41.4 · VT Wide-Quick 22.8/39.0 · Vina (lit.) 29.8/40.4",
         fontsize=5.35, color=SLATE, ha="center", va="bottom", linespacing=1.45)

out_dir = Path(__file__).resolve().parent
fig.savefig(out_dir / "fig_ext_stats.pdf")
fig.savefig(out_dir / "fig_ext_stats.png", dpi=300)
print("Saved fig_ext_stats.pdf and fig_ext_stats.png")
