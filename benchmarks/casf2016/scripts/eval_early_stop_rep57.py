#!/usr/bin/env python3
"""Iso-compute exhaustiveness control & early-stopping sensitivity sweep (f in {0.10, 0.15, 0.20, 0.30})
across all 57 CASF-2016 cluster representatives (pocket mode, 1 thread, seed 20260101).
Compares full-budget VT Standard at reduced exhaustiveness (exh=2, 3) against Quick / Wide-Quick at exh=8.

[OUTPUT]
  benchmarks/casf2016/results/early_stop_ablation_rep57.tsv
"""
import argparse
import concurrent.futures
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import eval_casf2016 as ev  # noqa: E402
from rdkit import Chem
from rdkit.Chem import rdDetermineBonds, rdMolAlign

CASF = HERE.parent
REPO = CASF.parent.parent
DEFAULT_BIN = REPO / "engine/build/qvina2"
DEFAULT_PREP = Path("/home/mehmet/projects/bioinformatics/docking/casf2016/inputs/prep")
DEFAULT_OUT = CASF / "results/early_stop_ablation_rep57.tsv"

ARMS = [
    ("vt_std_e8",        ["--exhaustiveness", "8"]),
    ("vt_std_e3",        ["--exhaustiveness", "3"]),
    ("vt_std_e2",        ["--exhaustiveness", "2"]),
    ("vt_quick_f10",     ["--exhaustiveness", "8", "--early_stop_share", "0.10"]),
    ("vt_quick_f15",     ["--exhaustiveness", "8", "--early_stop_share", "0.15"]),
    ("vt_quick_f20",     ["--exhaustiveness", "8", "--early_stop_share", "0.20"]),
    ("vt_quick_f30",     ["--exhaustiveness", "8", "--early_stop_share", "0.30"]),
    ("vt_w_quick_f10",   ["--exhaustiveness", "8", "--wide", "--early_stop_share", "0.10"]),
    ("vt_w_quick_f15",   ["--exhaustiveness", "8", "--wide", "--early_stop_share", "0.15"]),
    ("vt_w_quick_f20",   ["--exhaustiveness", "8", "--wide", "--early_stop_share", "0.20"]),
    ("vt_w_quick_f30",   ["--exhaustiveness", "8", "--wide", "--early_stop_share", "0.30"]),
]


def parse_box_args(box_path: Path):
    return box_path.read_text().strip().split()


def calc_rmsds(ref_pdbqt: Path, out_pdbqt: Path):
    ref_atoms = ev.parse_pdbqt_models(ref_pdbqt, max_models=1)[0]
    ref = ev.mol_from_atoms(ref_atoms)
    rdDetermineBonds.DetermineConnectivity(ref)
    Chem.SanitizeMol(ref, Chem.SANITIZE_NONE)
    bonds = [(b.GetBeginAtomIdx(), b.GetEndAtomIdx()) for b in ref.GetBonds()]
    models = ev.parse_pdbqt_models(out_pdbqt, max_models=3)
    rmsds = []
    for atoms in models:
        if len(atoms) != len(ref_atoms):
            rmsds.append(float("nan"))
            continue
        rw = Chem.RWMol(ev.mol_from_atoms(atoms))
        for a, b in bonds:
            rw.AddBond(a, b, Chem.BondType.SINGLE)
        mob = rw.GetMol()
        Chem.SanitizeMol(mob, Chem.SANITIZE_NONE)
        rmsds.append(float(rdMolAlign.CalcRMS(mob, ref, maxMatches=100000)))
    r1 = rmsds[0] if rmsds else float("nan")
    r3 = min(r for r in rmsds if np.isfinite(r)) if any(np.isfinite(r) for r in rmsds) else float("nan")
    return r1, r3


def run_complex(args_tuple):
    pdb, prep_dir, bin_path, seed = args_tuple
    cdir = prep_dir / "complexes" / pdb
    rec = cdir / "rec.pdbqt"
    lig = cdir / "lig.pdbqt"
    box = parse_box_args(cdir / "box_pocket.txt")
    rows = []
    with tempfile.TemporaryDirectory() as td:
        for arm, flags in ARMS:
            out_pdbqt = Path(td) / f"{arm}.pdbqt"
            cmd = [
                str(bin_path), "--receptor", str(rec), "--ligand", str(lig),
                *box, *flags, "--cpu", "1", "--seed", str(seed), "--num_modes", "9",
                "--out", str(out_pdbqt),
            ]
            t0 = time.perf_counter()
            proc = subprocess.run(cmd, capture_output=True, text=True, check=True)
            wall = time.perf_counter() - t0
            m = re.search(r"^\s*1\s+([-+]?\d+\.\d+)", proc.stdout, re.M)
            score = float(m.group(1)) if m else float("nan")
            r1, r3 = calc_rmsds(lig, out_pdbqt)
            rows.append((pdb, arm, wall, score, r1, r3))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=str(DEFAULT_BIN))
    ap.add_argument("--prep-dir", default=str(DEFAULT_PREP))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--seed", type=int, default=20260101)
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()

    prep_dir = Path(args.prep_dir)
    manifest = prep_dir / "manifest_rep57.tsv"
    lines = manifest.read_text().strip().splitlines()
    idx = lines[0].split("\t").index("rec_pdb")
    pdbs = [ln.split("\t")[idx] for ln in lines[1:]]

    all_rows = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=args.workers) as ex:
        for res in ex.map(run_complex, [(p, prep_dir, Path(args.bin), args.seed) for p in pdbs]):
            all_rows.extend(res)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w") as f:
        f.write("pdb\tarm\twall_s\tscore\trmsd_top1\trmsd_top3\n")
        for r in all_rows:
            f.write(f"{r[0]}\t{r[1]}\t{r[2]:.4f}\t{r[3]:.3f}\t{r[4]:.4f}\t{r[5]:.4f}\n")

    print(f"Wrote {out_path} ({len(all_rows)} rows)")
    base_t = np.mean([r[2] for r in all_rows if r[1] == "vt_std_e8"])
    print(f"{'Arm':16s} | {'Top-1':6s} {'Top-3':6s} {'MedRMSD':7s} {'MeanWall':8s} {'Spd vs e8':9s}")
    for arm, _ in ARMS:
        sub = [r for r in all_rows if r[1] == arm]
        t1 = 100.0 * np.mean([r[4] <= 2.0 for r in sub])
        t3 = 100.0 * np.mean([r[5] <= 2.0 for r in sub])
        med = float(np.median([r[4] for r in sub]))
        wt = float(np.mean([r[2] for r in sub]))
        print(f"{arm:16s} | {t1:5.1f}% {t3:5.1f}% {med:6.2f}A {wt:7.2f}s {base_t/wt:7.2f}x")


if __name__ == "__main__":
    main()
