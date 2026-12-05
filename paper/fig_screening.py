"""Publication Figure 3: Screening & Scoring Power across 6 engines (CASF-2016, N = 285).
Unified Nature/Bioinformatics typography (Liberation Sans = Arial/Helvetica, TrueType embedded)
and Wong color-blind-safe palette matching schematic Figures 1 & 4.
"""
import numpy as np, matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd
import json

plt.rcParams.update({
    "font.family": "sans-serif",
    "font.sans-serif": ["Liberation Sans", "Arial", "Helvetica"],
    "pdf.fonttype": 42,
    "ps.fonttype": 42,
    "font.size": 8.0,
    "axes.labelsize": 8.0,
    "xtick.labelsize": 7.2,
    "ytick.labelsize": 7.2,
    "legend.fontsize": 6.5,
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

with open("/home/mehmet/projects/bioinformatics/docking/casf2016/reports/cognate_pocket_e8_t1.json") as f:
    cognate_map = {x["engine"]: x for x in json.load(f)}

with open("/home/mehmet/projects/bioinformatics/docking/casf2016/reports/screening_pocket_e8_t1.json") as f:
    screening_map = {x["engine"]: x for x in json.load(f)}

engines_order = ["qv21", "qvw", "vt_std", "vt_w", "vt_std_quick", "vt_w_quick"]

fig = plt.figure(figsize=(6.9, 2.8))

axA = fig.add_axes([0.105, 0.28, 0.19, 0.58])
axB = fig.add_axes([0.34, 0.28, 0.255, 0.58])
axC = fig.add_axes([0.77, 0.28, 0.215, 0.58])

# ==========================================
# Panel A: Scoring & cluster ranking (N = 285, cognate)
# ==========================================
y_pos = np.arange(len(engines_order))
pear_rs = [cognate_map[e]["pear_r"] for e in engines_order]
spear_s = [cognate_map[e]["rk_raw"][0] for e in engines_order]

width = 0.37
axA.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
axA.barh(y_pos - width / 2, pear_rs, width, label="Scoring (Pearson R)", color=BLUE, edgecolor="none", zorder=3)
axA.barh(y_pos + width / 2, spear_s, width, label="Ranking (Spearman ρ)", color=ORANGE, edgecolor="none", zorder=3)

axA.set_yticks(y_pos)
axA.set_yticklabels([ENGINE_LABELS[e] for e in engines_order])
axA.invert_yaxis()
axA.set_xlim(0.35, 0.62)
axA.set_xlabel("Correlation coefficient")
axA.set_title("A   Scoring & ranking", loc="left", fontweight="bold", fontsize=8.5, pad=8)
axA.legend(frameon=False, fontsize=6.3, loc="upper center", bbox_to_anchor=(0.5, -0.23), ncol=1, handlelength=1.0, handletextpad=0.4)
for sp in ("top", "right"):
    axA.spines[sp].set_visible(False)

# ==========================================
# Panel B: Forward screening (ROC-AUC & Size-corr AUC + text callouts)
# ==========================================
aucs = [screening_map[e]["enrichment"]["AUC"] for e in engines_order]
auc_sc = [screening_map[e]["enrichment"]["AUC_sizecorr"] for e in engines_order]
ef1s = [screening_map[e]["enrichment"]["EF1"] for e in engines_order]
bedrocs = [screening_map[e]["enrichment"]["BEDROC"] for e in engines_order]

x = np.arange(len(engines_order))
width_b = 0.37

axB.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
axB.barh(x - width_b / 2, aucs, width_b, label="ROC-AUC (%)", color=GREEN, edgecolor="none", zorder=3)
axB.barh(x + width_b / 2, auc_sc, width_b, label="Size-corr. AUC (%)", color=SKY, edgecolor="none", zorder=3)

axB.set_yticks(x)
axB.set_yticklabels([])
axB.invert_yaxis()
axB.set_xlim(55, 79.5)
axB.set_xlabel("ROC-AUC (%)")
axB.set_title("B   Forward screening (57 × 285)", loc="left", fontweight="bold", fontsize=8.5, pad=8)

for idx, (ef1, bed) in enumerate(zip(ef1s, bedrocs)):
    axB.text(65.7, idx, f"EF1%: {ef1:.1f}  |  BED: {bed:.1f}", va="center", ha="left", fontsize=5.9, color="#2B313B", fontweight="bold")

axB.legend(frameon=False, fontsize=6.3, loc="upper center", bbox_to_anchor=(0.5, -0.23), ncol=1, handlelength=1.0, handletextpad=0.4)
for sp in ("top", "right"):
    axB.spines[sp].set_visible(False)

# ==========================================
# Panel C: Paired difference forest plot vs QV2.1 (AUC & EF1%)
# ==========================================
paired_df = pd.read_csv("/home/mehmet/projects/bioinformatics/docking/casf2016/reports/screening_pocket_e8_t1_paired.tsv", sep="\t")
auc_paired = paired_df[(paired_df["metric"] == "AUC") & (paired_df["arm"] != "qv21")]
ef1_paired = paired_df[(paired_df["metric"] == "EF1") & (paired_df["arm"] != "qv21")]

arm_order = ["vt_std", "vt_w", "vt_std_quick", "vt_w_quick"]
y_c = np.arange(len(arm_order))

axC.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
axC.axvline(0, color="#687382", linestyle="--", linewidth=0.85, zorder=1)

for idx, arm in enumerate(arm_order):
    row_auc = auc_paired[auc_paired["arm"] == arm].iloc[0]
    row_ef1 = ef1_paired[ef1_paired["arm"] == arm].iloc[0]

    axC.errorbar(
        row_auc["mean_diff"], idx - 0.13,
        xerr=[[row_auc["mean_diff"] - row_auc["ci_lo"]], [row_auc["ci_hi"] - row_auc["mean_diff"]]],
        fmt="o", markersize=4.6, color=BLUE, ecolor=BLUE, elinewidth=1.2, capsize=2.8, zorder=3,
    )
    axC.errorbar(
        row_ef1["mean_diff"], idx + 0.13,
        xerr=[[row_ef1["mean_diff"] - row_ef1["ci_lo"]], [row_ef1["ci_hi"] - row_ef1["mean_diff"]]],
        fmt="^", markersize=5.0, color=ORANGE, ecolor=ORANGE, elinewidth=1.2, capsize=2.8, zorder=3,
    )

axC.set_yticks(y_c)
axC.set_yticklabels(["VT Std (1.7×)", "VT Wide (1.4×)", "VT Quick (4.5×)", "VT W-Quick (3.9×)"])
axC.invert_yaxis()
axC.set_xlim(-4.5, 2.5)
axC.set_xlabel("Δ vs QV 2.1 (AUC pp / EF1%)")
axC.set_title("C   Paired diff. & speed-up", loc="left", fontweight="bold", fontsize=8.5, pad=8)

axC.plot([], [], "o", markersize=4.6, color=BLUE, label="Δ ROC-AUC")
axC.plot([], [], "^", markersize=5.0, color=ORANGE, label="Δ EF1%")
axC.legend(frameon=False, fontsize=6.3, loc="upper center", bbox_to_anchor=(0.5, -0.23), ncol=1, handlelength=1.0, handletextpad=0.4)

for sp in ("top", "right"):
    axC.spines[sp].set_visible(False)

fig.savefig("/home/mehmet/projects/bioinformatics/docking/sharevina_paper/fig_screening.pdf", bbox_inches="tight")
fig.savefig("/home/mehmet/projects/bioinformatics/docking/sharevina_paper/fig_screening.png", dpi=350, bbox_inches="tight")
print("Successfully regenerated fig_screening.pdf and fig_screening.png")
