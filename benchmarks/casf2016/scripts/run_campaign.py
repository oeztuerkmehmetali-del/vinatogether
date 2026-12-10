#!/usr/bin/env python3
"""Resumable multi-engine CASF-2016 campaign orchestrator, track timer, & live status dashboard.
Paper targets: Tables 1, 2, E1, E2; Figures 2–3 (see benchmarks/README.md)."""
import argparse
import json
import os
import socket
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
SIX_ENGINES = ["qv21", "qvw", "vt_std_quick", "vt_std", "vt_w_quick", "vt_w"]


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def print_status(runs_dir: Path):
    if not runs_dir.exists():
        print(f"No runs directory yet: {runs_dir}")
        return
    rows = []
    for st_file in sorted(runs_dir.glob("*/*/status.json")):
        try:
            d = json.loads(st_file.read_text())
            rows.append((st_file.parent.parent.name, st_file.parent.name, d))
        except Exception:
            pass
    if not rows:
        print(f"No status.json files found under {runs_dir}")
        return
    hdr = f"{'Track':<24} {'Engine':<13} {'State':<10} {'Done/Tot':>9} {'Pct':>6} {'Fail':>4} {'wall':>6} {'cpu':>6} {'grid':>5} {'srch':>6} {'ETA':>7} {'Updated'}"
    print(hdr)
    print("-" * len(hdr))
    for track, eng, d in rows:
        eta = d.get("eta_s")
        eta_s = f"{eta/60:.1f}m" if (eta is not None and d.get("state") == "running") else "-"
        ws = d.get("mean_wall_s", d.get("mean_core_s", 0))
        cs = d.get("mean_core_s", 0)
        gs = d.get("mean_grid_s", 0)
        ss = d.get("mean_search_s", 0)
        print(
            f"{track:<24} {eng:<13} {d.get('state','?'):<10} "
            f"{d.get('done',0):>4}/{d.get('total',0):<4} {d.get('pct',0):5.1f}% "
            f"{d.get('failed',0):>4} {ws:6.2f} {cs:6.2f} {gs:5.2f} {ss:6.2f} {eta_s:>7} {d.get('updated_at','')}"
        )


def parse_track(spec: str, default_cpus: int):
    parts = spec.split(":")
    if len(parts) == 3:
        return parts[0], parts[1], int(parts[2]), default_cpus, False
    if len(parts) == 4:
        return parts[0], parts[1], int(parts[2]), int(parts[3]), True
    sys.exit(f"Invalid track '{spec}' (expected manifest:box:exh or manifest:box:exh:cpus)")


def log_track_timing(runs_dir: Path, track: str, started_utc: str, finished_utc: str, wall_s: float,
                     cpus_per_job: int, procs: int, engines: list[str], status: str):
    p = runs_dir / "campaign_timings.tsv"
    if not p.exists():
        p.write_text("track\tstarted_utc\tfinished_utc\twall_s\tcpus_per_job\tprocs\tcpu_affinity\thost\tengines\tstatus\n")
    aff = ",".join(map(str, sorted(os.sched_getaffinity(0)))) if hasattr(os, "sched_getaffinity") else ""
    with p.open("a") as f:
        f.write(
            f"{track}\t{started_utc}\t{finished_utc}\t{wall_s:.2f}\t{cpus_per_job}\t{procs}\t"
            f"{aff}\t{socket.gethostname()}\t{','.join(engines)}\t{status}\n"
        )


def main():
    ap = argparse.ArgumentParser(description="Orchestrate & track resumable 6-engine CASF-2016 benchmark campaigns.")
    ap.add_argument("--prep-dir", type=Path, default=HERE.parent / "inputs" / "prep")
    ap.add_argument("--runs-dir", type=Path, default=HERE.parent / "runs")
    ap.add_argument("--bin-dir", type=Path, help="Optional portable bin directory")
    ap.add_argument("--tracks", nargs="+",
                    default=["cognate:pocket:8:1", "cognate:blind:16:1", "rep57:pocket:8:6", "rep57:blind:16:6", "screening:pocket:8:1"],
                    help="Tracks as manifest:box:exh[:cpus_per_job]")
    ap.add_argument("--engines", nargs="+", default=SIX_ENGINES, help="Engines to run")
    ap.add_argument("--total-cores", type=int, default=6,
                    help="Total core budget allocated to this campaign (procs = max(1, total_cores // cpus_per_job))")
    ap.add_argument("--procs", type=int, default=0, help="Explicit worker override (0 = auto from --total-cores)")
    ap.add_argument("--cpus-per-job", type=int, default=1, help="Default --cpu per job when track has 3 fields")
    ap.add_argument("--seed", type=int, default=20260101)
    ap.add_argument("--subset-clusters", type=int, default=0)
    ap.add_argument("--sequential", action="store_true", help="Run engines one-by-one instead of interleaved per-pair")
    ap.add_argument("--status", action="store_true", help="Print live status dashboard and exit")
    args = ap.parse_args()

    if args.status:
        print_status(args.runs_dir)
        return

    args.runs_dir.mkdir(parents=True, exist_ok=True)
    for spec in args.tracks:
        manifest, box, exh, cpus_per_job, explicit_t = parse_track(spec, args.cpus_per_job)
        procs = args.procs if args.procs > 0 else max(1, args.total_cores // cpus_per_job)
        track_name = f"{manifest}_{box}_e{exh}"
        if explicit_t or cpus_per_job != 1:
            track_name += f"_t{cpus_per_job}"
        if args.subset_clusters > 0:
            track_name += f"_c{args.subset_clusters}"
        track_dir = args.runs_dir / track_name

        t0 = time.perf_counter()
        started_utc = now_iso()
        if args.sequential:
            for eng in args.engines:
                out_dir = track_dir / eng
                cmd = [
                    sys.executable, str(HERE / "run_casf2016.py"),
                    "--prep-dir", str(args.prep_dir),
                    "--manifest", manifest,
                    "--box", box,
                    "--engine", eng,
                    "--exh", str(exh),
                    "--seed", str(args.seed),
                    "--procs", str(procs),
                    "--cpus-per-job", str(cpus_per_job),
                    "--subset-clusters", str(args.subset_clusters),
                    "--out-dir", str(out_dir),
                ]
                if args.bin_dir:
                    cmd += ["--bin-dir", str(args.bin_dir)]
                print(f"\n>>> Running {track_name} / {eng} (procs={procs}, cpu={cpus_per_job}) ...", flush=True)
                subprocess.run(cmd, check=True)
        else:
            cmd = [
                sys.executable, str(HERE / "run_casf2016.py"),
                "--prep-dir", str(args.prep_dir),
                "--manifest", manifest,
                "--box", box,
                "--engines", *args.engines,
                "--exh", str(exh),
                "--seed", str(args.seed),
                "--procs", str(procs),
                "--cpus-per-job", str(cpus_per_job),
                "--subset-clusters", str(args.subset_clusters),
                "--track-dir", str(track_dir),
            ]
            if args.bin_dir:
                cmd += ["--bin-dir", str(args.bin_dir)]
            print(f"\n>>> Running {track_name} (procs={procs}, cpu={cpus_per_job}, interleaved: {' '.join(args.engines)}) ...", flush=True)
            subprocess.run(cmd, check=True)

        log_track_timing(args.runs_dir, track_name, started_utc, now_iso(),
                         time.perf_counter() - t0, cpus_per_job, procs, args.engines, "done")

    print("\n=== Final Campaign Status ===")
    print_status(args.runs_dir)


if __name__ == "__main__":
    main()
