"""Generate Figure 2 (fig_costpose.pdf and fig_costpose.png) for the VinaTogether paper.
Paper target: Figure 2A–C (reads benchmarks/casf2016/{inputs/prep_timings.tsv,runs/cognate_pocket_e8_t1,runs/rep57_blind_e16_t6,results/scaling_blind_e16.json}).
Unified Nature/Bioinformatics typography (Liberation Sans = Arial/Helvetica, TrueType embedded)
and Wong color-blind-safe palette matching schematic Figures 1 & 4.
"""
import json
from pathlib import Path
import numpy as np, pandas as pd, matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.transforms import offset_copy

def panel_title(ax, letter, title, size=9.2, y=1.045):
    """Nature-style panel header: bold panel letter + regular title (matching Figures 1 & 4)."""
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
    "font.size": 8.6,
    "axes.labelsize": 8.6,
    "xtick.labelsize": 7.8,
    "ytick.labelsize": 7.8,
    "legend.fontsize": 7.2,
    "axes.linewidth": 0.75,
    "xtick.major.width": 0.7,
    "ytick.major.width": 0.7,
    "xtick.major.size": 3.2,
    "ytick.major.size": 3.2,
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

OUT_DIR = Path(__file__).resolve().parent
BENCH_DIR = OUT_DIR.parent / "benchmarks" / "casf2016"

with open(BENCH_DIR / "results" / "cognate_pocket_e8_t1.json") as f:
    cog_pocket = {r["engine"]: r for r in json.load(f)}
with open(BENCH_DIR / "results" / "rep57_blind_e16_t6.json") as f:
    rep_blind6 = {r["engine"]: r for r in json.load(f)}

def wilson_err(pct_list, n_list):
    """95% Wilson score interval Asymmetric error arrays [low_err, high_err] in percentage points."""
    z = 1.95996
    lo_e, hi_e = [], []
    for pct, n in zip(pct_list, n_list):
        p = pct / 100.0
        denom = 1.0 + z * z / n
        center = (p + z * z / (2.0 * n)) / denom
        half = (z * np.sqrt((p * (1.0 - p) + z * z / (4.0 * n)) / n)) / denom
        lo_e.append(max(0.0, pct - 100.0 * (center - half)))
        hi_e.append(max(0.0, 100.0 * (center + half) - pct))
    return np.array([lo_e, hi_e])

fig = plt.figure(figsize=(6.9, 3.25))

axA = fig.add_axes([0.072, 0.20, 0.242, 0.69])
axB = fig.add_axes([0.376, 0.20, 0.232, 0.69])
axC = fig.add_axes([0.725, 0.20, 0.258, 0.69])

# ==========================================
# Panel A: Speed vs Top-1 pose accuracy (N = 285, with 95% bootstrap CIs)
# ==========================================
eng_keys = ["qv21", "qvw", "vt_std", "vt_w", "vt_std_quick", "vt_w_quick"]
labels = ["QV 2.1", "QV-W", "VT Standard (1.7×)", "VT Wide (1.3×)", "VT Quick (4.4×)", "VT Wide-Quick (3.6×)"]
colors = [GREY_DARK, GREY_MID, BLUE, PURPLE, GREEN, ORANGE]

axA.grid(axis="y", color="#EBEEF2", linewidth=0.55, zorder=0)

