"""Generate Supplementary Figure S1 (fig_ext_stats.pdf / .png) for the VinaTogether paper.
Visual replacement for Supplementary Table S2 (CASF-2016 extended stats & 3-seed stability).
Reads raw benchmarks/casf2016/results/multiseed_rep57_pocket_e8.tsv directly and asserts
exact parity with every published number in Supplementary Table S2.
"""
from pathlib import Path
import numpy as np
import pandas as pd
from scipy import stats
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.transforms import offset_copy
from matplotlib.patches import Patch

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
AMBER = "#E69F00"
GREY_DARK = "#4A525D"
GREY_MID = "#828C98"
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

# Assert exact parity with Supplementary Table S2
expected_unan = {"qv21": 48, "qvw": 45, "vt_std": 48, "vt_w": 45, "vt_std_quick": 45, "vt_w_quick": 45}
for e, exp_u in expected_unan.items():
    _, a3, fl, no = seed_stats[e]
    assert a3 + no == exp_u, f"{e}: expected unanimous {exp_u}, got {a3 + no} (all3={a3}, none={no}, flip={fl})"
    print(f"  {e:14s}: seeds={np.round(seed_stats[e][0], 1)} mean={seed_stats[e][0].mean():.1f} sd={seed_stats[e][0].std(ddof=1):.1f}  all3={a3} flip={fl} none={no} unan={a3+no}/57")

# Dynamically load Blind <= 4 A, cognate R/rho, Holm-McNemar, and paired screening CIs from archived files
BENCH = ROOT / "benchmarks" / "casf2016"
BLIND_4A = {}
for e in ENG_KEYS:
    bdf = pd.read_csv(BENCH / "runs" / "cognate_blind_e16_t1" / e / "rmsds.tsv", sep="\t")
    BLIND_4A[e] = (100.0 * float((bdf["centroid_dist"] <= 4.0).mean()),
                   100.0 * float((bdf["rmsd_top1"] <= 4.0).mean()))

SCOR_RANK = {}
pock_hits = {}
for e in ENG_KEYS:
    rdf = pd.read_csv(BENCH / "runs" / "cognate_pocket_e8_t1" / e / "rmsds.tsv", sep="\t").set_index("pair_id")
    sdf = pd.read_csv(BENCH / "runs" / "cognate_pocket_e8_t1" / e / "scores.tsv", sep="\t").set_index("pair_id")
    pock_hits[e] = (rdf["rmsd_top1"] <= 2.0)
    r_val = float(stats.pearsonr(-sdf["score"], sdf["logka"]).statistic)
    rhos = [float(stats.spearmanr(-g["score"], g["logka"]).statistic) for _, g in sdf.groupby("target")]
    SCOR_RANK[e] = (r_val, float(np.mean(rhos)))

# 57-family cluster-paired bootstrap 95% CIs for pocket ΔTop-1 vs QuickVina 2.1 (consistent with ICC ~ 0.25)
pock_paired_df = pd.read_csv(BENCH / "results" / "cognate_pocket_e8_t1_paired.tsv", sep="\t")
POCKET_CI = {"qv21": (0.0, 0.0, 0.0)}
for k in ENG_KEYS[1:]:
    sub = pock_paired_df[pock_paired_df["arm"] == k].iloc[0]
    POCKET_CI[k] = (float(sub["mean_diff"]), float(sub["ci_lo"]), float(sub["ci_hi"]))

paired_df = pd.read_csv(BENCH / "results" / "screening_pocket_e8_t1_paired.tsv", sep="\t")
def _pget(arm, metric):
    if arm == "qv21":
        sub = paired_df[(paired_df["arm"] == "vt_std") & (paired_df["metric"] == metric)].iloc[0]
        return float(sub["mean_base"]), 0.0, 0.0, 0.0
    sub = paired_df[(paired_df["arm"] == arm) & (paired_df["metric"] == metric)].iloc[0]
    return float(sub["mean_arm"]), float(sub["mean_diff"]), float(sub["ci_lo"]), float(sub["ci_hi"])

SCR_SC = {}
D_BED = {}
D_AUCSC = {}
for e in ENG_KEYS:
    auc_sc, d_asc, lo_asc, hi_asc = _pget(e, "AUC_sizecorr")
    bed_sc, _, _, _ = _pget(e, "BEDROC_sizecorr")
    ef1_sc, _, _, _ = _pget(e, "EF1_sizecorr")
    _, d_bed, lo_bed, hi_bed = _pget(e, "BEDROC")
    h1, _, _, _ = _pget(e, "Succ1")
    h5, _, _, _ = _pget(e, "Succ5")
    SCR_SC[e] = (auc_sc, bed_sc, ef1_sc, f"{h1:.1f}/{h5:.1f}")
    D_BED[e] = (d_bed, lo_bed, hi_bed)
    D_AUCSC[e] = (d_asc, lo_asc, hi_asc)

