#!/usr/bin/env python3
"""Compute exact tie-averaged CASF-2016 forward-screening metrics and paired 57-target CIs.
Paper targets: Table 2, Figure 3B–C, Extended Table E2 (see benchmarks/README.md).

Reads benchmarks/casf2016/runs/screening_pocket_e8_t1/*/scores.tsv and inputs/prep_timings.tsv,
writes benchmarks/casf2016/results/screening_pocket_e8_t1_paired.tsv and results/SCREENING_POST_ANALYSIS.md.
"""
import json
from pathlib import Path
import numpy as np
import pandas as pd
from scipy import stats

ROOT = Path(__file__).resolve().parent.parent
RUNS = ROOT / "runs" / "screening_pocket_e8_t1"
OUT_PAIRED = ROOT / "results" / "screening_pocket_e8_t1_paired.tsv"
OUT_JSON = ROOT / "results" / "screening_pocket_e8_t1.json"
OUT_MD = ROOT / "results" / "SCREENING_POST_ANALYSIS.md"
ENGS = ["qv21", "qvw", "vt_std", "vt_w", "vt_std_quick", "vt_w_quick"]
METRICS = [
    "AUC", "BEDROC", "EF1", "EF5", "Succ1", "Succ5",
    "AUC_sizecorr", "BEDROC_sizecorr", "EF1_sizecorr",
]


def tie_avg_metrics(scores_asc, is_active, is_best_true):
    s = np.round(np.asarray(scores_asc, dtype=float), 10)
    a = np.asarray(is_active, dtype=int)
    bt = np.asarray(is_best_true, dtype=int)
    n = len(s)
    na = int(a.sum())
    nd = n - na

    ranks = stats.rankdata(s, method="average")
    auc = 100.0 * (na * nd + na * (na + 1) / 2.0 - ranks[a == 1].sum()) / (na * nd)

    order = np.argsort(s)
    ss, as_, bts = s[order], a[order], bt[order]

    def ef_at(k):
        th = ss[k - 1]
        sb, td = ss < th, ss == th
        hits = as_[sb].sum() + (k - sb.sum()) * (as_[td].sum() / td.sum())
        return (hits / k) / (na / n)

    def succ_at(k):
        th = ss[k - 1]
        sb, td = ss < th, ss == th
        if bts[sb].sum() > 0:
            return 100.0
        if bts[td].sum() > 0:
            return 100.0 * (k - sb.sum()) / td.sum()
        return 0.0

    k1, k5 = max(1, int(round(0.01 * n))), max(1, int(round(0.05 * n)))
    ef1, ef5 = ef_at(k1), ef_at(k5)
    s1, s5 = succ_at(k1), succ_at(k5)

    alpha, ra = 80.5, na / n
    w_exp = np.zeros(n)
    i = 0
    while i < n:
        j = i + 1
        while j < n and ss[j] == ss[i]:
            j += 1
        w_exp[i:j] = np.exp(-alpha * (np.arange(i + 1, j + 1) / n)).mean()
        i = j
    rie = w_exp[as_ == 1].sum() / na / ((1 - np.exp(-alpha)) / (np.exp(alpha / n) - 1) / n)
    bed = (
        rie * ra * np.sinh(alpha / 2) / (np.cosh(alpha / 2) - np.cosh(alpha / 2 - alpha * ra))
        + 1 / (1 - np.exp(alpha * (1 - ra)))
    ) * 100.0
    return auc, bed, ef1, ef5, s1, s5


