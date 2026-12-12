#!/usr/bin/env python3
"""Isolate compiler/LTO speed-up from C++ refactoring on QuickVina 2.1 (GCC 15 -O3 -flto vs prebuilt)
and quantify 3-seed stochastic variance across all 57 CASF-2016 cluster representatives.
Paper targets: Section 2.2, Extended Methods E3 (compiler-isolation control & multi-seed variance).

[INPUTS]
  --prep-dir  Prepared CASF-2016 directory (manifest_rep57.tsv + complexes/<pdb>/)
  --bin-dir   Directory containing qvina2.1, qvina2.1_gcc15, qvina-w, and vt12 (engine/build/qvina2)
[OUTPUT]
  --out       benchmarks/casf2016/results/qv21_gcc15_rep57_pocket_e8.tsv  (--mode compiler)
              benchmarks/casf2016/results/multiseed_rep57_pocket_e8.tsv   (--mode multiseed)

Usage:
  # Compiler isolation (interleaved 6 dedicated P-cores, seed 20260101):
  python3 benchmarks/casf2016/scripts/eval_qv21_gcc15_rep57.py --mode compiler --prep-dir benchmarks/casf2016/inputs/prep --bin-dir /path/to/bins --out benchmarks/casf2016/results/qv21_gcc15_rep57_pocket_e8.tsv

  # Multi-seed variance (seeds 20260101, 20260102, 20260103 across 6 engines, 57 reps):
  python3 benchmarks/casf2016/scripts/eval_qv21_gcc15_rep57.py --mode multiseed --prep-dir benchmarks/casf2016/inputs/prep --bin-dir /path/to/bins --out benchmarks/casf2016/results/multiseed_rep57_pocket_e8.tsv
"""
import argparse
import concurrent.futures
import re
import statistics
import subprocess
import time
from pathlib import Path

SCORE_RE = re.compile(r"^\s*1\s+([-+]?\d+\.\d+)", re.M)


def parse_box(p: Path):
    return dict(re.findall(r"--(\w+)\s+([-+]?\d+(?:\.\d+)?)", p.read_text()))


def load_rep57(prep_dir: Path):
    pdbs = []
    with (prep_dir / "manifest_rep57.tsv").open() as fh:
        hdr = fh.readline().strip().split("\t")
        idx = hdr.index("rec_pdb")
        for ln in fh:
            if ln.strip():
                pdbs.append(ln.strip().split("\t")[idx])
    return pdbs


