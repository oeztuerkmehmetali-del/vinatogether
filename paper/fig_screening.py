"""Publication Figure 3: Screening & Scoring Power across 6 engines (CASF-2016, N = 285).
Unified Nature/Bioinformatics typography (Liberation Sans = Arial/Helvetica, TrueType embedded)
and Wong color-blind-safe palette matching schematic Figures 1 & 4.
"""
import json
from pathlib import Path
import numpy as np, pandas as pd, matplotlib
from scipy import stats
matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams.update({
    "font.family": "sans-serif",
    "font.sans-serif": ["Liberation Sans", "Arial", "Helvetica"],
    "pdf.fonttype": 42,
    "ps.fonttype": 42,
    "font.size": 8.0,
    "axes.labelsize": 7.8,
    "xtick.labelsize": 7.0,
    "ytick.labelsize": 7.1,
    "legend.fontsize": 6.3,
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
SKY = "#56B4E9"
GREEN = "#009E73"
ORANGE = "#D55E00"

ENGINE_LABELS = {
    "qv21": "QV 2.1",
    "qvw": "QV-W",
    "vt_std": "VT Standard",
    "vt_w": "VT Wide",
    "vt_std_quick": "VT Quick",
    "vt_w_quick": "VT Wide-Quick",
}

PAPER_DIR = Path(__file__).resolve().parent
REPORTS_DIR = PAPER_DIR.parent / "benchmarks" / "casf2016" / "results"

with open(REPORTS_DIR / "cognate_pocket_e8_t1.json") as f:
    cognate_map = {x["engine"]: x for x in json.load(f)}

with open(REPORTS_DIR / "screening_pocket_e8_t1.json") as f:
    screening_map = {x["engine"]: x for x in json.load(f)}

engines_order = ["qv21", "qvw", "vt_std", "vt_w", "vt_std_quick", "vt_w_quick"]

fig = plt.figure(figsize=(6.9, 2.85))

axA = fig.add_axes([0.108, 0.27, 0.172, 0.59])
axB = fig.add_axes([0.300, 0.27, 0.265, 0.59])
axC1 = fig.add_axes([0.732, 0.27, 0.120, 0.59])
axC2 = fig.add_axes([0.867, 0.27, 0.120, 0.59])

# ==========================================
# Panel A: Scoring & cluster ranking (N = 285, cognate; 5,000-resample 95% bootstrap CIs)
# ==========================================
RUNS_DIR = PAPER_DIR.parent / "benchmarks" / "casf2016" / "runs"
y_pos = np.arange(len(engines_order))
pear_rs = [cognate_map[e]["pear_r"] for e in engines_order]
spear_s = [cognate_map[e]["rk_raw"][0] for e in engines_order]
pear_err_lo, pear_err_hi = [], []
spear_err_lo, spear_err_hi = [], []

for idx_e, e in enumerate(engines_order):
    cdir = Path(cognate_map[e]["run_dir"])
    if not cdir.exists():
        cdir = RUNS_DIR / Path(cognate_map[e]["name"])
    cdf = pd.read_csv(cdir / "scores.tsv", sep="\t")
    clusters = [(g["logka"].to_numpy(float), -g["score"].to_numpy(float)) for _, g in cdf.groupby("target")]
    n_cl = len(clusters)
    rng_r = np.random.default_rng(20260101)
    cl_idx = rng_r.integers(0, n_cl, size=(5000, n_cl))
    cl_ex = np.array([c[0] for c in clusters])
    cl_pr = np.array([c[1] for c in clusters])
    ex = cl_ex[cl_idx].reshape(5000, -1)
    pr = cl_pr[cl_idx].reshape(5000, -1)
    ex = ex - ex.mean(axis=1, keepdims=True)
    pr = pr - pr.mean(axis=1, keepdims=True)
    r_boot = (ex * pr).sum(axis=1) / np.sqrt((ex ** 2).sum(axis=1) * (pr ** 2).sum(axis=1))
    r_lo, r_hi = np.percentile(r_boot, [2.5, 97.5])
    pear_err_lo.append(pear_rs[idx_e] - r_lo)
    pear_err_hi.append(r_hi - pear_rs[idx_e])

    sp_arr = np.array([
        0.0 if (np.std(g["logka"]) == 0 or np.std(g["score"]) == 0)
        else float(stats.spearmanr(g["logka"], -g["score"]).statistic)
        for _, g in cdf.groupby("target")
    ])
    rng_s = np.random.default_rng(20260101)
    sp_boot = sp_arr[rng_s.integers(0, len(sp_arr), size=(5000, len(sp_arr)))].mean(axis=1)
    sp_lo, sp_hi = np.percentile(sp_boot, [2.5, 97.5])
    spear_err_lo.append(spear_s[idx_e] - sp_lo)
    spear_err_hi.append(sp_hi - spear_s[idx_e])

width = 0.37
err_kw = dict(ecolor=INK, elinewidth=0.75, capsize=1.7, capthick=0.75)
axA.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
axA.barh(y_pos - width / 2, pear_rs, width, xerr=[pear_err_lo, pear_err_hi], error_kw=err_kw,
         label="Scoring (Pearson R)", color=BLUE, edgecolor="none", zorder=3)
axA.barh(y_pos + width / 2, spear_s, width, xerr=[spear_err_lo, spear_err_hi], error_kw=err_kw,
         label="Ranking (Spearman ρ)", color=ORANGE, edgecolor="none", zorder=3)

axA.set_yticks(y_pos)
axA.set_yticklabels([ENGINE_LABELS[e] for e in engines_order])
axA.invert_yaxis()
axA.set_xlim(0.25, 0.68)
axA.set_xticks([0.3, 0.4, 0.5, 0.6])
axA.set_xlabel("Correlation coefficient")
axA.set_title("A   Scoring & ranking", loc="left", fontweight="bold", fontsize=8.4, pad=8)
axA.legend(frameon=False, fontsize=6.2, loc="upper center", bbox_to_anchor=(0.5, -0.22), ncol=1, handlelength=1.0, handletextpad=0.4)
for sp in ("top", "right"):
    axA.spines[sp].set_visible(False)

# ==========================================
# Panel B: Forward screening (anchored at 50% random ROC-AUC baseline; 57-target 95% bootstrap CIs)
# ==========================================
aucs = [screening_map[e]["enrichment"]["AUC"] for e in engines_order]
auc_sc = [screening_map[e]["enrichment"]["AUC_sizecorr"] for e in engines_order]
ef1s = [screening_map[e]["enrichment"]["EF1"] for e in engines_order]
bedrocs = [screening_map[e]["enrichment"]["BEDROC"] for e in engines_order]
auc_err_lo, auc_err_hi = [], []
sc_err_lo, sc_err_hi = [], []

for idx_e, e in enumerate(engines_order):
    sdir = Path(screening_map[e]["run_dir"])
    if not sdir.exists():
        sdir = RUNS_DIR / Path(screening_map[e]["name"])
    edf = pd.read_csv(sdir / "enrichment_per_target.tsv", sep="\t")
    rng_t = np.random.default_rng(20260101)
    t_idx = rng_t.integers(0, len(edf), size=(5000, len(edf)))
    a_lo, a_hi = np.percentile(edf["AUC"].to_numpy()[t_idx].mean(axis=1), [2.5, 97.5])
    s_lo, s_hi = np.percentile(edf["AUC_sizecorr"].to_numpy()[t_idx].mean(axis=1), [2.5, 97.5])
    auc_err_lo.append(aucs[idx_e] - a_lo)
    auc_err_hi.append(a_hi - aucs[idx_e])
    sc_err_lo.append(auc_sc[idx_e] - s_lo)
    sc_err_hi.append(s_hi - auc_sc[idx_e])

x = np.arange(len(engines_order))
width_b = 0.37

axB.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
axB.axvline(50.0, color="#687382", linestyle="--", linewidth=0.75, zorder=1)
axB.barh(x - width_b / 2, aucs, width_b, xerr=[auc_err_lo, auc_err_hi], error_kw=err_kw,
         label="ROC-AUC (%)", color=GREEN, edgecolor="none", zorder=3)
axB.barh(x + width_b / 2, auc_sc, width_b, xerr=[sc_err_lo, sc_err_hi], error_kw=err_kw,
         label="Size-corr. AUC (%)", color=SKY, edgecolor="none", zorder=3)

axB.set_yticks(x)
axB.set_yticklabels([])
axB.invert_yaxis()
axB.set_xlim(50, 92.5)
axB.set_xticks([50, 55, 60, 65, 70])
axB.set_xlabel("ROC-AUC (%, 50 = random)")
axB.set_title("B   Forward screening (57 × 285)", loc="left", fontweight="bold", fontsize=8.4, pad=8)

for idx, (ef1, bed) in enumerate(zip(ef1s, bedrocs)):
    axB.text(70.8, idx, f"EF1%: {ef1 + 1e-9:.1f} | BEDROC: {bed + 1e-9:.1f}", va="center", ha="left", fontsize=5.5, color="#2B313B", fontweight="bold")

axB.legend(frameon=False, fontsize=6.2, loc="upper center", bbox_to_anchor=(0.5, -0.22), ncol=1, handlelength=1.0, handletextpad=0.4)
for sp in ("top", "right"):
    axB.spines[sp].set_visible(False)

# ==========================================
# Panel C: Separate-unit paired difference forest plots vs QV 2.1 (all 5 arms incl. QV-W)
# ==========================================
paired_df = pd.read_csv(REPORTS_DIR / "screening_pocket_e8_t1_paired.tsv", sep="\t")
auc_paired = paired_df[(paired_df["metric"] == "AUC") & (paired_df["arm"] != "qv21")]
ef1_paired = paired_df[(paired_df["metric"] == "EF1") & (paired_df["arm"] != "qv21")]

arm_order = ["qvw", "vt_std", "vt_w", "vt_std_quick", "vt_w_quick"]
arm_labels = ["QV-W (0.6×)", "VT Standard (1.7×)", "VT Wide (1.4×)", "VT Quick (4.5×)", "VT Wide-Quick (3.9×)"]
y_c = np.arange(len(arm_order))

for ax in (axC1, axC2):
    ax.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
    ax.axvline(0, color="#687382", linestyle="--", linewidth=0.85, zorder=1)
    for sp in ("top", "right"):
        ax.spines[sp].set_visible(False)

for idx, arm in enumerate(arm_order):
    r_auc = auc_paired[auc_paired["arm"] == arm].iloc[0]
    r_ef1 = ef1_paired[ef1_paired["arm"] == arm].iloc[0]
    axC1.errorbar(
        r_auc["mean_diff"], idx,
        xerr=[[r_auc["mean_diff"] - r_auc["ci_lo"]], [r_auc["ci_hi"] - r_auc["mean_diff"]]],
        fmt="o", markersize=4.5, color=BLUE, ecolor=BLUE, elinewidth=1.15, capsize=2.6, zorder=3,
    )
    axC2.errorbar(
        r_ef1["mean_diff"], idx,
        xerr=[[r_ef1["mean_diff"] - r_ef1["ci_lo"]], [r_ef1["ci_hi"] - r_ef1["mean_diff"]]],
        fmt="^", markersize=4.8, color=ORANGE, ecolor=ORANGE, elinewidth=1.15, capsize=2.6, zorder=3,
    )

axC1.set_yticks(y_c)
axC1.set_yticklabels(arm_labels, fontsize=6.5)
axC1.invert_yaxis()
axC1.set_xlim(-4.3, 1.0)
axC1.set_xticks([-4, -2, 0])
axC1.set_xlabel("Δ ROC-AUC (pp)")
axC1.set_title("C   Paired diff. vs QV 2.1", loc="left", fontweight="bold", fontsize=8.4, pad=8)

axC2.set_yticks(y_c)
axC2.set_yticklabels([])
axC2.invert_yaxis()
axC2.set_xlim(-4.3, 2.2)
axC2.set_xticks([-4, -2, 0, 2])
axC2.set_xlabel("Δ EF1% (fold)")

axC1.plot([], [], "o", markersize=4.5, color=BLUE, label="Δ ROC-AUC (pp)")
axC2.plot([], [], "^", markersize=4.8, color=ORANGE, label="Δ EF1% (fold)")
axC1.legend(frameon=False, fontsize=6.1, loc="upper center", bbox_to_anchor=(0.55, -0.22), ncol=1, handlelength=1.0, handletextpad=0.35)
axC2.legend(frameon=False, fontsize=6.1, loc="upper center", bbox_to_anchor=(0.5, -0.22), ncol=1, handlelength=1.0, handletextpad=0.35)

fig.savefig(PAPER_DIR / "fig_screening.pdf", bbox_inches="tight")
fig.savefig(PAPER_DIR / "fig_screening.png", dpi=350, bbox_inches="tight")
print("Successfully regenerated fig_screening.pdf and fig_screening.png")
