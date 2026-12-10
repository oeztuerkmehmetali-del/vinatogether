#!/usr/bin/env bash
# Launch, monitor, pause/stop, or evaluate the resumable 6-engine CASF-2016 paper benchmark.
# Paper targets: Tables 1, 2, E1, E2; Figures 2–3 (see benchmarks/README.md).
#
# Default profile (`paper` — full 5-track VinaTogether CASF-2016 manuscript suite):
#   Phase 1 — Pinned to dedicated physical cores without SMT noise (`CORES_P1`, default 6;
#             set `TASKSET_P1` e.g. `4,6,8,10,12,14` to pin specific physical P-cores):
#     1. cognate:pocket:8:1   (all 285 complexes, 1 thread/job -> Pose, Scoring R, Ranking rho)
#     2. cognate:blind:16:1   (all 285 complexes, whole-protein blind, 1 thread/job)
#     3. rep57:pocket:8:6     (57 official cluster reps, MT_THREADS=6 -> 1T vs 6T scaling)
#     4. rep57:blind:16:6     (57 official cluster reps, blind exh=16, MT_THREADS=6 -> blind grid scaling)
#     -> Evaluates Phase 1 into results/
#
#   Phase 2 — Single-threaded workers across `CORES_P2` threads (default 12; optional `TASKSET_P2`):
#     5. screening:pocket:8:1 (official 57x285 = 16,245 cross-docking pairs -> exact tie-averaged ROC-AUC,
#                              BEDROC a=80.5, EF1/5%, Hit Rate, size-controlled residuals, paired bootstrap CIs)
#     -> Evaluates Phase 2 into results/ via eval_casf2016.py and eval_tieavg.py
#
# Profiles:
#   bash launch_local.sh start [paper|phase1|rep57]
#   bash launch_local.sh status
#   bash launch_local.sh stop
#   bash launch_local.sh eval
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$DIR/.." && pwd)"
cd "$ROOT"

SEED="${SEED:-20260101}"
CORES_P1="${CORES_P1:-6}"
CORES_P2="${CORES_P2:-12}"
MT_THREADS="${MT_THREADS:-6}"
TASKSET_P1="${TASKSET_P1:-}"
TASKSET_P2="${TASKSET_P2:-}"
PIDFILE="$ROOT/runs/campaign.pid"
LOGFILE="$ROOT/runs/campaign.log"
ENGINES=(qv21 qvw vt_std_quick vt_std vt_w_quick vt_w)

cmd="${1:-status}"
profile="${2:-paper}"

