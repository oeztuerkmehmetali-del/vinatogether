#!/usr/bin/env bash
# Crash-safe, reboot-surviving 6-engine CASF-2016 benchmark controller on nikon (i7-14700K, 8 P-cores / 16 threads).
#
# Reboot survival:
#   - `install-cron` registers `@reboot` + `*/5 * * * *` watchdog calling `launch_nikon.sh start --auto`.
#   - `flock` prevents duplicate instances even if boot & cron overlap.
#   - Manual `stop` writes `runs/PAUSED` so cron will NOT restart while paused; `start` clears `runs/PAUSED`.
#   - Completion writes `runs/ALL_DONE` so cron becomes a zero-cost no-op once finished.
#
# CPU & Windows/Task Headroom Policy:
#   - Physical cores 0 & 1 (CPUs 0,1,2,3 = 4 threads = 25% of nikon) are ALWAYS left 100% FREE
#     for Windows and other nikon tasks. All workers run at nice 19 + ionice idle.
#   - Phase 1: CPUs 4,6,8,10,12,14 (6 physical P-cores, zero SMT).
#   - Phase 2: CPUs 4-15 (12 threads on the exact same 6 P-cores; CPUs 0-3 still 100% free).
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

export LD_LIBRARY_PATH="$DIR/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
SEED="${SEED:-20260101}"
PIDFILE="$DIR/runs/campaign.pid"
LOCKFILE="$DIR/runs/campaign.lock"
PAUSEFILE="$DIR/runs/PAUSED"
DONEFILE="$DIR/runs/ALL_DONE"
LOGFILE="$DIR/runs/campaign.log"
ENGINES=(qv21 qvw vt_std_quick vt_std vt_w_quick vt_w)

cmd="${1:-status}"
flag="${2:-}"

is_running() {
  [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null
}

case "$cmd" in
  start)
    mkdir -p "$DIR/runs"
    if [[ "$flag" == "--auto" ]]; then
      [[ -f "$DONEFILE" || -f "$PAUSEFILE" ]] && exit 0
    else
      rm -f "$PAUSEFILE" "$DONEFILE"
    fi
    exec 9>"$LOCKFILE"
    flock -n 9 || { [[ "$flag" == "--auto" ]] && exit 0; echo "Another start/resume is in progress."; exit 0; }
    if is_running; then
      [[ "$flag" == "--auto" ]] && exit 0
      echo "Nikon campaign already running (PGID $(cat "$PIDFILE")). Use: $0 status"
      exit 0
    fi
    setsid bash -c '
      set -euo pipefail
      export LD_LIBRARY_PATH="'"$DIR"'/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
      echo "=== [SESSION START @ $(date -u +%FT%TZ) | host=$(hostname)] ==="
      echo "=== [PHASE 1 @ $(date -u +%FT%TZ)] Official 285-Complex Pose/Blind/Ranking/Scoring + Official 57-Rep 6T Scaling (CPUs 4,6,8,10,12,14; CPUs 0-3 free) ==="
      taskset -c 4,6,8,10,12,14 nice -n 19 ionice -c 3 python3 "'"$DIR"'/run_campaign.py" \
        --prep-dir "'"$DIR"'/inputs/prep" --runs-dir "'"$DIR"'/runs" --bin-dir "'"$DIR"'/bin" \
        --total-cores 6 --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
        --tracks cognate:pocket:8:1 cognate:blind:16:1 rep57:pocket:8:6 rep57:blind:16:6
      echo "=== [PHASE 2 @ $(date -u +%FT%TZ)] Official 57x285 Forward Screening (CPUs 4-15; CPUs 0-3 free) ==="
      taskset -c 4-15 nice -n 19 ionice -c 3 python3 "'"$DIR"'/run_campaign.py" \
        --prep-dir "'"$DIR"'/inputs/prep" --runs-dir "'"$DIR"'/runs" --bin-dir "'"$DIR"'/bin" \
        --total-cores 12 --seed "'"$SEED"'" --engines '"${ENGINES[*]}"' \
        --tracks screening:pocket:8:1
      date -u +%FT%TZ > "'"$DONEFILE"'"
      echo "=== [ALL PHASES COMPLETE @ $(date -u +%FT%TZ)] ==="
    ' >> "$LOGFILE" 2>&1 < /dev/null &
    echo $! > "$PIDFILE"
    echo "Started CASF-2016 paper campaign on nikon (PGID $(cat "$PIDFILE"))."
    echo "Reboot auto-resume: $(crontab -l 2>/dev/null | grep -c 'launch_nikon.sh' || true) cron entries active."
    echo "Log: $LOGFILE"
    ;;

  install-cron)
    CUR="$(crontab -l 2>/dev/null | grep -v 'launch_nikon.sh' || true)"
    {
      [[ -n "$CUR" ]] && echo "$CUR"
      echo "@reboot /bin/bash $DIR/launch_nikon.sh start --auto"
      echo "*/5 * * * * /bin/bash $DIR/launch_nikon.sh start --auto"
    } | crontab -
    echo "Installed reboot + 5-min watchdog cron on nikon:"
    crontab -l | grep 'launch_nikon.sh'
    ;;

  status)
    if [[ -f "$DONEFILE" ]]; then
      echo "Nikon Orchestrator: ALL COMPLETE ($(cat "$DONEFILE"))"
    elif is_running; then
      echo "Nikon Orchestrator: RUNNING (PGID $(cat "$PIDFILE"))"
    elif [[ -f "$PAUSEFILE" ]]; then
      echo "Nikon Orchestrator: PAUSED (resume with: bash sync_nikon.sh start)"
    else
      echo "Nikon Orchestrator: NOT RUNNING (cron auto-resumes within 5m or run: bash sync_nikon.sh start)"
    fi
    echo "Reboot watchdog: $(crontab -l 2>/dev/null | grep -c 'launch_nikon.sh' || true) cron entries"
    echo ""
    python3 "$DIR/run_campaign.py" --runs-dir "$DIR/runs" --status
    echo ""
    echo "Active docking workers on nikon (pid, nice, cpu_id, nlwp/threads, comm):"
    ps -eo pid,ni,psr,nlwp,comm | awk 'NR==1 || /qvina|vt12/' | head -n 25
    ;;

  stop)
    mkdir -p "$DIR/runs"
    date -u +%FT%TZ > "$PAUSEFILE"
    if [[ -f "$PIDFILE" ]]; then
      PID="$(cat "$PIDFILE")"
      if kill -0 "$PID" 2>/dev/null; then
        echo "Stopping nikon campaign process group -$PID..."
        kill -TERM -- "-$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null || true
        sleep 1
        kill -KILL -- "-$PID" 2>/dev/null || true
      fi
      rm -f "$PIDFILE"
      echo "Paused cleanly on nikon (cron watchdog suppressed via runs/PAUSED; resume via: bash sync_nikon.sh start)."
    else
      echo "Marked PAUSED (no active PID file)."
    fi
    ;;

  *)
    echo "Usage: $0 {start [--auto]|status|stop|install-cron}"
    exit 1
    ;;
esac