for ek, lbl, col in zip(eng_keys, labels, colors):
    r = cog_pocket[ek]
    rt = r["mean_wall_s"]
    t1 = r["top1_pct"]
    run_dir = BENCH_DIR / "runs" / "cognate_pocket_e8_t1" / ek
    rdf = pd.read_csv(run_dir / "rmsds.tsv", sep="\t")
    sdf = pd.read_csv(run_dir / "scores.tsv", sep="\t")
    cl_t1 = rdf.groupby("target")["rmsd_top1"].apply(lambda s: 100.0 * (s <= 2.0).mean())
    cl_rt = sdf.groupby("target")["wall_s"].mean().reindex(cl_t1.index)
    rng_a = np.random.default_rng(20260101)
    idx = rng_a.integers(0, len(cl_t1), size=(5000, len(cl_t1)))
    ci_lo, ci_hi = np.percentile(cl_t1.to_numpy()[idx].mean(axis=1), [2.5, 97.5])
    rt_lo, rt_hi = np.percentile(cl_rt.to_numpy()[idx].mean(axis=1), [2.5, 97.5])
    axA.errorbar(
        rt, t1,
        xerr=[[rt - rt_lo], [rt_hi - rt]],
        yerr=[[t1 - ci_lo], [ci_hi - t1]],
        fmt="o", markersize=5.4, color=col, markeredgecolor="white", markeredgewidth=0.65,
        ecolor=col, elinewidth=0.8, capsize=1.8, alpha=0.92, zorder=3,
    )
    halo = {"boxstyle": "round,pad=0.12", "facecolor": "white", "edgecolor": "none", "alpha": 0.92}
    if ek == "qv21":
        axA.annotate("QV 2.1\n(1.0×)", (rt, ci_hi), xytext=(0, 3), textcoords="offset points", fontsize=6.9, ha="center", va="bottom", color=col, fontweight="bold", bbox=halo, zorder=5)
    elif ek == "qvw":
        axA.annotate("QV-W\n(0.6×)", (rt, ci_lo), xytext=(0, -4), textcoords="offset points", fontsize=6.9, ha="center", va="top", color=col, fontweight="bold", bbox=halo, zorder=5)
    elif ek == "vt_std":
        axA.annotate("VT Std\n(1.7×)", (rt, t1), xytext=(-5, 16), textcoords="offset points", fontsize=6.9, ha="right", color=col, fontweight="bold", bbox=halo, zorder=5)
    elif ek == "vt_w":
        axA.annotate("VT Wide\n(1.3×)", (rt, ci_lo), xytext=(0, -4), textcoords="offset points", fontsize=6.9, ha="center", va="top", color=col, fontweight="bold", bbox=halo, zorder=5)
    elif ek == "vt_std_quick":
        axA.annotate("VT Quick\n(4.4×)", (rt, t1), xytext=(4, -35), textcoords="offset points", fontsize=6.9, ha="left", color=col, fontweight="bold", bbox=halo, zorder=5)
    else:
        axA.annotate("VT W-Quick\n(3.6×)", (rt, ci_hi), xytext=(0, 3), textcoords="offset points", fontsize=6.9, ha="center", va="bottom", color=col, fontweight="bold", bbox=halo, zorder=5)

axA.set_xscale("log")
axA.set_xlim(2.3, 41)
axA.set_xticks([3, 5, 10, 25])
axA.set_xticklabels(["3", "5", "10", "25"])
axA.minorticks_off()
axA.set_xlabel("Mean single-core runtime (s, log scale)")
axA.set_ylabel("Top-1 pose accuracy (≤ 2 Å, %)")
panel_title(axA, "A", "Speed vs accuracy")
axA.set_ylim(45.5, 75.5)
for sp in ("top", "right"):
    axA.spines[sp].set_visible(False)

# ==========================================
# Panel B: Pocket accuracy by ligand flexibility (loaded dynamically; 5,000-resample 57-family cluster bootstrap 95% CIs)
# ==========================================
x = np.arange(3)
width = 0.132
pt_df = pd.read_csv(BENCH_DIR / "inputs" / "prep_timings.tsv", sep="\t")
rot_map = dict(zip(pt_df["pdb"], pt_df["lig_rot"].astype(int)))
def _bin_idx(r):
    return 0 if r <= 4 else (1 if r <= 9 else 2)

panel_b_specs = [
    (-2.5, "qv21", "QV 2.1", GREY_DARK),
    (-1.5, "qvw", "QV-W", GREY_MID),
    (-0.5, "vt_std", "VT Standard", BLUE),
    (+0.5, "vt_w", "VT Wide", PURPLE),
    (+1.5, "vt_std_quick", "VT Quick", GREEN),
    (+2.5, "vt_w_quick", "VT Wide-Quick", ORANGE),
]
n_bins = None
series = []
for mult, ek, lbl, col in panel_b_specs:
    rdf = pd.read_csv(BENCH_DIR / "runs" / "cognate_pocket_e8_t1" / ek / "rmsds.tsv", sep="\t")
    rdf["bin"] = rdf["lig_pdb"].map(rot_map).map(_bin_idx)
    rdf["hit"] = (rdf["rmsd_top1"] <= 2.0).astype(float)
    counts = [int((rdf["bin"] == b).sum()) for b in range(3)]
    hits = [int(((rdf["bin"] == b) & (rdf["hit"] == 1.0)).sum()) for b in range(3)]
    if n_bins is None:
        n_bins = counts
    assert counts == [115, 125, 45], f"{ek}: unexpected strata counts {counts}"
    vals = [100.0 * h / c for h, c in zip(hits, counts)]
    # 57-family cluster bootstrap (resampling protein families with replacement accounts for ICC ~ 0.25)
    targets = sorted(rdf["target"].unique())
    lo_e, hi_e = [], []
    rng_b = np.random.default_rng(20260101)
    cl_idx = rng_b.integers(0, len(targets), size=(5000, len(targets)))
    for b in range(3):
        sub = rdf[rdf["bin"] == b]
        c_hit = sub.groupby("target")["hit"].sum().reindex(targets, fill_value=0.0).to_numpy()
        c_cnt = sub.groupby("target")["hit"].count().reindex(targets, fill_value=0.0).to_numpy()
        num = c_hit[cl_idx].sum(axis=1)
        den = c_cnt[cl_idx].sum(axis=1)
        valid = den > 0
        boot = 100.0 * num[valid] / den[valid]
        lo, hi = np.percentile(boot, [2.5, 97.5])
        lo_e.append(max(0.0, vals[b] - lo))
        hi_e.append(max(0.0, hi - vals[b]))
    series.append((mult, vals, np.array([lo_e, hi_e]), lbl, col))