run_eval() {
  mkdir -p "$ROOT/results"
  for tr_dir in "$ROOT"/runs/*/; do
    [[ -d "$tr_dir" ]] || continue
    tr="$(basename "$tr_dir")"
    runs_ready=()
    for eng in "${ENGINES[@]}"; do
      [[ -f "$tr_dir/$eng/scores.tsv" ]] && runs_ready+=("$tr_dir/$eng")
    done
    if [[ "${#runs_ready[@]}" -gt 0 ]]; then
      echo "=== Evaluating $tr (${#runs_ready[@]} engines) ==="
      python3 "$DIR/eval_casf2016.py" \
        --prep-dir "$ROOT/inputs/prep" \
        --runs "${runs_ready[@]}" \
        --out-json "$ROOT/results/${tr}.json" \
        --paired-tsv "$ROOT/results/${tr}_paired.tsv"
    fi
  done
  if [[ -d "$ROOT/runs/screening_pocket_e8_t1" ]]; then
    echo ""
    echo "=== Exact Tie-Averaged Forward Screening & Paired Bootstrap CIs ==="
    python3 "$DIR/eval_tieavg.py"
  fi
}

pin_cmd() {
  local mask="$1"; shift
  if [[ -n "$mask" ]]; then
    taskset -c "$mask" nice -n 19 ionice -c 3 "$@"
  else
    nice -n 19 ionice -c 3 "$@"
  fi
}

case "$cmd" in
  start)
    mkdir -p "$ROOT/runs"
    if [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "Campaign already running (PGID $(cat "$PIDFILE")). Use: $0 status"
      exit 0
    fi

    if [[ "$profile" == "rep57" ]]; then
      setsid bash -c '
        set -euo pipefail
        '"$(declare -f pin_cmd)"'
        pin_cmd "'"$TASKSET_P1"'" python3 "'"$DIR"'/run_campaign.py" \
          --prep-dir "'"$ROOT"'/inputs/prep" --runs-dir "'"$ROOT"'/runs" \
          --total-cores "'"$CORES_P1"'" --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
          --tracks rep57:pocket:8:'"$MT_THREADS"' rep57:blind:16:'"$MT_THREADS"'
        bash "'"$DIR"'/launch_local.sh" eval
      ' >> "$LOGFILE" 2>&1 < /dev/null &
    elif [[ "$profile" == "phase1" ]]; then
      setsid bash -c '
        set -euo pipefail
        '"$(declare -f pin_cmd)"'
        pin_cmd "'"$TASKSET_P1"'" python3 "'"$DIR"'/run_campaign.py" \
          --prep-dir "'"$ROOT"'/inputs/prep" --runs-dir "'"$ROOT"'/runs" \
          --total-cores "'"$CORES_P1"'" --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
          --tracks cognate:pocket:8:1 cognate:blind:16:1 rep57:pocket:8:'"$MT_THREADS"' rep57:blind:16:'"$MT_THREADS"'
        bash "'"$DIR"'/launch_local.sh" eval
      ' >> "$LOGFILE" 2>&1 < /dev/null &
    else
      setsid bash -c '
        set -euo pipefail
        '"$(declare -f pin_cmd)"'
        echo "=== [PHASE 1] Cognate Pocket/Blind (285) + 6-Core Scaling (57) ==="
        pin_cmd "'"$TASKSET_P1"'" python3 "'"$DIR"'/run_campaign.py" \
          --prep-dir "'"$ROOT"'/inputs/prep" --runs-dir "'"$ROOT"'/runs" \
          --total-cores "'"$CORES_P1"'" --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
          --tracks cognate:pocket:8:1 cognate:blind:16:1 rep57:pocket:8:'"$MT_THREADS"' rep57:blind:16:'"$MT_THREADS"'
        bash "'"$DIR"'/launch_local.sh" eval
        echo "=== [PHASE 2] Official 57x285 Cross-Docking Screening (16,245 pairs/engine) ==="
        pin_cmd "'"$TASKSET_P2"'" python3 "'"$DIR"'/run_campaign.py" \
          --prep-dir "'"$ROOT"'/inputs/prep" --runs-dir "'"$ROOT"'/runs" \
          --total-cores "'"$CORES_P2"'" --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
          --tracks screening:pocket:8:1
        bash "'"$DIR"'/launch_local.sh" eval
      ' >> "$LOGFILE" 2>&1 < /dev/null &
    fi

    echo $! > "$PIDFILE"
    echo "Started CASF-2016 [$profile] campaign (PGID $(cat "$PIDFILE"))."
    echo "Log: $LOGFILE"
    ;;

  status)
    if [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "Orchestrator: RUNNING (PGID $(cat "$PIDFILE"))"
    else
      echo "Orchestrator: NOT RUNNING"
    fi
    echo ""
    python3 "$DIR/run_campaign.py" --runs-dir "$ROOT/runs" --status
    echo ""
    echo "Active docking workers (pid, nice, cpu_id, nlwp/threads, comm):"
    ps -eo pid,ni,psr,nlwp,comm | awk 'NR==1 || /qvina|vt12/' | head -n 25
    ;;

  stop)
    if [[ -f "$PIDFILE" ]]; then
      PID="$(cat "$PIDFILE")"
      if kill -0 "$PID" 2>/dev/null; then
        echo "Stopping campaign process group -$PID (orchestrator + all docking workers)..."
        kill -TERM -- "-$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null || true
        sleep 1
        kill -KILL -- "-$PID" 2>/dev/null || true
      fi
      rm -f "$PIDFILE"
      echo "Stopped cleanly (atomic pose writes guarantee safe resume via: $0 start)."
    else
      echo "No PID file found ($PIDFILE)."
    fi
    ;;

  eval)
    run_eval
    ;;

  *)
    echo "Usage: $0 {start [paper|phase1|rep57]|status|stop|eval}"
    exit 1
    ;;
esac
