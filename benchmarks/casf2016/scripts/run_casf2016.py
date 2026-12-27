#!/usr/bin/env python3
"""Crash-safe, resumable, trackable parallel docking runner for CASF-2016 with full stage timing.
Paper targets: Tables 1, 2, E1, E2; Figures 2–3 (see benchmarks/README.md).

Supports all 6 benchmark engines (with portable --bin-dir override for custom installations):
  1. qv21          : Upstream QuickVina 2.1
  2. qvw           : Upstream QuickVina-W
  3. vt_std_quick  : VinaTogether Normal Quick (--early_stop_share 0.20)
  4. vt_std        : VinaTogether Normal Standard (defaults)
  5. vt_w_quick    : VinaTogether W Quick (--wide --early_stop_share 0.20)
  6. vt_w          : VinaTogether W Standard (--wide)

Full Speed Provenance (persisted in progress.tsv & scores.tsv across reboots/resumes):
  - started_utc, finished_utc : exact ISO-8601 UTC millisecond timestamps per docking job
  - wall_s                    : end-to-end docking wall seconds
  - cpu_s, user_s, sys_s      : exact per-child kernel CPU seconds via Linux os.wait4()
  - prep_s                    : in-binary preparation time (read_s + sf_setup_s + grid_s)
  - read_s                    : PDBQT input read time
  - grid_s                    : receptor affinity grid build time ("Analyzing the binding site")
  - search_s                  : MC/BFGS search time ("searching finished in X seconds")
  - refine_io_s               : pose refinement + output PDBQT write time
  - max_rss_kb                : peak resident memory via os.wait4() ru_maxrss
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
import platform
import random
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

DOCKING_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = DOCKING_ROOT.parent.parent
VT_BIN = REPO_ROOT / "engine" / "build" / "qvina2"

ENGINE_SPECS = {
    "qv21":         {"bin_names": ["qvina2.1"],         "default_path": Path.home() / ".local" / "bin" / "qvina2.1", "flags": []},
    "qvw":          {"bin_names": ["qvina-w"],          "default_path": Path.home() / ".local" / "bin" / "qvina-w",  "flags": []},
    "vt_std_quick": {"bin_names": ["qvina2", "vt12"],   "default_path": VT_BIN,                                      "flags": ["--early_stop_share", "0.20"]},
    "vt_std":       {"bin_names": ["qvina2", "vt12"],   "default_path": VT_BIN,                                      "flags": []},
    "vt_w_quick":   {"bin_names": ["qvina2", "vt12"],   "default_path": VT_BIN,                                      "flags": ["--wide", "--early_stop_share", "0.20"]},
    "vt_w":         {"bin_names": ["qvina2", "vt12"],   "default_path": VT_BIN,                                      "flags": ["--wide"]},
}
SIX_ENGINES = ["qv21", "qvw", "vt_std_quick", "vt_std", "vt_w_quick", "vt_w"]
SEARCH_RE = re.compile(r"searching finished in ([0-9.]+) seconds", re.I)

PROG_COLS = [
    "pair_id", "score", "cpu_s", "wall_s", "user_s", "sys_s",
    "prep_s", "read_s", "grid_s", "search_s", "refine_io_s", "max_rss_kb",
    "status", "started_utc", "finished_utc",
]


def resolve_engine(engine: str, bin_override: Path | None, bin_dir: Path | None):
    spec = ENGINE_SPECS[engine]
    p = None
    if bin_override:
        p = bin_override
    elif bin_dir:
        for name in spec["bin_names"]:
            if (bin_dir / name).exists():
                p = bin_dir / name
                break
    if p is None:
        if spec["default_path"].exists():
            p = spec["default_path"]
        else:
            for name in spec["bin_names"]:
                found = shutil.which(name)
                if found:
                    p = Path(found)
                    break
    if p is None:
        p = spec["default_path"]
    return p, list(spec["flags"])


def load_manifest(path: Path, subset_clusters: int = 0):
    lines = path.read_text().splitlines()
    hdr = lines[0].split("\t")
    rows = [dict(zip(hdr, l.split("\t"))) for l in lines[1:] if l.strip()]
    if subset_clusters > 0:
        targets = sorted({r["target"] for r in rows})[:subset_clusters]
        tset = set(targets)
        rows = [r for r in rows if r["target"] in tset]
    return rows


def parse_vina_scores(pose_path: Path):
    scores = []
    if not pose_path.exists() or pose_path.stat().st_size == 0:
        return scores
    try:
        for line in pose_path.read_text().splitlines():
            if line.startswith("REMARK VINA RESULT:"):
                parts = line.split()
                if len(parts) >= 4:
                    scores.append(float(parts[3]))
    except Exception:
        return []
    return scores


def empty_timing():
    return {
        "cpu_s": -1.0, "wall_s": -1.0, "user_s": -1.0, "sys_s": -1.0,
        "prep_s": -1.0, "read_s": -1.0, "grid_s": -1.0, "search_s": -1.0,
        "refine_io_s": -1.0, "max_rss_kb": 0,
        "started_utc": "", "finished_utc": "",
    }


def load_prior_timings(progress_path: Path) -> dict[str, dict]:
    """Recover full per-pair timing dicts from progress.tsv so resumed runs preserve exact stats."""
    timings: dict[str, dict] = {}
    if not progress_path.exists():
        return timings
    lines = progress_path.read_text().splitlines()
    if not lines:
        return timings
    hdr = lines[0].split("\t")
    for line in lines[1:]:
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) != len(hdr):
            continue
        rec = dict(zip(hdr, parts))
        if rec.get("status") != "ok":
            continue
        t = empty_timing()
        try:
            for k in ("cpu_s", "wall_s", "user_s", "sys_s", "prep_s", "read_s", "grid_s", "search_s", "refine_io_s"):
                if k in rec and rec[k] not in ("", "NA"):
                    t[k] = float(rec[k])
            if t["cpu_s"] < 0 and "secs" in rec:
                t["cpu_s"] = float(rec["secs"])
            if t["wall_s"] < 0:
                t["wall_s"] = t["cpu_s"]
            if "max_rss_kb" in rec and rec["max_rss_kb"] not in ("", "NA"):
                t["max_rss_kb"] = int(float(rec["max_rss_kb"]))
            t["started_utc"] = rec.get("started_utc", "")
            t["finished_utc"] = rec.get("finished_utc", rec.get("timestamp", ""))
            timings[rec["pair_id"]] = t
        except ValueError:
            pass
    return timings


def atomic_write_json(path: Path, data: dict):
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    os.replace(tmp, path)


def now_iso(ms: bool = False) -> str:
    dt = datetime.now(timezone.utc)
    if ms:
        return dt.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def run_one(task):
    eng, row, prep_dir, out_dir, bin_path, extra_flags, box_mode, exh, seed, cpus_per_job, num_modes, prior_map = task
    pair_id = row["pair_id"]
    rec_pdb = row["rec_pdb"]
    lig_pdb = row["lig_pdb"]
    pose_path = out_dir / "poses" / f"{pair_id}.out.pdbqt"
    tmp_pose = out_dir / "poses" / f"{pair_id}.out.pdbqt.tmp.{os.getpid()}.{threading.get_ident()}"
    err_path = out_dir / "logs" / f"{pair_id}.err"
    err_tmp = out_dir / "logs" / f"{pair_id}.err.tmp.{os.getpid()}.{threading.get_ident()}"

    # Resume-safe: skip if complete pose already exists
    existing = parse_vina_scores(pose_path)
    if existing:
        t = prior_map.get(pair_id, empty_timing())
        return (eng, row, existing[0], t, "cached")

    rec_qt = prep_dir / "complexes" / rec_pdb / "rec.pdbqt"
    lig_qt = prep_dir / "complexes" / lig_pdb / "lig.pdbqt"
    box_file = prep_dir / "complexes" / rec_pdb / f"box_{box_mode}.txt"
    box_args = box_file.read_text().strip().split()

    cmd = [
        str(bin_path),
        "--receptor", str(rec_qt),
        "--ligand", str(lig_qt),
        *box_args,
        "--exhaustiveness", str(exh),
        "--num_modes", str(num_modes),
        "--cpu", str(cpus_per_job),
        "--seed", str(seed),
        "--out", str(tmp_pose),
        *extra_flags,
    ]
    started_utc = now_iso(ms=True)
    t0 = time.perf_counter()
    t_read = t_sf = t_grid = t_search_start = t_search_done = None
    search_reported = None

    with err_tmp.open("w") as ef:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=ef, text=True, bufsize=1)
        assert proc.stdout is not None
        for line in proc.stdout:
            dt = time.perf_counter() - t0
            s = line.strip()
            if "Reading input" in s and "done." in s:
                t_read = dt
            elif "Setting up the scoring function" in s and "done." in s:
                t_sf = dt
            elif "Analyzing the binding site" in s and "done." in s:
                t_grid = dt
            elif "Performing search" in s:
                t_search_start = dt
            elif t_search_start is not None and t_search_done is None and s == "done.":
                t_search_done = dt
            else:
                m = SEARCH_RE.search(s)
                if m:
                    search_reported = float(m.group(1))
        proc.stdout.close()
        _, wait_status, rusage = os.wait4(proc.pid, 0)

    wall_s = time.perf_counter() - t0
    finished_utc = now_iso(ms=True)
    user_s = float(rusage.ru_utime)
    sys_s = float(rusage.ru_stime)
    cpu_s = user_s + sys_s
    max_rss_kb = int(rusage.ru_maxrss)
    rc = os.waitstatus_to_exitcode(wait_status)

    read_s = t_read if t_read is not None else -1.0
    if t_grid is not None:
        prep_s = t_grid
        grid_base = t_sf if t_sf is not None else (t_read if t_read is not None else 0.0)
        grid_s = max(0.0, t_grid - grid_base)
    else:
        prep_s = -1.0
        grid_s = -1.0

    if search_reported is not None:
        search_s = search_reported
    elif t_search_start is not None and t_search_done is not None:
        search_s = max(0.0, t_search_done - t_search_start)
    else:
        search_s = -1.0

    if prep_s >= 0 and search_s >= 0:
        refine_io_s = max(0.0, wall_s - prep_s - search_s)
    else:
        refine_io_s = -1.0

    timing = {
        "cpu_s": cpu_s, "wall_s": wall_s, "user_s": user_s, "sys_s": sys_s,
        "prep_s": prep_s, "read_s": read_s, "grid_s": grid_s, "search_s": search_s,
        "refine_io_s": refine_io_s, "max_rss_kb": max_rss_kb,
        "started_utc": started_utc, "finished_utc": finished_utc,
    }

    scores = parse_vina_scores(tmp_pose)
    if rc != 0 or not scores:
        err_txt = err_tmp.read_text(errors="replace")[-2000:] if err_tmp.exists() else ""
        err_path.write_text(err_txt if err_txt.strip() else f"rc={rc}")
        err_tmp.unlink(missing_ok=True)
        tmp_pose.unlink(missing_ok=True)
        return (eng, row, None, timing, f"FAIL(rc={rc})")

    os.replace(tmp_pose, pose_path)
    err_tmp.unlink(missing_ok=True)
    err_path.unlink(missing_ok=True)
    return (eng, row, scores[0], timing, "ok")


class EngineContext:
    def __init__(self, eng: str, out_dir: Path, bin_path: Path, flags: list[str], rows: list[dict], args, total_engines: int):
        self.eng = eng
        self.out_dir = out_dir
        self.bin_path = bin_path
        self.flags = flags
        self.rows = rows
        self.args = args
        self.total = len(rows)
        self.total_engines = max(1, total_engines)

        (out_dir / "poses").mkdir(parents=True, exist_ok=True)
        (out_dir / "logs").mkdir(parents=True, exist_ok=True)
        for tmp in (out_dir / "poses").glob("*.tmp.*"):
            tmp.unlink(missing_ok=True)
        for tmp in (out_dir / "logs").glob("*.tmp.*"):
            tmp.unlink(missing_ok=True)

        self.progress_path = out_dir / "progress.tsv"
        self.status_path = out_dir / "status.json"
        self.prior_map = load_prior_timings(self.progress_path)
        if not self.progress_path.exists():
            self.progress_path.write_text("\t".join(PROG_COLS) + "\n")

        git_sha = None
        git_dirty = None
        if (Path(__file__).resolve().parents[3] / ".git").exists():
            try:
                cwd = Path(__file__).resolve().parent
                git_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=cwd, text=True).strip()
                git_dirty = bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=cwd, text=True).strip())
            except Exception:
                pass
        meta = {
            "engine": eng,
            "bin": str(bin_path),
            "bin_md5": hashlib.md5(bin_path.read_bytes()).hexdigest(),
            "git_sha": git_sha,
            "git_dirty": git_dirty,
            "argv": sys.argv,
            "flags": flags,
            "manifest": args.manifest,
            "box": args.box,
            "exh": args.exh,
            "num_modes": args.num_modes,
            "seed": args.seed,
            "cpus_per_job": args.cpus_per_job,
            "procs": args.procs,
            "interleaved_engines": total_engines,
            "subset_clusters": args.subset_clusters,
            "n_pairs": len(rows),
            "host": socket.gethostname(),
            "arch": platform.machine(),
            "cpu_affinity": sorted(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None,
            "nice": os.nice(0),
            "timing_metric": "wait4_cpu_s",
            "stage_timings": ["prep_s", "read_s", "grid_s", "search_s", "refine_io_s"],
        }
        atomic_write_json(out_dir / "run_meta.json", meta)

        self.started_iso = now_iso()
        self.t_start = time.perf_counter()
        self.ok = 0
        self.cached = 0
        self.ran = 0
        self.fail = 0
        self.cpu_s_sum = 0.0
        self.wall_s_sum = 0.0
        self.prep_s_sum = 0.0
        self.grid_s_sum = 0.0
        self.search_s_sum = 0.0
        self.timed = 0
        self.staged = 0
        self.results_map: dict[str, tuple[dict, float | None, dict, str]] = {}
        self.prog_f = self.progress_path.open("a")
        self.write_status("running")

    def write_status(self, run_state: str):
        done = self.ok + self.fail
        rem = self.total - done
        mean_cs = self.cpu_s_sum / self.timed if self.timed else 0.0
        mean_ws = self.wall_s_sum / self.timed if self.timed else 0.0
        mean_prep = self.prep_s_sum / self.staged if self.staged else 0.0
        mean_grid = self.grid_s_sum / self.staged if self.staged else 0.0
        mean_search = self.search_s_sum / self.staged if self.staged else 0.0
        eff_jobs = max(1e-6, self.args.procs / self.total_engines)
        eta_s = (rem * mean_ws / eff_jobs) if self.timed else None
        atomic_write_json(self.status_path, {
            "state": run_state,
            "engine": self.eng,
            "track": f"{self.args.manifest}_{self.args.box}_e{self.args.exh}",
            "done": done,
            "ok": self.ok,
            "cached": self.cached,
            "ran_this_session": self.ran,
            "failed": self.fail,
            "total": self.total,
            "pct": round(100.0 * done / max(1, self.total), 2),
            "mean_core_s": round(mean_cs, 3),
            "mean_wall_s": round(mean_ws, 3),
            "mean_prep_s": round(mean_prep, 3),
            "mean_grid_s": round(mean_grid, 3),
            "mean_search_s": round(mean_search, 3),
            "eta_s": round(eta_s, 1) if eta_s is not None else None,
            "host": socket.gethostname(),
            "pid": os.getpid(),
            "started_at": self.started_iso,
            "updated_at": now_iso(),
        })

    def _fmt_progress(self, pair_id: str, score: float | None, t: dict, status: str) -> str:
        sc = f"{score:.4f}" if score is not None else "NA"
        return (
            f"{pair_id}\t{sc}\t{t['cpu_s']:.3f}\t{t['wall_s']:.3f}\t{t['user_s']:.3f}\t{t['sys_s']:.3f}\t"
            f"{t['prep_s']:.3f}\t{t['read_s']:.3f}\t{t['grid_s']:.3f}\t{t['search_s']:.3f}\t{t['refine_io_s']:.3f}\t"
            f"{t['max_rss_kb']}\t{status}\t{t['started_utc']}\t{t['finished_utc']}\n"
        )

    def record(self, row, score, t: dict, status: str):
        self.results_map[row["pair_id"]] = (row, score, t, status)
        if score is not None:
            self.ok += 1
            if status == "cached":
                self.cached += 1
            else:
                self.ran += 1
                self.prog_f.write(self._fmt_progress(row["pair_id"], score, t, "ok"))
                self.prog_f.flush()
            if t["cpu_s"] >= 0:
                self.cpu_s_sum += t["cpu_s"]
                self.wall_s_sum += max(t["wall_s"], 0.0)
                self.timed += 1
            if t["prep_s"] >= 0 and t["search_s"] >= 0:
                self.prep_s_sum += t["prep_s"]
                self.grid_s_sum += max(t["grid_s"], 0.0)
                self.search_s_sum += t["search_s"]
                self.staged += 1
        else:
            self.fail += 1
            self.prog_f.write(self._fmt_progress(row["pair_id"], None, t, status))
            self.prog_f.flush()
        self.write_status("running")

    def finish(self):
        self.prog_f.close()
        out_lines = [
            "pair_id\trec_pdb\tlig_pdb\ttarget\tlogka\tis_native\tscore\t"
            "secs\twall_s\tuser_s\tsys_s\tprep_s\tread_s\tgrid_s\tsearch_s\trefine_io_s\tmax_rss_kb\t"
            "started_utc\tfinished_utc\tstatus"
        ]
        for r in self.rows:
            row, score, t, status = self.results_map[r["pair_id"]]
            sc_str = f"{score:.4f}" if score is not None else "NA"
            out_lines.append(
                f"{row['pair_id']}\t{row['rec_pdb']}\t{row['lig_pdb']}\t{row['target']}\t"
                f"{row['logka']}\t{row['is_native']}\t{sc_str}\t"
                f"{t['cpu_s']:.3f}\t{t['wall_s']:.3f}\t{t['user_s']:.3f}\t{t['sys_s']:.3f}\t"
                f"{t['prep_s']:.3f}\t{t['read_s']:.3f}\t{t['grid_s']:.3f}\t{t['search_s']:.3f}\t{t['refine_io_s']:.3f}\t"
                f"{t['max_rss_kb']}\t{t['started_utc']}\t{t['finished_utc']}\t{status}"
            )
        tmp_scores = self.out_dir / "scores.tsv.tmp"
        tmp_scores.write_text("\n".join(out_lines) + "\n")
        os.replace(tmp_scores, self.out_dir / "scores.tsv")
        self.write_status("done" if self.fail == 0 else "done_with_failures")
        wall = time.perf_counter() - self.t_start
        mean_cs = self.cpu_s_sum / self.timed if self.timed else 0.0
        mean_pr = self.prep_s_sum / self.staged if self.staged else 0.0
        mean_sr = self.search_s_sum / self.staged if self.staged else 0.0
        print(
            f"[{self.eng:<12} | {self.args.manifest}/{self.args.box} | exh={self.args.exh} | cpu={self.args.cpus_per_job}] "
            f"ok={self.ok}/{self.total} (cached={self.cached}, ran={self.ran}) fail={self.fail} "
            f"wall={wall:.2f}s mean_cpu={mean_cs:.2f}s (prep={mean_pr:.2f}s, search={mean_sr:.2f}s)",
            flush=True,
        )


def main():
    ap = argparse.ArgumentParser(description="Crash-safe resumable docking runner for CASF-2016.")
    ap.add_argument("--prep-dir", type=Path, required=True)
    ap.add_argument("--manifest", choices=["cognate", "rep57", "cross_rep", "cross_intra", "screening"], default="cognate")
    ap.add_argument("--box", choices=["pocket", "blind"], default="pocket")
    ap.add_argument("--engine", choices=list(ENGINE_SPECS.keys()), help="Single engine to run (writes to --out-dir)")
    ap.add_argument("--engines", nargs="+", choices=list(ENGINE_SPECS.keys()),
                    help="Interleaved multi-engine mode (writes to --track-dir/<engine> with per-pair shuffled order)")
    ap.add_argument("--bin", type=Path, help="Override engine binary path (single-engine mode)")
    ap.add_argument("--bin-dir", type=Path, help="Directory holding engine binaries (qvina2, qvina2.1, qvina-w)")
    ap.add_argument("--extra", nargs="*", default=[], help="Extra engine CLI flags")
    ap.add_argument("--exh", type=int, default=8)
    ap.add_argument("--num-modes", type=int, default=9)
    ap.add_argument("--seed", type=int, default=20260101)
    ap.add_argument("--procs", type=int, default=max(1, (os.cpu_count() or 4) - 2), help="Parallel docking jobs")
    ap.add_argument("--cpus-per-job", type=int, default=1, help="Threads per docking job (--cpu)")
    ap.add_argument("--subset-clusters", type=int, default=0, help="Run only first N clusters (0 = all 57)")
    ap.add_argument("--out-dir", type=Path, help="Output directory for single --engine mode")
    ap.add_argument("--track-dir", type=Path, help="Track directory for interleaved --engines mode (<track-dir>/<engine>)")
    args = ap.parse_args()

    if args.engines:
        if not args.track_dir:
            sys.exit("--engines requires --track-dir")
        eng_list = list(args.engines)
    elif args.engine:
        if not args.out_dir:
            sys.exit("--engine requires --out-dir")
        eng_list = [args.engine]
    else:
        sys.exit("Provide either --engine + --out-dir or --engines + --track-dir")

    manifest_path = args.prep_dir / f"manifest_{args.manifest}.tsv"
    if not manifest_path.exists():
        sys.exit(f"Manifest not found: {manifest_path}")
    rows = load_manifest(manifest_path, args.subset_clusters)

    ctxs: dict[str, EngineContext] = {}
    for eng in eng_list:
        bin_path, base_flags = resolve_engine(eng, args.bin if not args.engines else None, args.bin_dir)
        if not bin_path.exists():
            sys.exit(f"Engine binary not found for {eng}: {bin_path}")
        out_dir = (args.track_dir / eng) if args.engines else args.out_dir
        ctxs[eng] = EngineContext(eng, out_dir, bin_path, base_flags + args.extra, rows, args, len(eng_list))

    # Build interleaved task list with deterministic per-pair engine shuffle
    rng = random.Random(args.seed)
    tasks = []
    for r in rows:
        order = list(eng_list)
        if len(order) > 1:
            rng.shuffle(order)
        for eng in order:
            c = ctxs[eng]
            tasks.append((
                eng, r, args.prep_dir, c.out_dir, c.bin_path, c.flags,
                args.box, args.exh, args.seed, args.cpus_per_job, args.num_modes, c.prior_map,
            ))

    lock = threading.Lock()
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.procs) as ex:
        futs = [ex.submit(run_one, t) for t in tasks]
        for fut in concurrent.futures.as_completed(futs):
            eng, row, score, timing, status = fut.result()
            with lock:
                ctxs[eng].record(row, score, timing, status)

    for eng in eng_list:
        ctxs[eng].finish()


if __name__ == "__main__":
    main()