axB.grid(axis="y", color="#EBEEF2", linewidth=0.55, zorder=0)
for mult, vals, errs, lbl, col in series:
    axB.bar(
        x + mult * width, vals, width, label=lbl, color=col,
        yerr=errs, error_kw={"elinewidth": 0.65, "ecolor": "#2B313B", "capsize": 1.3, "capthick": 0.65},
        zorder=3,
    )

axB.set_xticks(x)
axB.set_xticklabels(["0–4\n(n = 115)", "5–9\n(n = 125)", "10+\n(n = 45)"])
axB.set_xlabel("Rotatable bonds")
axB.set_ylabel("Top-1 accuracy (%)")
panel_title(axB, "B", "Accuracy by rotatable bonds")
axB.set_ylim(0, 106)
axB.legend(frameon=False, fontsize=6.9, loc="upper right", ncol=2, columnspacing=0.55, handlelength=0.9, handletextpad=0.3, borderpad=0.1)
for sp in ("top", "right"):
    axB.spines[sp].set_visible(False)

# ==========================================
# Panel C: Six-core scaling (N = 57 reps, Blind, with SEM dispersion bars)
# ==========================================
engines = ["QV 2.1", "QV-W", "VT Standard", "VT Wide", "VT Quick", "VT Wide-Quick"]
grid_s = [rep_blind6[e]["mean_grid_s"] for e in eng_keys]
totals = [rep_blind6[e]["mean_wall_s"] for e in eng_keys]
search_io_s = [t - g for t, g in zip(totals, grid_s)]
sems = []
for e in eng_keys:
    df = pd.read_csv(BENCH_DIR / "runs" / "rep57_blind_e16_t6" / e / "scores.tsv", sep="\t")
    w = df["wall_s"].dropna().to_numpy(dtype=float)
    sems.append(float(np.std(w, ddof=1) / np.sqrt(len(w))))

y_pos = np.arange(len(engines))
axC.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
axC.barh(y_pos, grid_s, height=0.66, color=GREY_MID, label="Grid setup", zorder=3)
axC.barh(
    y_pos, search_io_s, height=0.66, left=grid_s, color=BLUE, label="Search + I/O",
    xerr=sems, error_kw={"elinewidth": 0.8, "ecolor": "#1F242B", "capsize": 2.0, "capthick": 0.75},
    zorder=3,
)

for i, (tot, sem) in enumerate(zip(totals, sems)):
    axC.text(tot + sem + 0.24, y_pos[i], f"{tot:.2f} s", va="center", ha="left", fontsize=7.3, fontweight="bold", color=INK)

axC.set_yticks(y_pos)
axC.set_yticklabels(engines)
axC.invert_yaxis()
axC.set_xlim(0, 13.5)
axC.set_xlabel("6-core blind time (s, mean ± SEM)", fontsize=8.3)
panel_title(axC, "C", "Six-core scaling")
axC.legend(frameon=False, fontsize=7.2, loc="lower right", handlelength=1.0, handletextpad=0.35, borderpad=0.2)
for sp in ("top", "right"):
    axC.spines[sp].set_visible(False)

fig.savefig(OUT_DIR / "fig_costpose.pdf", bbox_inches="tight", pad_inches=0.04)
fig.savefig(OUT_DIR / "fig_costpose.png", dpi=350, bbox_inches="tight", pad_inches=0.04)
print("Successfully generated fig_costpose.pdf and fig_costpose.png")