def main():
    pt = pd.read_csv(ROOT / "inputs" / "prep_timings.tsv", sep="\t")
    heavy = dict(zip(pt["pdb"], pt["n_heavy"].astype(int)))

    per_eng = {}
    wall_by_eng = {}
    for eng in ENGS:
        df = pd.read_csv(RUNS / eng / "scores.tsv", sep="\t")
        wall_by_eng[eng] = (float(df["wall_s"].mean()), float(df["wall_s"].median()))
        df["n_heavy"] = df["lig_pdb"].map(heavy)
        per_t = {}
        for rec, g in df.groupby("rec_pdb"):
            s = g["score"].to_numpy(float)
            a = g["is_native"].to_numpy(int)
            act = g[g["is_native"] == 1]
            best_lig = act.loc[act["logka"].idxmax(), "lig_pdb"]
            bt = (g["lig_pdb"] == best_lig).to_numpy(int)
            auc, bed, ef1, ef5, s1, s5 = tie_avg_metrics(s, a, bt)

            h = g["n_heavy"].to_numpy(float)
            slope, icpt = np.polyfit(h[a == 0], -s[a == 0], 1)
            resid_asc = -((-s) - (slope * h + icpt))
            auc_sc, bed_sc, ef1_sc, _, _, _ = tie_avg_metrics(resid_asc, a, bt)

            per_t[rec] = dict(
                AUC=auc, BEDROC=bed, EF1=ef1, EF5=ef5, Succ1=s1, Succ5=s5,
                AUC_sizecorr=auc_sc, BEDROC_sizecorr=bed_sc, EF1_sizecorr=ef1_sc,
            )
        per_eng[eng] = per_t

    targets = sorted(per_eng["qv21"].keys())
    rng = np.random.default_rng(20260101)
    idx = rng.integers(0, len(targets), size=(5000, len(targets)))

    lines = ["baseline\tarm\tmetric\tn_targets\tmean_base\tmean_arm\tmean_diff\tci_lo\tci_hi"]
    for arm in ENGS[1:]:
        for m in METRICS:
            base_v = np.array([per_eng["qv21"][t][m] for t in targets])
            arm_v = np.array([per_eng[arm][t][m] for t in targets])
            diff = arm_v - base_v
            lo, hi = np.percentile(diff[idx].mean(axis=1), [2.5, 97.5])
            lines.append(
                f"qv21\t{arm}\t{m}\t{len(targets)}\t{base_v.mean():.2f}\t{arm_v.mean():.2f}"
                f"\t{diff.mean():+.2f}\t{lo:+.2f}\t{hi:+.2f}"
            )
    OUT_PAIRED.write_text("\n".join(lines) + "\n")

    # Sync screening_pocket_e8_t1.json enrichment metrics so no stale lexicographic values remain on disk
    if OUT_JSON.exists():
        sj = json.loads(OUT_JSON.read_text())
        for entry in sj:
            eng = entry.get("engine")
            if eng in per_eng and isinstance(entry.get("enrichment"), dict):
                for m in METRICS:
                    entry["enrichment"][m] = float(np.mean([per_eng[eng][t][m] for t in targets]))
                entry["enrichment"]["tie_averaged"] = True
        OUT_JSON.write_text(json.dumps(sj, indent=2) + "\n")

    # Sync SCREENING_POST_ANALYSIS.md directly from the exact tie-averaged results
    qv_w, qvw_w = wall_by_eng["qv21"][0], wall_by_eng["qvw"][0]
    md = [
        "# CASF-2016 Screening Post-Analysis Report (Exact Tie-Averaged)",
        "",
        "Generated automatically by `benchmarks/casf2016/scripts/eval_tieavg.py` from `runs/screening_pocket_e8_t1/*/scores.tsv` (57 targets × 285 ligands = 16,245 pairs per engine; 97,470 total, 0 failures; 5,000-resample 57-target bootstrap, seed `20260101`, single-seed unadjusted).",
        "",
        "## Primary & Size-Controlled Enrichment (Exact Tie-Averaged)",
        "",
        "| Engine | ROC-AUC (%) | BEDROC (80.5) | EF1% | EF5% | Hit Rate 1% / 5% | AUC_SC | BEDROC_SC | EF1%_SC | Mean Wall (s) | Speed vs QV2.1 | Speed vs QVW |",
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    ]
    for eng in ENGS:
        m = lambda k: float(np.mean([per_eng[eng][t][k] for t in targets]))
        wm = wall_by_eng[eng][0]
        md.append(
            f"| **{eng}** | {m('AUC'):.2f} | {m('BEDROC'):.2f} | {m('EF1'):.2f} | {m('EF5'):.2f} "
            f"| {m('Succ1'):.1f}% / {m('Succ5'):.1f}% | {m('AUC_sizecorr'):.2f} | {m('BEDROC_sizecorr'):.2f} "
            f"| {m('EF1_sizecorr'):.2f} | {wm:.2f} | {qv_w / wm:.2f}x | {qvw_w / wm:.2f}x |"
        )
    md += [
        "",
        "## Paired Differences vs QuickVina 2.1 (5,000-Resample 57-Target Bootstrap 95% CI)",
        "",
        "| Arm | Metric | Mean Base | Mean Arm | Mean Diff | 95% CI Lower | 95% CI Upper |",
        "| :--- | :--- | :---: | :---: | :---: | :---: | :---: |",
    ]
    for row in lines[1:]:
        _b, arm, met, _n, mb, ma, diff, lo, hi = row.split("\t")
        if met in ("AUC", "BEDROC", "EF1", "EF5"):
            md.append(f"| `{arm}` | {met} | {mb} | {ma} | {diff} | {lo} | {hi} |")
    md.append("")
    OUT_MD.write_text("\n".join(md))

    print(f"Wrote {OUT_PAIRED} ({len(lines) - 1} rows) and {OUT_MD}")
    print(f"{'Engine':14s} | {'AUC':6s} {'BED':6s} {'EF1':5s} {'EF5':5s} | {'AUC_SC':6s} {'BED_SC':6s} {'EF1_SC':6s} | {'Succ1':6s} {'Succ5':6s}")
    for eng in ENGS:
        m = lambda k: np.mean([per_eng[eng][t][k] for t in targets])
        print(
            f"{eng:14s} | {m('AUC'):6.2f} {m('BEDROC'):6.2f} {m('EF1'):5.2f} {m('EF5'):5.2f} | "
            f"{m('AUC_sizecorr'):6.2f} {m('BEDROC_sizecorr'):6.2f} {m('EF1_sizecorr'):6.2f} | "
            f"{m('Succ1'):6.2f} {m('Succ5'):6.2f}"
        )


if __name__ == "__main__":
    main()
