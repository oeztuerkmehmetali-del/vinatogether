"""Generate Figure 3 (fig_screening.pdf and fig_screening.png) for the VinaTogether paper.
Paper target: Figure 3A–C (reads benchmarks/casf2016/{runs/cognate_pocket_e8_t1,runs/screening_pocket_e8_t1,results/screening_pocket_e8_t1*}).
Unified Nature/Bioinformatics typography (Liberation Sans = Arial/Helvetica, TrueType embedded)
and Wong color-blind-safe palette matching schematic Figures 1 & 4.
"""
import json
from pathlib import Path
import numpy as np, pandas as pd, matplotlib
from scipy import stats
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.transforms import offset_copy
from matplotlib.patches import Patch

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
    "font.size": 8.8,
    "axes.labelsize": 8.6,
    "xtick.labelsize": 7.8,
    "ytick.labelsize": 7.8,
    "legend.fontsize": 7.2,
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

engines_order = ["qv21", "qvw", "vt_std", "vt_w", "vt_std_quick", "vt_w_quick"]

fig = plt.figure(figsize=(6.9, 3.25))

axA = fig.add_axes([0.112, 0.19, 0.164, 0.70])
axB = fig.add_axes([0.298, 0.19, 0.268, 0.70])
axC1 = fig.add_axes([0.596, 0.19, 0.116, 0.70])
axC2 = fig.add_axes([0.734, 0.19, 0.116, 0.70])
axC3 = fig.add_axes([0.870, 0.19, 0.120, 0.70])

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
         label="Scoring (R)", color=BLUE, edgecolor="none", zorder=3)
axA.barh(y_pos + width / 2, spear_s, width, xerr=[spear_err_lo, spear_err_hi], error_kw=err_kw,
         label="Ranking (ρ)", color=ORANGE, edgecolor="none", zorder=3)

axA.set_yticks(y_pos)
axA.set_yticklabels([ENGINE_LABELS[e] for e in engines_order])
axA.set_ylim(len(engines_order) - 0.45, -0.55)
axA.set_xlim(0.0, 0.68)
axA.set_xticks([0.0, 0.2, 0.4, 0.6])
axA.set_xlabel("Correlation coefficient")
panel_title(axA, "A", "Scoring & ranking")
axA.legend(frameon=False, fontsize=7.0, loc="upper center", bbox_to_anchor=(0.42, -0.18), ncol=2, columnspacing=0.65, handlelength=0.9, handletextpad=0.3)
for sp in ("top", "right"):
    axA.spines[sp].set_visible(False)

# ==========================================
# Panel B: Forward screening (anchored at 50% random ROC-AUC baseline; exact tie-averaged 57-target metrics & 95% CIs)
# ==========================================
pt_df = pd.read_csv(RUNS_DIR.parent / "inputs" / "prep_timings.tsv", sep="\t")
heavy_map = dict(zip(pt_df["pdb"], pt_df["n_heavy"].astype(int)))

def _tie_avg_auc(s, a):
    s = np.round(np.asarray(s, dtype=float), 10)
    a = np.asarray(a, dtype=int)
    na = int(a.sum()); nd = len(s) - na
    ranks = stats.rankdata(s, method="average")
    return 100.0 * (na * nd + na * (na + 1) / 2.0 - ranks[a == 1].sum()) / (na * nd)

def tie_avg_per_target(scores_tsv: Path):
    df = pd.read_csv(scores_tsv, sep="\t")
    df["n_heavy"] = df["lig_pdb"].map(heavy_map)
    out = {}
    for rec, g in df.groupby("rec_pdb"):
        s = np.round(g["score"].to_numpy(float), 10)
        a = g["is_native"].to_numpy(int)
        n = len(s); na = int(a.sum()); nd = n - na
        auc = _tie_avg_auc(s, a)
        h = g["n_heavy"].to_numpy(float)
        slope, icpt = np.polyfit(h[a == 0], -s[a == 0], 1)
        resid_asc = -((-s) - (slope * h + icpt))
        auc_sc_val = _tie_avg_auc(resid_asc, a)
        order = np.argsort(s); ss = s[order]; as_ = a[order]
        th = ss[2]; sb = ss < th; td = ss == th
        ef1 = ((as_[sb].sum() + (3 - sb.sum()) * (as_[td].sum() / td.sum())) / 3.0) / (na / n)
        alpha = 80.5; ra = na / n
        w_exp = np.zeros(n); i = 0
        while i < n:
            j = i + 1
            while j < n and ss[j] == ss[i]: j += 1
            w_exp[i:j] = np.exp(-alpha * (np.arange(i + 1, j + 1) / n)).mean()
            i = j
        rie = w_exp[as_ == 1].sum() / na / ((1 - np.exp(-alpha)) / (np.exp(alpha / n) - 1) / n)
        bed = (rie * ra * np.sinh(alpha / 2) / (np.cosh(alpha / 2) - np.cosh(alpha / 2 - alpha * ra))
               + 1 / (1 - np.exp(alpha * (1 - ra)))) * 100.0
        out[rec] = (auc, bed, ef1, auc_sc_val)
    return out

