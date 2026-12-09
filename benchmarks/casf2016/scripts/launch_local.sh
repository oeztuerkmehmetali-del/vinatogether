#!/usr/bin/env bash
# Launch, monitor, pause/stop, or evaluate the resumable 6-engine CASF-2016 paper benchmark.
#
# Default profile (`paper` — full VinaTogether manuscript replacement for DUD-E-Z):
#   Phase 1 — Pinned strictly to the 8 physical Zen 5c cores (CPUs 4-11, NO SMT noise!)
#             at nice 19 + ionice idle (all 4 Zen 5 P-cores 0-3,12-15 + SMT 16-23 stay 100% free):
#     1. rep57:pocket:8:1     (57 official cluster reps, 8 jobs x --cpu 1)
#     2. rep57:pocket:8:8     (57 official cluster reps, 1 job  x --cpu 8 -> live latency & scaling)
#     3. rep57:blind:16:1     (57 official cluster reps, blind exh=16, 8 jobs x --cpu 1)
#     4. rep57:blind:16:8     (57 official cluster reps, blind exh=16, 1 job  x --cpu 8)
#     5. cognate:pocket:8:1   (all 285 complexes = 57x5 -> Ranking rho/tau/PI, Scoring R/SD, 285 Pose)
#     6. cognate:blind:16:1   (all 285 complexes -> 285 Whole-Protein Blind Pose + 95% CIs)
#     -> Auto-evaluates Phase 1 into reports/
#
#   Phase 2 — Pinned to all 16 Zen 5c threads (CPUs 4-11,16-23, nice 19 + ionice idle;
#             all 4 Zen 5 P-cores 0-3,12-15 remain 100% free):
#     7. screening:pocket:8:1 (official 57x285 = 16,245 cross-docking pairs -> ROC-AUC, adj logAUC,
#                              BEDROC a=80.5, EF1/5/10%, size-controlled residuals, paired bootstrap CIs)
#     -> Auto-evaluates Phase 2 into reports/
#
# Profiles:
#   bash launch_local.sh start [paper|rep57|phase1]
#   bash launch_local.sh status
#   bash launch_local.sh stop
#   bash launch_local.sh eval
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$DIR/.." && pwd)"
cd "$ROOT"

SEED="${SEED:-20260101}"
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
  for base in rep57_pocket_e8 rep57_blind_e16; do
    if [[ -d "$ROOT/runs/${base}_t1" && -d "$ROOT/runs/${base}_t8" ]]; then
      comb=()
      for eng in "${ENGINES[@]}"; do
        [[ -f "$ROOT/runs/${base}_t1/$eng/scores.tsv" ]] && comb+=("$ROOT/runs/${base}_t1/$eng")
        [[ -f "$ROOT/runs/${base}_t8/$eng/scores.tsv" ]] && comb+=("$ROOT/runs/${base}_t8/$eng")
      done
      if [[ "${#comb[@]}" -ge 2 ]]; then
        echo ""
        echo "=== Combined 1T vs 8T Scaling Report: $base ==="
        python3 "$DIR/eval_casf2016.py" \
          --prep-dir "$ROOT/inputs/prep" \
          --runs "${comb[@]}" \
          --out-json "$ROOT/results/${base}_scaling.json"
      fi
    fi
  done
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
        taskset -c 4-11 nice -n 19 ionice -c 3 python3 "'"$DIR"'/run_campaign.py" \
          --prep-dir "'"$ROOT"'/inputs/prep" --runs-dir "'"$ROOT"'/runs" \
          --total-cores 8 --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
          --tracks rep57:pocket:8:1 rep57:pocket:8:8 rep57:blind:16:1 rep57:blind:16:8
        bash "'"$DIR"'/launch_local.sh" eval
      ' >> "$LOGFILE" 2>&1 < /dev/null &
    elif [[ "$profile" == "phase1" ]]; then
      setsid bash -c '
        set -euo pipefail
        taskset -c 4-11 nice -n 19 ionice -c 3 python3 "'"$DIR"'/run_campaign.py" \
          --prep-dir "'"$ROOT"'/inputs/prep" --runs-dir "'"$ROOT"'/runs" \
          --total-cores 8 --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
          --tracks rep57:pocket:8:1 rep57:pocket:8:8 rep57:blind:16:1 rep57:blind:16:8 cognate:pocket:8:1 cognate:blind:16:1
        bash "'"$DIR"'/launch_local.sh" eval
      ' >> "$LOGFILE" 2>&1 < /dev/null &
    else
      # Full paper suite: Phase 1 (zero-SMT CPUs 4-11) -> eval -> Phase 2 screening (16 Zen 5c threads CPUs 4-11,16-23) -> eval
      setsid bash -c '
        set -euo pipefail
        echo "=== [PHASE 1] Pose + Blind + 1T/8T Scaling + Full-285 Ranking & Scoring (CPUs 4-11, zero SMT) ==="
        taskset -c 4-11 nice -n 19 ionice -c 3 python3 "'"$DIR"'/run_campaign.py" \
          --prep-dir "'"$ROOT"'/inputs/prep" --runs-dir "'"$ROOT"'/runs" \
          --total-cores 8 --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
          --tracks rep57:pocket:8:1 rep57:pocket:8:8 rep57:blind:16:1 rep57:blind:16:8 cognate:pocket:8:1 cognate:blind:16:1
        echo "=== [PHASE 1 EVAL] ==="
        bash "'"$DIR"'/launch_local.sh" eval
        echo "=== [PHASE 2] Official 57x285 Forward Screening AUC/EF/BEDROC (CPUs 4-11,16-23, 16 Zen 5c threads) ==="
        taskset -c 4-11,16-23 nice -n 19 ionice -c 3 python3 "'"$DIR"'/run_campaign.py" \
          --prep-dir "'"$ROOT"'/inputs/prep" --runs-dir "'"$ROOT"'/runs" \
          --total-cores 16 --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
          --tracks screening:pocket:8:1
        echo "=== [PHASE 2 EVAL] ==="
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
