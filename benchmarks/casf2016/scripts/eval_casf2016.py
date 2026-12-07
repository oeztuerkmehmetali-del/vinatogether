#!/usr/bin/env python3
"""Evaluate CASF-2016 Pose, Ranking, Scoring, AND DUD-E-Z-style Enrichment (ROC-AUC, adj logAUC, BEDROC, EF1/5/10%, Size-Controlled).

Metrics match BOTH official CASF-2016 (Su et al., JCIM 2019) AND the project's DUD-E-Z analysis (c9/scripts/analyze_campaign.py):
  1. Docking (Pose) Power : Symmetry-corrected heavy-atom RMSD (RDKit CalcRMS, crystal connectivity, no alignment)
                            Top-1 / Top-2 / Top-3 % <= 2.0 A (+ 95% bootstrap CI), median RMSD.
  2. Ranking Power        : Mean within-cluster Spearman rho, Kendall tau, Predictive Index (PI) across 5-ligand clusters,
                            computed on raw Vina score + Ligand Efficiency (LE) + score/N_heavy^(1/3).
  3. Scoring Power        : Global Pearson R, Spearman rho, linear-regression residual SD vs experimental logKa.
  4. Screening / Enrichment (on `screening` 57x285 cross-docking runs, or any track with actives & decoys):
                            Per-target ROC-AUC, adjusted logAUC (exact DUD-E-Z bootstrap_tldr formula, minus 14.462),
                            BEDROC (alpha=80.5), EF1%, EF5%, EF10%, Top-1%/5%/10% Forward Screening Success Rate,
                            AND Size-Controlled Residual AUC / adjlogAUC / EF1 / BEDROC (fitted on decoys only, zero leakage) + 95% CI!
  5. Speed & Identity     : Mean/median core-seconds/pair, speedup vs first run, optional exact score identity check.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import numpy as np
from scipy import stats
from rdkit import Chem
from rdkit.Chem import rdDetermineBonds, rdMolAlign
from rdkit.Geometry import Point3D

HERE = Path(__file__).resolve().parent
BT_PATH = HERE.parent / "c9" / "reference" / "bootstrap_tldr.py"
_bt = None
if BT_PATH.exists():
    spec = importlib.util.spec_from_file_location("bt", BT_PATH)
    _bt = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(_bt)


# -------------------- DUD-E-Z identical ROC / adj logAUC / BEDROC / EF --------------------
def roc_points(is_lig: np.ndarray, n_lig: int, n_dec: int, nbins: int = 10000):
    n = len(is_lig)
    binsize = n // nbins + 1
    cum = np.concatenate(([0], np.cumsum(is_lig)))
    idx = np.arange(0, n, binsize)
    pts = np.column_stack((idx - cum[idx], cum[idx])).tolist()
    pts.append([n - int(cum[n]), int(cum[n])])
    pts.append([n_dec, n_lig])
    return [[a * 100.0 / n_dec, b * 100.0 / n_lig] for a, b in pts]


def _interp_curve_fallback(points):
    """Exact match to DUD-E-Z bootstrap_tldr.interpolate_curve when bootstrap_tldr.py is absent."""
    i = 0
    while i < len(points) and points[i][0] < 0.1:
        i += 1
    if i == 0 or i >= len(points) or points[i][0] == points[i - 1][0]:
        return [list(x) for x in points]
    slope = (points[i][1] - points[i - 1][1]) / (points[i][0] - points[i - 1][0])
    intercept = points[i][1] - slope * points[i][0]
    npoints = [list(x) for x in points]
    npoints.insert(i, [0.100001, slope * 0.100001 + intercept])
    return npoints


def _auc_fallback(points):
    auc = 0.0
    for p2, p1 in zip(points[1:], points[:-1]):
        base = (p2[0] - p1[0]) / 100.0
        height = ((p2[1] - p1[1]) / 2.0 + p1[1]) / 100.0
        auc += base * height
    return float(auc)


def _adj_logauc_fallback(points, lo=0.001, hi=1.0):
    random_logauc = (hi - lo) / np.log(10) / np.log10(hi / lo)
    npoints = [[x[0] / 100.0, x[1] / 100.0] for x in points if (x[0] >= lo * 100.0 and x[0] <= hi * 100.0)]
    area = 0.0
    for p2, p1 in zip(npoints[1:], npoints[:-1]):
        dx = p2[0] - p1[0]
        if dx < 1e-6:
            continue
        dy = p2[1] - p1[1]
        intercept = p2[1] - (dy / dx) * p2[0]
        area += dy / np.log(10) + intercept * (np.log10(p2[0]) - np.log10(p1[0]))
    return float(area / np.log10(hi / lo) - random_logauc)


def enrichment_metrics(is_lig: np.ndarray, n_lig: int, n_dec: int):
    pts_raw = roc_points(is_lig, n_lig, n_dec)
    if _bt is not None:
        pts = _bt.interpolate_curve(pts_raw)
        auc = _bt.AUC(pts) * 100.0
        lauc = _bt.logAUC(pts) * 100.0
    else:
        pts = _interp_curve_fallback(pts_raw)
        auc = _auc_fallback(pts) * 100.0
        lauc = _adj_logauc_fallback(pts) * 100.0
    n = len(is_lig)
    def ef(frac):
        top = max(1, int(round(n * frac)))
        return float((is_lig[:top].sum() / top) / (n_lig / n))
    return auc, lauc, ef(0.01), ef(0.05), ef(0.10)


def bedroc(is_lig: np.ndarray, alpha: float = 80.5) -> float:
    n, na = len(is_lig), int(is_lig.sum())
    if na == 0 or na == n:
        return float("nan")
    ra = na / n
    r = (np.flatnonzero(is_lig) + 1) / n
    rie = np.exp(-alpha * r).sum() / na / ((1 - np.exp(-alpha)) / (np.exp(alpha / n) - 1) / n)
    return float((rie * ra * np.sinh(alpha / 2) / (np.cosh(alpha / 2) - np.cosh(alpha / 2 - alpha * ra))
                  + 1 / (1 - np.exp(alpha * (1 - ra)))) * 100.0)


# -------------------- Pose RMSD (symmetry-corrected, identical to redock_gate.py) --------------------
def parse_pdbqt_models(path: Path, max_models: int = 3):
    models, cur = [], []
    if not path.exists():
        return models
    for line in path.read_text().splitlines():
        if line.startswith("ENDMDL"):
            if cur:
                models.append(cur)
                cur = []
                if len(models) >= max_models:
                    break
        elif line.startswith(("ATOM", "HETATM")):
            name = line[12:16].strip()
            el = "Cl" if name.upper().startswith("CL") else "Br" if name.upper().startswith("BR") else name[0]
            if el.upper() == "H":
                continue
            sym = el.capitalize() if len(el) > 1 else el.upper()
            cur.append((sym, float(line[30:38]), float(line[38:46]), float(line[46:54])))
    if cur and len(models) < max_models:
        models.append(cur)
    return models


def mol_from_atoms(atoms):
    rw = Chem.RWMol()
    for sym, _, _, _ in atoms:
        rw.AddAtom(Chem.Atom(sym))
    mol = rw.GetMol()
    conf = Chem.Conformer(len(atoms))
    for i, (_, x, y, z) in enumerate(atoms):
        conf.SetAtomPosition(i, Point3D(x, y, z))
    mol.AddConformer(conf)
    return mol


def calc_site_occupancy(ref_pdbqt: Path, pose_pdbqt: Path):
    """c9 site_recovery.py control: top-pose heavy-atom centroid distance (A) & fraction within 3 A of crystal ligand."""
    ref_m = parse_pdbqt_models(ref_pdbqt, max_models=1)
    pose_m = parse_pdbqt_models(pose_pdbqt, max_models=1)
    if not ref_m or not pose_m:
        return float("nan"), float("nan")
    X = np.array([[x, y, z] for _, x, y, z in ref_m[0]], dtype=np.float64)
    A = np.array([[x, y, z] for _, x, y, z in pose_m[0]], dtype=np.float64)
    cdist = float(np.linalg.norm(A.mean(axis=0) - X.mean(axis=0)))
    dmin = np.linalg.norm(A[:, None, :] - X[None, :, :], axis=2).min(axis=1)
    frac3 = float((dmin <= 3.0).mean())
    return cdist, frac3


def calc_top_rmsds(ref_pdbqt: Path, pose_pdbqt: Path, max_models: int = 3):
    ref_models = parse_pdbqt_models(ref_pdbqt, max_models=1)
    pose_models = parse_pdbqt_models(pose_pdbqt, max_models=max_models)
    if not ref_models or not pose_models:
        return []
    ref = mol_from_atoms(ref_models[0])
    rdDetermineBonds.DetermineConnectivity(ref)
    Chem.SanitizeMol(ref, Chem.SANITIZE_NONE)
    bonds = [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in ref.GetBonds()]

    out = []
    for pm in pose_models:
        if len(pm) != ref.GetNumAtoms():
            out.append(float("nan"))
            continue
        rw = Chem.RWMol(mol_from_atoms(pm))
        for a, b in bonds:
            rw.AddBond(a, b, Chem.BondType.SINGLE)
        mob = rw.GetMol()
        Chem.SanitizeMol(mob, Chem.SANITIZE_NONE)
        try:
            out.append(float(rdMolAlign.CalcRMS(mob, ref, maxMatches=100000)))
        except Exception:
            out.append(float("nan"))
    return out


def predictive_index(exp_vals, pred_vals):
    n = len(exp_vals)
    num, den = 0.0, 0.0
    for i in range(n):
        for j in range(i + 1, n):
            w = abs(exp_vals[j] - exp_vals[i])
            if w == 0:
                continue
            de, dp = exp_vals[j] - exp_vals[i], pred_vals[j] - pred_vals[i]
            s = 1.0 if de * dp > 0 else (-1.0 if de * dp < 0 else 0.0)
            num += w * s
            den += w
    return num / den if den > 0 else float("nan")


def bootstrap_ci(arr, stat_fn=np.mean, n_boot=2000, seed=42):
    arr = np.asarray(arr, dtype=np.float64)
    if len(arr) < 2:
        v = float(stat_fn(arr)) if len(arr) == 1 else float("nan")
        return v, v, v
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(arr), size=(n_boot, len(arr)))
    vals = np.array([stat_fn(arr[i]) for i in idx])
    return float(stat_fn(arr)), float(np.percentile(vals, 2.5)), float(np.percentile(vals, 97.5))


def eval_screening(rows, run_dir: Path, n_boot: int = 500, seed: int = 20260101):
    """Per-target DUD-E-Z-style enrichment + CASF-2016 forward screening metrics + size-controlled residuals."""
    by_t = {}
    for r in rows:
        by_t.setdefault(r["target"], []).append(r)

    per_target = []
    rng = np.random.default_rng(seed)
    for t, trs in sorted(by_t.items()):
        # Sort by raw Vina score (ascending = stronger binder; stable tie-break)
        trs_sorted = sorted(trs, key=lambda r: (r["score"], r["lig_pdb"]))
        is_lig = np.array([int(r["is_native"]) == 1 for r in trs_sorted], dtype=bool)
        nl, nd = int(is_lig.sum()), int((~is_lig).sum())
        if nl == 0 or nd == 0:
            continue
        auc, lauc, ef1, ef5, ef10 = enrichment_metrics(is_lig, nl, nd)
        bd = bedroc(is_lig)

        # Official CASF-2016 Forward Screening Success: is the highest-affinity binder (max logKa among actives) in top 1%/5%/10%?
        actives = [r for r in trs_sorted if int(r["is_native"]) == 1]
        best_true = max(actives, key=lambda r: r["logka"])["lig_pdb"]
        rank_best = next(i for i, r in enumerate(trs_sorted) if r["lig_pdb"] == best_true) + 1
        n_tot = len(trs_sorted)
        succ1 = 100.0 if rank_best <= max(1, int(round(0.01 * n_tot))) else 0.0
        succ5 = 100.0 if rank_best <= max(1, int(round(0.05 * n_tot))) else 0.0
        succ10 = 100.0 if rank_best <= max(1, int(round(0.10 * n_tot))) else 0.0

        # Size-controlled residuals (identical to c9/scripts/analyze_campaign.py: fit linear trend on decoys only)
        h = np.array([r["n_heavy"] for r in trs_sorted], dtype=np.float64)
        s = np.array([-r["score"] for r in trs_sorted], dtype=np.float64)  # higher = better
        if np.std(h[~is_lig]) > 0:
            slope, icpt = np.polyfit(h[~is_lig], s[~is_lig], 1)
            resid = s - (slope * h + icpt)
            ord_ha = np.argsort(-h, kind="stable")
            ord_res = np.argsort(-resid, kind="stable")
            auc_ha = enrichment_metrics(is_lig[ord_ha], nl, nd)[0]
            auc_sc, lauc_sc, ef1_sc, ef5_sc, ef10_sc = enrichment_metrics(is_lig[ord_res], nl, nd)
            bd_sc = bedroc(is_lig[ord_res])
        else:
            auc_ha = auc_sc = lauc_sc = ef1_sc = ef5_sc = ef10_sc = bd_sc = float("nan")

        # Bootstrap 95% CI on target AUC/adjlogAUC/EF1
        lig_idx, dec_idx = np.flatnonzero(is_lig), np.flatnonzero(~is_lig)
        B = []
        for _ in range(n_boot):
            cl = np.bincount(rng.choice(lig_idx, nl), minlength=n_tot)
            cd = np.bincount(rng.choice(dec_idx, nd), minlength=n_tot)
            keep = np.repeat(np.arange(n_tot), cl + cd)
            a_b, l_b, e1_b, _, _ = enrichment_metrics(is_lig[keep], nl, nd)
            B.append((a_b, l_b, e1_b))
        lo, hi = np.percentile(np.asarray(B), [2.5, 97.5], axis=0)

        per_target.append({
            "target": t, "n_lig": nl, "n_dec": nd,
            "AUC": auc, "AUC_lo": lo[0], "AUC_hi": hi[0],
            "adjlogAUC": lauc, "adjlogAUC_lo": lo[1], "adjlogAUC_hi": hi[1],
            "EF1": ef1, "EF1_lo": lo[2], "EF1_hi": hi[2],
            "EF5": ef5, "EF10": ef10, "BEDROC": bd,
            "Succ1": succ1, "Succ5": succ5, "Succ10": succ10,
            "AUC_HAonly": auc_ha, "AUC_sizecorr": auc_sc, "adjlogAUC_sizecorr": lauc_sc,
            "EF1_sizecorr": ef1_sc, "BEDROC_sizecorr": bd_sc,
        })

    if not per_target:
        return None

    cols = list(per_target[0].keys())
    lines = ["\t".join(cols)]
    for pt in per_target:
        lines.append("\t".join(f"{pt[c]:.4f}" if isinstance(pt[c], float) else str(pt[c]) for c in cols))
    (run_dir / "enrichment_per_target.tsv").write_text("\n".join(lines) + "\n")

    mean = lambda k: float(np.nanmean([pt[k] for pt in per_target]))
    return {
        "n_targets": len(per_target),
        "AUC": mean("AUC"), "adjlogAUC": mean("adjlogAUC"), "BEDROC": mean("BEDROC"),
        "EF1": mean("EF1"), "EF5": mean("EF5"), "EF10": mean("EF10"),
        "Succ1": mean("Succ1"), "Succ5": mean("Succ5"), "Succ10": mean("Succ10"),
        "AUC_HAonly": mean("AUC_HAonly"), "AUC_sizecorr": mean("AUC_sizecorr"),
        "adjlogAUC_sizecorr": mean("adjlogAUC_sizecorr"), "EF1_sizecorr": mean("EF1_sizecorr"),
        "BEDROC_sizecorr": mean("BEDROC_sizecorr"),
    }


def eval_run(prep_dir: Path, run_dir: Path, skip_rmsd: bool = False, boot: int = 500):
    meta = json.loads((run_dir / "run_meta.json").read_text())
    heavy_map = {}
    for line in (prep_dir / "coreset_meta.tsv").read_text().splitlines()[1:]:
        p, _t, _lk, nh = line.split("\t")
        heavy_map[p] = int(nh)

    rows = []
    lines = (run_dir / "scores.tsv").read_text().splitlines()
    hdr = lines[0].split("\t")
    for l in lines[1:]:
        if not l.strip():
            continue
        r = dict(zip(hdr, l.split("\t")))
        if r["score"] == "NA":
            continue
        r["score"] = float(r["score"])
        r["logka"] = float(r["logka"])
        r["secs"] = float(r["secs"])
        r["wall_s"] = float(r["wall_s"]) if ("wall_s" in r and r["wall_s"] != "") else r["secs"]
        for k in ("prep_s", "read_s", "grid_s", "search_s", "refine_io_s"):
            r[k] = float(r[k]) if (k in r and r[k] not in ("", "NA")) else -1.0
        r["max_rss_kb"] = int(float(r["max_rss_kb"])) if ("max_rss_kb" in r and r["max_rss_kb"] not in ("", "NA")) else 0
        r["n_heavy"] = heavy_map.get(r["lig_pdb"], 1)
        rows.append(r)

    # Emit official CASF-2016 scoring.dat (positive score = -Vina affinity)
    by_lig = {}
    for r in rows:
        by_lig.setdefault(r["lig_pdb"], []).append(r["score"])
    sdat = ["#code\tscore"] + [f"{pdb}\t{-np.mean(sc):.4f}" for pdb, sc in sorted(by_lig.items())]
    (run_dir / "scoring.dat").write_text("\n".join(sdat) + "\n")

    # 1. Pose / Docking Power + Site Occupancy Control (c9 site_recovery.py)
    top1, top2, top3 = [], [], []
    site_cdist, site_f3 = [], []
    per_target_pose = {}
    is_screening = meta["manifest"] == "screening"
    if not skip_rmsd and not is_screening:
        rmsd_rows = ["pair_id\trec_pdb\tlig_pdb\ttarget\tscore\trmsd_top1\trmsd_top2_min\trmsd_top3_min\tcentroid_dist\tfrac_within3A"]
        for r in rows:
            # For cross-docking, site reference is the receptor's own crystal ligand; for cognate, rec_pdb == lig_pdb
            ref_lig_qt = prep_dir / "complexes" / r["lig_pdb"] / "lig.pdbqt"
            ref_site_qt = prep_dir / "complexes" / r["rec_pdb"] / "lig.pdbqt"
            pose_qt = run_dir / "poses" / f"{r['pair_id']}.out.pdbqt"
            rs = calc_top_rmsds(ref_lig_qt, pose_qt, max_models=3)
            cd, f3 = calc_site_occupancy(ref_site_qt, pose_qt)
            if np.isfinite(cd):
                site_cdist.append(cd); site_f3.append(f3)
            if rs and np.isfinite(rs[0]):
                r1, r2, r3 = rs[0], float(np.nanmin(rs[:2])), float(np.nanmin(rs[:3]))
                top1.append(r1); top2.append(r2); top3.append(r3)
                per_target_pose.setdefault(r["target"], []).append(100.0 if r1 <= 2.0 else 0.0)
                rmsd_rows.append(f"{r['pair_id']}\t{r['rec_pdb']}\t{r['lig_pdb']}\t{r['target']}\t{r['score']:.4f}\t{r1:.3f}\t{r2:.3f}\t{r3:.3f}\t{cd:.2f}\t{f3:.3f}")
        (run_dir / "rmsds.tsv").write_text("\n".join(rmsd_rows) + "\n")

    # 2. Scoring Power (on cognate/active rows)
    score_rows = [r for r in rows if int(r["is_native"]) == 1] if is_screening else rows
    exp_all = np.array([r["logka"] for r in score_rows])
    pred_raw = np.array([-r["score"] for r in score_rows])
    if len(score_rows) >= 3 and np.std(pred_raw) > 0 and np.std(exp_all) > 0:
        pear_r, _ = stats.pearsonr(exp_all, pred_raw)
        spear_all, _ = stats.spearmanr(exp_all, pred_raw)
        slope, intercept = np.polyfit(pred_raw, exp_all, 1)
        sd = float(np.sqrt(np.sum((exp_all - (slope * pred_raw + intercept)) ** 2) / max(1, len(score_rows) - 2)))
    else:
        pear_r = spear_all = sd = float("nan")

    # 3. Ranking Power (within-cluster mean Spearman, Kendall, PI)
    def ranking_metrics(score_fn):
        by_t = {}
        for r in score_rows:
            by_t.setdefault(r["target"], {}).setdefault(r["lig_pdb"], []).append((r["logka"], score_fn(r)))
        sp_list, kt_list, pi_list = [], [], []
        for _t, ligs in by_t.items():
            if len(ligs) < 3:
                continue
            ex = np.array([vals[0][0] for vals in ligs.values()])
            pr = np.array([np.mean([v[1] for v in vals]) for vals in ligs.values()])
            if np.std(ex) == 0 or np.std(pr) == 0:
                sp_list.append(0.0); kt_list.append(0.0); pi_list.append(0.0)
            else:
                sp_list.append(float(stats.spearmanr(ex, pr).statistic))
                kt_list.append(float(stats.kendalltau(ex, pr).statistic))
                pi_list.append(float(predictive_index(ex, pr)))
        return (
            float(np.mean(sp_list)) if sp_list else float("nan"),
            float(np.mean(kt_list)) if kt_list else float("nan"),
            float(np.mean(pi_list)) if pi_list else float("nan"),
            len(sp_list),
        )

    rk_raw = ranking_metrics(lambda r: -r["score"])
    rk_le  = ranking_metrics(lambda r: -r["score"] / r["n_heavy"])
    rk_n33 = ranking_metrics(lambda r: -r["score"] / (r["n_heavy"] ** (1.0 / 3.0)))

    # 4. Enrichment / Screening metrics (DUD-E-Z style)
    enr = eval_screening(rows, run_dir, n_boot=boot) if is_screening else None

    is_wait4 = meta.get("timing_metric") == "wait4_cpu_s"
    timed_core = [r["secs"] if is_wait4 else r["secs"] * meta["cpus_per_job"] for r in rows if r["secs"] >= 0]
    timed_wall = [r["wall_s"] for r in rows if r["wall_s"] >= 0]
    timed_prep = [r["prep_s"] for r in rows if r["prep_s"] >= 0]
    timed_grid = [r["grid_s"] for r in rows if r["grid_s"] >= 0]
    timed_srch = [r["search_s"] for r in rows if r["search_s"] >= 0]
    rss_vals = [r["max_rss_kb"] / 1024.0 for r in rows if r["max_rss_kb"] > 0]
    t1_pct, t1_lo, t1_hi = bootstrap_ci([100.0 if x <= 2.0 else 0.0 for x in top1]) if top1 else (float("nan"),) * 3
    t2_pct = float(np.mean([100.0 if x <= 2.0 else 0.0 for x in top2])) if top2 else float("nan")
    t3_pct = float(np.mean([100.0 if x <= 2.0 else 0.0 for x in top3])) if top3 else float("nan")

    return {
        "name": f"{run_dir.parent.name}/{run_dir.name}",
        "run_dir": str(run_dir),
        "engine": meta["engine"],
        "mode": f"{meta['manifest']}/{meta['box']}",
        "exh": meta["exh"],
        "cpus_per_job": meta["cpus_per_job"],
        "n": len(rows),
        "top1_pct": t1_pct, "top1_ci": (t1_lo, t1_hi),
        "top2_pct": t2_pct, "top3_pct": t3_pct,
        "med_rmsd": float(np.median(top1)) if top1 else float("nan"),
        "site_cdist_med": float(np.median(site_cdist)) if site_cdist else float("nan"),
        "site_hit_4A_pct": float(np.mean([100.0 if c <= 4.0 else 0.0 for c in site_cdist])) if site_cdist else float("nan"),
        "site_frac3A_mean": float(np.mean(site_f3)) if site_f3 else float("nan"),
        "per_target_pose": {t: float(np.mean(v)) for t, v in per_target_pose.items()},
        "pear_r": float(pear_r), "spear_all": float(spear_all), "sd": sd,
        "rk_raw": rk_raw, "rk_le": rk_le, "rk_n33": rk_n33,
        "enrichment": enr,
        "mean_wall_s": float(np.mean(timed_wall)) if timed_wall else float("nan"),
        "med_wall_s": float(np.median(timed_wall)) if timed_wall else float("nan"),
        "mean_core_s": float(np.mean(timed_core)) if timed_core else float("nan"),
        "med_core_s": float(np.median(timed_core)) if timed_core else float("nan"),
        "mean_prep_s": float(np.mean(timed_prep)) if timed_prep else float("nan"),
        "mean_grid_s": float(np.mean(timed_grid)) if timed_grid else float("nan"),
        "mean_search_s": float(np.mean(timed_srch)) if timed_srch else float("nan"),
        "max_rss_mb": float(np.max(rss_vals)) if rss_vals else float("nan"),
        "pair_wall": {r["pair_id"]: r["wall_s"] for r in rows if r["wall_s"] >= 0},
        "pair_core": {r["pair_id"]: (r["secs"] if is_wait4 else r["secs"] * meta["cpus_per_job"]) for r in rows if r["secs"] >= 0},
        "pair_top1": {r["pair_id"]: (100.0 if x <= 2.0 else 0.0) for r, x in zip(rows, top1)} if len(top1) == len(rows) else {},
        "scores_map": {r["pair_id"]: r["score"] for r in rows},
    }


def write_paired_bootstrap(results, out_tsv: Path, seed: int = 20260101, n_boot: int = 5000):
    """c9 paired_enrichment.py control: paired per-target differences (arm - baseline) with 5,000-resample 95% CI."""
    if len(results) < 2:
        return
    base = results[0]
    rng = np.random.default_rng(seed)
    out_rows = ["baseline\tarm\tmetric\tn_targets\tmean_base\tmean_arm\tmean_diff\tci_lo\tci_hi"]

    # Screening enrichment paired per-target table
    base_enr_p = Path(base["run_dir"]) / "enrichment_per_target.tsv"
    if base_enr_p.exists():
        import pandas as pd
        eb = pd.read_csv(base_enr_p, sep="\t").set_index("target")
        metrics_list = ("AUC", "adjlogAUC", "EF1", "EF5", "BEDROC", "Succ1", "AUC_sizecorr", "adjlogAUC_sizecorr", "EF1_sizecorr", "BEDROC_sizecorr")
        for arm in results[1:]:
            ap_p = Path(arm["run_dir"]) / "enrichment_per_target.tsv"
            if not ap_p.exists():
                continue
            ea = pd.read_csv(ap_p, sep="\t").set_index("target")
            common = eb.index.intersection(ea.index)
            if len(common) == 0:
                continue
            for m_idx, m in enumerate(metrics_list):
                rng_m = np.random.default_rng(seed + m_idx)
                a = eb.loc[common, m].to_numpy(dtype=np.float64)
                b = ea.loc[common, m].to_numpy(dtype=np.float64)
                diff = b - a
                boot = [diff[rng_m.integers(0, len(diff), len(diff))].mean() for _ in range(n_boot)]
                lo, hi = np.percentile(boot, [2.5, 97.5])
                out_rows.append(f"{base['engine']}\t{arm['engine']}\t{m}\t{len(common)}\t{a.mean():.2f}\t{b.mean():.2f}\t{diff.mean():+.2f}\t{lo:+.2f}\t{hi:+.2f}")

    # Pose per-target Top-1 <= 2A paired differences
    if base["per_target_pose"]:
        for arm in results[1:]:
            common = sorted(set(base["per_target_pose"]) & set(arm["per_target_pose"]))
            if len(common) < 2:
                continue
            a = np.array([base["per_target_pose"][t] for t in common])
            b = np.array([arm["per_target_pose"][t] for t in common])
            diff = b - a
            rng_p = np.random.default_rng(seed + 100)
            boot = [diff[rng_p.integers(0, len(diff), len(diff))].mean() for _ in range(n_boot)]
            lo, hi = np.percentile(boot, [2.5, 97.5])
            out_rows.append(f"{base['engine']}\t{arm['engine']}\tTop1_le2A\t{len(common)}\t{a.mean():.2f}\t{b.mean():.2f}\t{diff.mean():+.2f}\t{lo:+.2f}\t{hi:+.2f}")

    if len(out_rows) > 1:
        out_tsv.parent.mkdir(parents=True, exist_ok=True)
        out_tsv.write_text("\n".join(out_rows) + "\n")
        print(f"\nPaired per-target bootstrap table written to {out_tsv}")


def main():
    ap = argparse.ArgumentParser(description="Evaluate CASF-2016 Pose, Ranking, Scoring, Enrichment & Speed.")
    ap.add_argument("--prep-dir", type=Path, required=True)
    ap.add_argument("--runs", type=Path, nargs="+", required=True)
    ap.add_argument("--out-json", type=Path, help="Optional summary JSON output path")
    ap.add_argument("--paired-tsv", type=Path, help="Optional paired per-target bootstrap 95%% CI table (c9 control)")
    ap.add_argument("--skip-rmsd", action="store_true")
    ap.add_argument("--boot", type=int, default=5000)
    ap.add_argument("--compare-identity", action="store_true")
    args = ap.parse_args()

    results = [eval_run(args.prep_dir, d, args.skip_rmsd, args.boot) for d in args.runs]
    base_ws = results[0]["mean_wall_s"]

    print("\n=== CASF-2016 Pose, Ranking, Scoring & Stage-Latency Summary ===")
    hdr = f"{'Run':<32} {'Mode':<14} {'T':>2} {'N':>4} | {'Top1<=2A (95% CI)':<19} {'Top3':>5} {'MedR':>5} {'Site4A':>6} | {'Scor R':>6} | {'wall':>6} {'cpu':>6} {'grid':>5} {'srch':>6} {'Spd':>5}"
    print(hdr)
    print("-" * len(hdr))
    for r in results:
        spd = base_ws / r["mean_wall_s"] if (np.isfinite(base_ws) and np.isfinite(r["mean_wall_s"]) and r["mean_wall_s"] > 0) else float("nan")
        t1s = f"{r['top1_pct']:5.1f}% [{r['top1_ci'][0]:4.1f},{r['top1_ci'][1]:4.1f}]" if np.isfinite(r["top1_pct"]) else "n/a"
        t3s = f"{r['top3_pct']:4.1f}%" if np.isfinite(r["top3_pct"]) else " n/a"
        mrs = f"{r['med_rmsd']:5.2f}" if np.isfinite(r["med_rmsd"]) else "  n/a"
        s4s = f"{r['site_hit_4A_pct']:5.1f}%" if np.isfinite(r["site_hit_4A_pct"]) else "  n/a"
        gs = f"{r['mean_grid_s']:5.2f}" if np.isfinite(r["mean_grid_s"]) else "  n/a"
        ss = f"{r['mean_search_s']:6.2f}" if np.isfinite(r["mean_search_s"]) else "   n/a"
        print(f"{r['name']:<32} {r['mode']:<14} {r['cpus_per_job']:>2} {r['n']:>4} | {t1s:<19} {t3s:>5} {mrs:>5} {s4s:>6} | {r['pear_r']:6.3f} | {r['mean_wall_s']:6.2f} {r['mean_core_s']:6.2f} {gs} {ss} {spd:4.2f}x")

    # Multi-thread scaling summary when both T=1 and T>1 runs exist for the same (box, exh, engine),
    # paired strictly on their EXACT common pair_ids (e.g. cognate 285 T=1 paired against rep57 57 T=6).
    by_box_key = {(r["mode"].split("/")[-1], r["exh"], r["engine"], r["cpus_per_job"]): r for r in results}
    scaling_rows = []
    for (box, exh, eng, t), r_mt in sorted(by_box_key.items()):
        if t > 1 and (box, exh, eng, 1) in by_box_key:
            r_1t = by_box_key[(box, exh, eng, 1)]
            common_w = sorted(set(r_1t["pair_wall"]) & set(r_mt["pair_wall"]))
            common_c = sorted(set(r_1t["pair_core"]) & set(r_mt["pair_core"]))
            common_p = sorted(set(r_1t["pair_top1"]) & set(r_mt["pair_top1"]))
            w1 = float(np.mean([r_1t["pair_wall"][k] for k in common_w])) if common_w else r_1t["mean_wall_s"]
            wm = float(np.mean([r_mt["pair_wall"][k] for k in common_w])) if common_w else r_mt["mean_wall_s"]
            c1 = float(np.mean([r_1t["pair_core"][k] for k in common_c])) if common_c else r_1t["mean_core_s"]
            cm = float(np.mean([r_mt["pair_core"][k] for k in common_c])) if common_c else r_mt["mean_core_s"]
            sp = w1 / wm if wm > 0 else float("nan")
            eff = 100.0 * sp / t
            ovh = cm / c1 if c1 > 0 else float("nan")
            dt1 = (float(np.mean([r_mt["pair_top1"][k] for k in common_p])) - float(np.mean([r_1t["pair_top1"][k] for k in common_p]))) if common_p else (r_mt["top1_pct"] - r_1t["top1_pct"])
            scaling_rows.append((box, exh, eng, t, len(common_w), w1, wm, sp, eff, ovh, dt1))
    if scaling_rows:
        print("\n=== Multi-Thread Scaling Summary (1T vs MT Paired on Exact Common Complexes) ===")
        sh = f"{'Box':<8} {'Exh':>3} {'Engine':<14} {'T':>2} {'N':>3} | {'Wall 1T':>8} {'Wall MT':>8} {'Speedup':>8} {'Eff%':>6} {'CPU Ovh':>8} | {'dTop1<=2A':>9}"
        print(sh)
        print("-" * len(sh))
        for box, exh, eng, t, n_c, w1, wm, sp, eff, ovh, dt1 in scaling_rows:
            print(f"{box:<8} {exh:>3} {eng:<14} {t:>2} {n_c:>3} | {w1:7.2f}s {wm:7.2f}s {sp:7.2f}x {eff:5.1f}% {ovh:7.2f}x | {dt1:+8.1f}%")

    enr_runs = [r for r in results if r["enrichment"] is not None]
    if enr_runs:
        print("\n=== CASF-2016 Forward Screening / DUD-E-Z-Style Enrichment ===")
        eh = f"{'Run':<32} {'Tgt':>3} | {'AUC':>6} {'adjLogAUC':>9} {'BEDROC':>7} {'EF1%':>6} {'EF5%':>6} {'EF10%':>6} | {'Succ1%':>6} {'Succ5%':>6} | {'AUC_SC':>6} {'LogAUC_SC':>9} {'EF1_SC':>6}"
        print(eh)
        print("-" * len(eh))
        for r in enr_runs:
            e = r["enrichment"]
            print(
                f"{r['name']:<32} {e['n_targets']:>3} | "
                f"{e['AUC']:6.2f} {e['adjlogAUC']:9.2f} {e['BEDROC']:7.2f} {e['EF1']:6.2f} {e['EF5']:6.2f} {e['EF10']:6.2f} | "
                f"{e['Succ1']:5.1f}% {e['Succ5']:5.1f}% | "
                f"{e['AUC_sizecorr']:6.2f} {e['adjlogAUC_sizecorr']:9.2f} {e['EF1_sizecorr']:6.2f}"
            )

    if args.compare_identity and len(results) >= 2:
        ref = results[0]
        print(f"\n=== Score Identity vs {ref['name']} ===")
        for other in results[1:]:
            common = sorted(set(ref["scores_map"]) & set(other["scores_map"]))
            diffs = [abs(ref["scores_map"][k] - other["scores_map"][k]) for k in common]
            exact = sum(1 for d in diffs if d == 0.0)
            max_d = max(diffs) if diffs else float("nan")
            print(f"  {other['name']}: exact={exact}/{len(common)} max|dScore|={max_d:.6f}")

    if args.paired_tsv:
        write_paired_bootstrap(results, args.paired_tsv)

    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        clean = [{k: v for k, v in r.items() if k not in ("scores_map", "per_target_pose", "pair_wall", "pair_core", "pair_top1")} for r in results]
        args.out_json.write_text(json.dumps(clean, indent=2) + "\n")


if __name__ == "__main__":
    main()