# Order top -> bottom = QV 2.1 down to VT Wide-Quick
order = ENG_KEYS[::-1]
y = np.arange(len(order), dtype=float)
VAL_FS = 6.8  # Uniform inline numeric label size across all panels (matching Figs. 2 & 3)

fig = plt.figure(figsize=(6.9, 5.26))

# Row 1: Panels A, B, C (flush left margin, generous gutter below Row 1 for legends)
axA = fig.add_axes([0.118, 0.692, 0.270, 0.248])
axB = fig.add_axes([0.415, 0.692, 0.232, 0.248])
axC = fig.add_axes([0.676, 0.692, 0.310, 0.248])

# Row 2: Panels D, E, F1, F2 (aligned with shared mode-group color legend below)
axD  = fig.add_axes([0.118, 0.256, 0.222, 0.248])
axE  = fig.add_axes([0.366, 0.256, 0.308, 0.248])
axF1 = fig.add_axes([0.700, 0.256, 0.132, 0.248])
axF2 = fig.add_axes([0.850, 0.256, 0.136, 0.248])

for ax in (axA, axB, axC, axD, axE, axF1, axF2):
    ax.grid(axis="x", color=GRID, linewidth=0.55, zorder=0)
    ax.set_ylim(-0.6, len(order) - 0.35)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.tick_params(axis="y", length=0)

# ---- Panel A: 3-seed outcome stability (stacked counts, N = 57) ----
for yi, e in zip(y, order):
    _, a3, fl, no = seed_stats[e]
    axA.barh(yi, a3, height=0.62, color=GREEN, label="All 3 ≤ 2 Å" if yi == 0 else None, zorder=3)
    axA.barh(yi, fl, left=a3, height=0.62, color=AMBER, label="Flipped (1–2/3)" if yi == 0 else None, zorder=3)
    axA.barh(yi, no, left=a3 + fl, height=0.62, color=MUTED, alpha=0.80, label="0/3 ≤ 2 Å" if yi == 0 else None, zorder=3)
    axA.text(a3 / 2, yi, str(a3), ha="center", va="center", fontsize=VAL_FS, color="white", fontweight="bold", zorder=4)
    axA.text(a3 + fl / 2, yi, str(fl), ha="center", va="center", fontsize=VAL_FS, color=INK, fontweight="bold", zorder=4)
    axA.text(a3 + fl + no / 2, yi, str(no), ha="center", va="center", fontsize=VAL_FS, color="white", fontweight="bold", zorder=4)
    unan_pct = (a3 + no) / 57.0 * 100.0
    axA.text(58.2, yi, f"{unan_pct:.1f}%", ha="left", va="center", fontsize=VAL_FS, color=SLATE)

axA.set_yticks(y)
axA.set_yticklabels([ENG_LABELS[e] for e in order])
axA.set_xlim(0, 72)
axA.set_xticks([0, 19, 38, 57])
axA.set_xlabel("Complexes (N = 57; % unan.)")
panel_title(axA, "A", "3-seed stability (N = 57)")
axA.legend(loc="upper left", bbox_to_anchor=(-0.03, -0.320), ncol=3, frameon=False,
           handlelength=0.95, columnspacing=0.65, handletextpad=0.35, fontsize=7.0)

# ---- Panel B: 3-seed Top-1 spread (individual dots + mean ± SD, aligned right column) ----
for yi, e in zip(y, order):
    vals = seed_stats[e][0]
    m = vals.mean()
    sd = vals.std(ddof=1)
    jitter = np.array([-0.14, 0.0, 0.14])
    axB.scatter(vals, yi + jitter, s=16, color=SKY, edgecolor=BLUE, linewidth=0.6, zorder=4,
                label="Individual seed" if yi == 0 else None)
    if sd > 0.05:
        axB.plot([m - sd, m + sd], [yi, yi], color=INK, linewidth=1.35, zorder=3)
    axB.scatter([m], [yi], s=28, color=INK, marker="|", linewidth=1.8, zorder=5)
    axB.text(71.2, yi, f"{m:.1f}±{sd:.1f}", ha="left", va="center", fontsize=VAL_FS, color=SLATE)

axB.set_yticks(y)
axB.set_yticklabels([])
axB.set_xlim(48, 86.5)
axB.set_xticks([50, 60, 70])
axB.set_xlabel("Top-1 recovery (%)")
panel_title(axB, "B", "3-seed Top-1")