ta_by_eng = {e: tie_avg_per_target(RUNS_DIR / "screening_pocket_e8_t1" / e / "scores.tsv") for e in engines_order}
targets_sorted = sorted(ta_by_eng["qv21"].keys())

aucs = [float(np.mean([ta_by_eng[e][t][0] for t in targets_sorted])) for e in engines_order]
auc_sc = [float(np.mean([ta_by_eng[e][t][3] for t in targets_sorted])) for e in engines_order]
ef1s = [float(np.mean([ta_by_eng[e][t][2] for t in targets_sorted])) for e in engines_order]
bedrocs = [float(np.mean([ta_by_eng[e][t][1] for t in targets_sorted])) for e in engines_order]
auc_err_lo, auc_err_hi = [], []
sc_err_lo, sc_err_hi = [], []

for idx_e, e in enumerate(engines_order):
    rng_t = np.random.default_rng(20260101)
    t_idx = rng_t.integers(0, len(targets_sorted), size=(5000, len(targets_sorted)))
    a_arr = np.array([ta_by_eng[e][t][0] for t in targets_sorted])
    s_arr = np.array([ta_by_eng[e][t][3] for t in targets_sorted])
    a_lo, a_hi = np.percentile(a_arr[t_idx].mean(axis=1), [2.5, 97.5])
    s_lo, s_hi = np.percentile(s_arr[t_idx].mean(axis=1), [2.5, 97.5])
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
axB.set_ylim(len(engines_order) - 0.45, -0.55)
axB.set_xlim(50, 95.5)
axB.set_xticks([50, 55, 60, 65, 70])
axB.spines["bottom"].set_bounds(50, 70)
axB.set_xlabel("ROC-AUC (%, 50 = random)", loc="left")
panel_title(axB, "B", "Forward screening (57 × 285)")

for idx, (ef1, bed) in enumerate(zip(ef1s, bedrocs)):
    axB.text(71.4, idx, f"EF$_{{1\\%}}$ {ef1 + 1e-9:.1f} · BED {bed + 1e-9:.1f}", va="center", ha="left", fontsize=6.6, color="#2B313B", fontweight="bold")

axB.legend(frameon=False, fontsize=7.0, loc="upper center", bbox_to_anchor=(0.45, -0.18), ncol=2, columnspacing=0.65, handlelength=0.9, handletextpad=0.3)
for sp in ("top", "right"):
    axB.spines[sp].set_visible(False)

# ==========================================
# Panel C: Merged 6-row paired differences & screening speedup vs QV 2.1 (shared y-axis with A & B)
# ==========================================
with open(REPORTS_DIR / "screening_pocket_e8_t1.json") as f:
    scr_json = {r["engine"]: r for r in json.load(f)}
qv_scr_wall = scr_json["qv21"]["mean_wall_s"]
scr_speedups = [qv_scr_wall / scr_json[e]["mean_wall_s"] for e in engines_order]

for ax in (axC1, axC2):
    ax.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
    ax.axvline(0, color="#687382", linestyle="--", linewidth=0.85, zorder=1)
    for sp in ("top", "right"):
        ax.spines[sp].set_visible(False)

axC3.grid(axis="x", color="#EBEEF2", linewidth=0.55, zorder=0)
axC3.axvline(1.0, color="#687382", linestyle="--", linewidth=0.75, zorder=1)
for sp in ("top", "right"):
    axC3.spines[sp].set_visible(False)

rng_c = np.random.default_rng(20260101)
c_idx = rng_c.integers(0, len(targets_sorted), size=(5000, len(targets_sorted)))
ref_auc = np.array([ta_by_eng["qv21"][t][0] for t in targets_sorted])
ref_ef1 = np.array([ta_by_eng["qv21"][t][2] for t in targets_sorted])