def run_one(prep_dir: Path, out_dir: Path, pdb: str, seed: int, core: int | None, engines):
    cdir = prep_dir / "complexes" / pdb
    box = parse_box(cdir / "box_pocket.txt")
    res = []
    for ename, cmd_base in engines:
        out_pdbqt = out_dir / f"{pdb}_{ename}_s{seed}.pdbqt"
        prefix = (["taskset", "-c", str(core)] if core is not None else []) + ["nice", "-n", "19", "ionice", "-c", "3"]
        cmd = [
            *prefix, *cmd_base,
            "--receptor", str(cdir / "rec.pdbqt"),
            "--ligand", str(cdir / "lig.pdbqt"),
            "--center_x", box["center_x"], "--center_y", box["center_y"], "--center_z", box["center_z"],
            "--size_x", box["size_x"], "--size_y", box["size_y"], "--size_z", box["size_z"],
            "--exhaustiveness", "8", "--cpu", "1", "--seed", str(seed), "--num_modes", "9",
            "--out", str(out_pdbqt),
        ]
        t0 = time.perf_counter()
        p = subprocess.run(cmd, capture_output=True, text=True, check=True)
        wall = time.perf_counter() - t0
        m = SCORE_RE.search(p.stdout)
        score = float(m.group(1)) if m else float("nan")
        res.append((pdb, seed, ename, wall, score, str(out_pdbqt)))
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["compiler", "scip", "multiseed"], required=True)
    ap.add_argument("--prep-dir", required=True)
    ap.add_argument("--bin-dir", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--poses-dir", default="/tmp/vt_rep57_poses")
    ap.add_argument("--cores", default="4,6,8,10,12,14")
    ap.add_argument("--seeds", default="20260101,20260102,20260103")
    ap.add_argument("--workers", type=int, default=0)
    args = ap.parse_args()

    prep_dir = Path(args.prep_dir)
    bin_dir = Path(args.bin_dir)
    poses_dir = Path(args.poses_dir)
    poses_dir.mkdir(parents=True, exist_ok=True)
    pdbs = load_rep57(prep_dir)

    if args.mode == "compiler":
        engines = [
            ("qv21_prebuilt", [str(bin_dir / "qvina2.1")]),
            ("qv21_gcc15",    [str(bin_dir / "qvina2.1_gcc15")]),
            ("vt_std",        [str(bin_dir / "vt12")]),
        ]
        seeds = [20260101]
        cores = [int(c) for c in args.cores.split(",") if c.strip()]
        print(f"  Score bit-parity (prebuilt vs GCC15 QV2.1): {same}/{len(pdbs)}")
    elif args.mode == "scip":
        engines = [
            ("scip_qvina_gcc15", [str(bin_dir / "scip_qvina_gcc15")]),
            ("vt_std",           [str(bin_dir / "vt12")]),
        ]
        seeds = [20260101]
        cores = [int(c) for c in args.cores.split(",") if c.strip()]
    else:
        engines = [
            ("qv21",          [str(bin_dir / "qvina2.1")]),
            ("qvw",           [str(bin_dir / "qvina-w")]),
            ("vt_std",        [str(bin_dir / "vt12")]),
            ("vt_w",          [str(bin_dir / "vt12"), "--wide"]),
            ("vt_std_quick",  [str(bin_dir / "vt12"), "--early_stop_share", "0.20"]),
            ("vt_w_quick",    [str(bin_dir / "vt12"), "--wide", "--early_stop_share", "0.20"]),
        ]
        seeds = [int(s) for s in args.seeds.split(",") if s.strip()]
        cores = [int(c) for c in args.cores.split(",") if c.strip()] if args.workers <= 0 else [None] * args.workers

    t_all = time.perf_counter()
    tasks = [(pdb, seed) for seed in seeds for pdb in pdbs]
    buckets = [tasks[i::len(cores)] for i in range(len(cores))]

    def worker(core, plist):
        out = []
        for pdb, seed in plist:
            out.extend(run_one(prep_dir, poses_dir, pdb, seed, core, engines))
        return out

    rows = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(cores)) as ex:
        for f in [ex.submit(worker, c, b) for c, b in zip(cores, buckets)]:
            rows.extend(f.result())

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w") as fh:
        fh.write("pdb\tseed\tengine\twall_s\tscore\tpose_path\n")
        for r in sorted(rows):
            fh.write(f"{r[0]}\t{r[1]}\t{r[2]}\t{r[3]:.4f}\t{r[4]:.3f}\t{r[5]}\n")

    print(f"DONE {args.mode}: {len(rows)} dockings in {time.perf_counter()-t_all:.1f}s -> {out_path}", flush=True)
    if args.mode == "compiler":
        by = {}
        for pdb, seed, en, w, s, _ in rows:
            by.setdefault(en, {})[pdb] = (w, s)
        for en in ["qv21_prebuilt", "qv21_gcc15", "vt_std"]:
            ws = [by[en][p][0] for p in pdbs]
            print(f"  {en:14s}: mean={statistics.mean(ws):.3f}s  median={statistics.median(ws):.3f}s")
        m_pre = statistics.mean(by["qv21_prebuilt"][p][0] for p in pdbs)
        m_g15 = statistics.mean(by["qv21_gcc15"][p][0] for p in pdbs)
        m_vt = statistics.mean(by["vt_std"][p][0] for p in pdbs)
        r_comp = [by["qv21_prebuilt"][p][0] / by["qv21_gcc15"][p][0] for p in pdbs]
        r_refac = [by["qv21_gcc15"][p][0] / by["vt_std"][p][0] for p in pdbs]
        r_tot = [by["qv21_prebuilt"][p][0] / by["vt_std"][p][0] for p in pdbs]
        same = sum(1 for p in pdbs if abs(by["qv21_prebuilt"][p][1] - by["qv21_gcc15"][p][1]) < 1e-6)
        print(f"  Compiler (prebuilt -> GCC15 QV2.1): mean={m_pre/m_g15:.3f}x, median_ratio={statistics.median(r_comp):.3f}x")
        print(f"  Refactoring (GCC15 QV2.1 -> VT Std): mean={m_g15/m_vt:.3f}x, median_ratio={statistics.median(r_refac):.3f}x")
        print(f"  Combined (prebuilt QV2.1 -> VT Std): mean={m_pre/m_vt:.3f}x, median_ratio={statistics.median(r_tot):.3f}x")
        print(f"  Score bit-parity (prebuilt vs GCC15 QV2.1): {same}/{len(pdbs)}")
    elif args.mode == "scip":
        by = {}
        for pdb, seed, en, w, s, _ in rows:
            by.setdefault(en, {})[pdb] = (w, s)
        for en in ["scip_qvina_gcc15", "vt_std"]:
            ws = [by[en][p][0] for p in pdbs]
            print(f"  {en:17s}: mean={statistics.mean(ws):.3f}s  median={statistics.median(ws):.3f}s")
        m_scip = statistics.mean(by["scip_qvina_gcc15"][p][0] for p in pdbs)
        m_vt = statistics.mean(by["vt_std"][p][0] for p in pdbs)
        ratios = [by["scip_qvina_gcc15"][p][0] / by["vt_std"][p][0] for p in pdbs]
        print(f"  Pure refactoring (scip_qvina a75c260 -> vt_std, identical GCC 15): mean={m_scip/m_vt:.3f}x, median_ratio={statistics.median(ratios):.3f}x")


if __name__ == "__main__":
    main()