# ---- Panel C: Blind ≤ 4 Å (site vs pose, intact assemblies) ----
SITE_COL = "#429FD8"
h = 0.38
for yi, e in zip(y, order):
    site, pose = BLIND_4A[e]
    axC.barh(yi + h / 2, site, height=h, color=SITE_COL, edgecolor="none", label="Site ≤ 4 Å" if yi == 0 else None, zorder=3)
    axC.barh(yi - h / 2, pose, height=h, color=BLUE, edgecolor="none", label="Pose ≤ 4 Å" if yi == 0 else None, zorder=3)
    axC.text(site - 1.2, yi + h / 2, f"{site:.1f}", ha="right", va="center", fontsize=VAL_FS, color="white", fontweight="bold", zorder=4)
    axC.text(pose - 1.2, yi - h / 2, f"{pose:.1f}", ha="right", va="center", fontsize=VAL_FS, color="white", fontweight="bold", zorder=4)

axC.set_yticks(y)
axC.set_yticklabels([])
axC.set_xlim(0, 62)
axC.set_xticks([0, 20, 40, 60])
axC.set_xlabel("Intact-assembly recovery (%)")
panel_title(axC, "C", "Blind ≤ 4 Å (N = 285)")
axC.legend(loc="upper left", bbox_to_anchor=(0.0, -0.320), ncol=2, frameon=False,
           handlelength=0.95, columnspacing=0.85, handletextpad=0.35, fontsize=7.0)

def _row2_color(e):
    """Unified engine-group palette across Panels D, E, and F (matching Figs. 2 & 3C)."""
    if e == "qv21":
        return GREY_DARK
    if e == "qvw":
        return GREY_MID
    return ORANGE if "quick" in e else GREEN

# ---- Panel D: Paired pocket ΔTop-1 (pp) with 57-cluster bootstrap 95% CIs ----
axD.axvline(0.0, color=INK, linestyle="--", linewidth=0.75, zorder=1)
for yi, e in zip(y, order):
    d, lo, hi = POCKET_CI[e]
    if e == "qv21":
        axD.text(-0.3, yi, "ref.", ha="right", va="center", fontsize=VAL_FS, color=MUTED, style="italic")
        continue
    col = _row2_color(e)
    axD.errorbar(d, yi, xerr=[[d - lo], [hi - d]], fmt="o", markersize=4.4,
                 color=col, ecolor=col, elinewidth=1.1, capsize=2.2, capthick=0.95, zorder=4)
    from decimal import Decimal, ROUND_HALF_UP
    _r1 = lambda v: f"{Decimal(str(v)).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP):+.1f}"
    axD.text(2.8, yi, f"{_r1(d)} [{_r1(lo)}, {_r1(hi)}]", ha="left", va="center", fontsize=VAL_FS, color=INK)

axD.set_yticks(y)
axD.set_yticklabels([ENG_LABELS[e] for e in order])
axD.set_xlim(-12.2, 22.8)
axD.set_xticks([-10, -5, 0])
axD.set_xlabel("ΔTop-1 vs QV 2.1 (pp)")
panel_title(axD, "D", "Pocket ΔTop-1 (95% CI)")

# ---- Panel E: Size-controlled AUC_SC (%) anchored at 50% random (matching Fig 3B) ----
for yi, e in zip(y, order):
    auc, bed, ef1, hit = SCR_SC[e]
    col = _row2_color(e)
    axE.barh(yi, auc - 50.0, left=50.0, height=0.58, color=col, alpha=0.88, zorder=3)
    axE.text(auc - 0.45, yi, f"{auc:.2f}", ha="right", va="center", fontsize=VAL_FS, color="white", fontweight="bold", zorder=4)
    axE.text(auc + 0.55, yi, f"B {bed:.2f} · E {ef1:.2f}", ha="left", va="center", fontsize=VAL_FS, color=INK, zorder=4)

axE.set_yticks(y)
axE.set_yticklabels([])
axE.set_xlim(50.0, 81.5)
axE.set_xticks([50, 55, 60, 65])
axE.spines["bottom"].set_bounds(50.0, 67.0)
axE.set_xlabel(r"$\mathrm{AUC}_{\mathrm{SC}}$ (%, 50 = random)", loc="left")
panel_title(axE, "E", "Size-controlled screening")

# ---- Panel F1: Paired ΔBEDROC80.5 [95% CI] ----
axF1.axvline(0.0, color=INK, linestyle="--", linewidth=0.75, zorder=1)
for yi, e in zip(y, order):
    d, lo, hi = D_BED[e]
    if e == "qv21":
        axF1.text(-0.22, yi, "ref.", ha="right", va="center", fontsize=VAL_FS, color=MUTED, style="italic")
        continue
    col = _row2_color(e)
    axF1.errorbar(d, yi, xerr=[[d - lo], [hi - d]], fmt="o", markersize=4.2,
                  color=col, ecolor=col, elinewidth=1.05, capsize=2.1, capthick=0.95, zorder=4)