spd_halo = dict(boxstyle="square,pad=0.09", facecolor="white", edgecolor="none", alpha=0.94)
for idx, eng in enumerate(engines_order):
    spd = scr_speedups[idx]
    bar_col = "#4A525D" if eng == "qv21" else ("#86909C" if eng == "qvw" else (ORANGE if "quick" in eng else GREEN))
    axC3.barh(idx, spd, height=0.56, color=bar_col, alpha=0.86, zorder=3)
    lbl_x = 1.22 if spd <= 1.05 else spd + 0.18
    axC3.text(lbl_x, idx, f"{spd:.1f}×", va="center", ha="left", fontsize=6.7, fontweight="bold", color=INK, bbox=spd_halo, zorder=5)
    if eng == "qv21":
        axC1.text(-0.22, idx, "ref.", va="center", ha="right", fontsize=6.9, color="#64748B", style="italic")
        axC2.text(-0.26, idx, "ref.", va="center", ha="right", fontsize=6.9, color="#64748B", style="italic")
        continue
    d_auc = np.array([ta_by_eng[eng][t][0] for t in targets_sorted]) - ref_auc
    d_ef1 = np.array([ta_by_eng[eng][t][2] for t in targets_sorted]) - ref_ef1
    m_auc = float(d_auc.mean()); a_lo, a_hi = np.percentile(d_auc[c_idx].mean(axis=1), [2.5, 97.5])
    m_ef1 = float(d_ef1.mean()); e_lo, e_hi = np.percentile(d_ef1[c_idx].mean(axis=1), [2.5, 97.5])
    axC1.errorbar(
        m_auc, idx,
        xerr=[[m_auc - a_lo], [a_hi - m_auc]],
        fmt="o", markersize=4.5, color=BLUE, ecolor=BLUE, elinewidth=1.15, capsize=2.4, zorder=3,
    )
    axC2.errorbar(
        m_ef1, idx,
        xerr=[[m_ef1 - e_lo], [e_hi - m_ef1]],
        fmt="^", markersize=4.8, color=ORANGE, ecolor=ORANGE, elinewidth=1.15, capsize=2.4, zorder=3,
    )

for ax in (axC1, axC2, axC3):
    ax.set_yticks(y_pos)
    ax.set_yticklabels([])
    ax.set_ylim(len(engines_order) - 0.45, -0.55)

axC1.set_xlim(-4.3, 1.0)
axC1.set_xticks([-4, -2, 0])
axC1.set_xlabel("ΔROC-AUC (pp)", fontsize=8.1)
panel_title(axC1, "C", "Paired diff. & speed vs QV 2.1")

axC2.set_xlim(-4.9, 1.5)
axC2.set_xticks([-4, -2, 0])
axC2.set_xlabel(r"$\Delta\mathrm{EF}_{1\%}$ (fold)", fontsize=8.1)

axC3.set_xlim(0.0, 6.7)
axC3.set_xticks([0, 2, 4])
axC3.spines["bottom"].set_bounds(0, 4.5)
axC3.set_xlabel("Speedup (×)", fontsize=8.1, x=0.38)

axC1.plot([], [], "o", markersize=4.8, color=BLUE, label="Δ ROC-AUC")
axC2.plot([], [], "^", markersize=5.0, color=ORANGE, label="Δ EF1%")
axC1.legend(frameon=False, fontsize=7.0, loc="upper center", bbox_to_anchor=(0.48, -0.18), ncol=1, handlelength=0.9, handletextpad=0.3)
axC2.legend(frameon=False, fontsize=7.0, loc="upper center", bbox_to_anchor=(0.48, -0.18), ncol=1, handlelength=0.9, handletextpad=0.3)
axC3.legend(
    handles=[
        Patch(facecolor=GREEN, alpha=0.86, label="Full"),
        Patch(facecolor=ORANGE, alpha=0.86, label="Quick"),
    ],
    frameon=False, fontsize=6.8, loc="upper center", bbox_to_anchor=(0.48, -0.18),
    ncol=2, columnspacing=0.45, handlelength=0.85, handletextpad=0.25,
)

fig.savefig(PAPER_DIR / "fig_screening.pdf", bbox_inches="tight", pad_inches=0.04)
fig.savefig(PAPER_DIR / "fig_screening.png", dpi=350, bbox_inches="tight", pad_inches=0.04)
print("Successfully regenerated fig_screening.pdf and fig_screening.png")