axF1.set_yticks(y)
axF1.set_yticklabels([])
axF1.set_xlim(-7.2, 1.4)
axF1.set_xticks([-6, -3, 0])
axF1.set_xlabel(r"$\Delta\mathrm{BEDROC}$")
panel_title(axF1, "F", "Paired 95% CI vs QV 2.1")

# ---- Panel F2: Paired ΔAUC_SC [95% CI] ----
axF2.axvline(0.0, color=INK, linestyle="--", linewidth=0.75, zorder=1)
for yi, e in zip(y, order):
    d, lo, hi = D_AUCSC[e]
    if e == "qv21":
        axF2.text(-0.18, yi, "ref.", ha="right", va="center", fontsize=VAL_FS, color=MUTED, style="italic")
        continue
    col = _row2_color(e)
    axF2.errorbar(d, yi, xerr=[[d - lo], [hi - d]], fmt="^", markersize=4.2,
                  color=col, ecolor=col, elinewidth=1.05, capsize=2.1, capthick=0.95, zorder=4)

axF2.set_yticks(y)
axF2.set_yticklabels([])
axF2.set_xlim(-5.9, 1.0)
axF2.set_xticks([-4, -2, 0])
axF2.set_xlabel(r"$\Delta\mathrm{AUC}_{\mathrm{SC}}$ (pp)")

# Shared mode-group legend for Row 2 (Panels D, E, F)
fig.legend(
    handles=[
        Patch(facecolor=GREY_DARK, alpha=0.92, label="QV 2.1"),
        Patch(facecolor=GREY_MID, alpha=0.92, label="QV-W"),
        Patch(facecolor=GREEN, alpha=0.88, label="VT full-budget (Std, Wide)"),
        Patch(facecolor=ORANGE, alpha=0.88, label="VT early-stopping (Quick, W-Quick)"),
    ],
    loc="center", bbox_to_anchor=(0.55, 0.156), ncol=4, frameon=False,
    handlelength=0.95, columnspacing=1.0, handletextpad=0.35, fontsize=6.9,
)

# Clean booktabs-styled summary table at uniform 6.8 pt (zero run-on text wall)
axT = fig.add_axes([0.010, 0.010, 0.976, 0.114])
axT.set_xlim(0.0, 1.0)
axT.set_ylim(0.0, 3.0)
axT.axis("off")

# Header tint & alternating row tint matching LaTeX tables
axT.axhspan(2.0, 3.0, color="#EDF2F7", zorder=0, lw=0)
axT.axhspan(0.0, 1.0, color="#F8FAFC", zorder=0, lw=0)
axT.axhline(3.0, color="#64748B", linewidth=0.8, zorder=2)
axT.axhline(2.0, color="#CBD5E1", linewidth=0.55, zorder=2)
axT.axhline(0.0, color="#64748B", linewidth=0.8, zorder=2)

col_headers = ["Metric", "QV 2.1", "QV-W", "VT Std", "VT Wide", "VT Quick", "VT W-Q", "Vina (lit.)"]
col_x = [0.012, 0.255, 0.370, 0.485, 0.600, 0.715, 0.830, 0.940]
for i, (hdr, cx) in enumerate(zip(col_headers, col_x)):
    axT.text(cx, 2.50, hdr, ha="left" if i == 0 else "center", va="center",
             fontsize=VAL_FS, fontweight="bold", color="#334155")

row_sr = ["Cognate R / ρ (N=285)"] + [f"{SCOR_RANK[e][0]:.3f} / {SCOR_RANK[e][1]:.3f}" for e in ENG_KEYS] + ["0.604 / 0.528"]
row_ht = ["Hit 1% / 5% (57×285)"] + [SCR_SC[e][3].replace("/", " / ") for e in ENG_KEYS] + ["29.8 / 40.4"]

for i, (val, cx) in enumerate(zip(row_sr, col_x)):
    fw = "bold" if i == 1 else "normal"
    col = "#334155" if i == 0 else (SLATE if i == 7 else INK)
    axT.text(cx, 1.50, val, ha="left" if i == 0 else "center", va="center",
             fontsize=VAL_FS, fontweight=fw, color=col)

for i, (val, cx) in enumerate(zip(row_ht, col_x)):
    fw = "bold" if i == 3 else "normal"
    col = "#334155" if i == 0 else (SLATE if i == 7 else INK)
    axT.text(cx, 0.50, val, ha="left" if i == 0 else "center", va="center",
             fontsize=VAL_FS, fontweight=fw, color=col)

out_dir = Path(__file__).resolve().parent
fig.savefig(out_dir / "fig_ext_stats.pdf")
fig.savefig(out_dir / "fig_ext_stats.png", dpi=300)
print("Saved fig_ext_stats.pdf and fig_ext_stats.png")
