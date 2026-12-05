#!/usr/bin/env bash
# Manage the full resumable 6-engine CASF-2016 paper benchmark on nikon from your local machine.
#
# Usage:
#   bash sync_nikon.sh push    # upload clean 285/285 inputs/prep + portable bin/lib + scripts to nikon:~/casf2016/
#   bash sync_nikon.sh start   # start or safely resume the full benchmark on nikon (idempotent after reboots!)
#   bash sync_nikon.sh status  # live progress table + CPU pinning verification on nikon
#   bash sync_nikon.sh stop    # cleanly pause nikon workers
#   bash sync_nikon.sh pull    # sync completed runs/ (poses, scores, status.json) back locally
#   bash sync_nikon.sh eval    # pull latest results & run full local evaluation into reports/
set -euo pipefail
cd "$(dirname "$0")"
CMD="${1:-status}"
REMOTE="${REMOTE:-nikon:casf2016}"
ENGINES=(qv21 qvw vt_std_quick vt_std vt_w_quick vt_w)

case "$CMD" in
  push)
    rm -rf bundle
    mkdir -p bundle/bin bundle/lib
    cp -f "$HOME/.local/bin/qvina2.1" bundle/bin/qvina2.1
    cp -f "../qvina/build/upstream-qvina-w/qvina-w" bundle/bin/qvina-w
    cp -f "../qvina/build/wide-10/qvina" bundle/bin/vt12
    chmod +x bundle/bin/* launch_nikon.sh
    # Bundle Boost + OpenMP shared libs needed by qvina-w and vt12 (leave nikon system glibc/libstdc++ native)
    for b in bundle/bin/*; do
      (ldd "$b" 2>/dev/null || true) | awk '/=> \// && ($3 ~ /libboost|libgomp/) {print $3}' | while read -r lib; do
        [ -f "$lib" ] && cp -L -f "$lib" bundle/lib/ || true
      done
    done
    ssh nikon "mkdir -p ~/casf2016/inputs ~/casf2016/runs"
    rsync -az run_casf2016.py run_campaign.py launch_nikon.sh bundle/ "$REMOTE/"
    rsync -az --delete inputs/prep/ "$REMOTE/inputs/prep/"
    rm -rf bundle
    echo "Pushed clean portable bundle + 285/285 inputs/prep to $REMOTE."
    ;;

  start)
    ssh nikon "bash ~/casf2016/launch_nikon.sh start"
    ;;

  install-cron)
    ssh nikon "bash ~/casf2016/launch_nikon.sh install-cron"
    ;;

  status)
    ssh nikon "bash ~/casf2016/launch_nikon.sh status"
    ;;

  stop)
    ssh nikon "bash ~/casf2016/launch_nikon.sh stop"
    ;;

  pull)
    mkdir -p runs_nikon
    rsync -az "$REMOTE/runs/" runs_nikon/
    echo "Pulled nikon results into $(pwd)/runs_nikon/"
    python3 run_campaign.py --runs-dir runs_nikon --status
    ;;

  eval)
    mkdir -p runs_nikon reports
    rsync -az "$REMOTE/runs/" runs_nikon/
    for tr_dir in runs_nikon/*/; do
      [[ -d "$tr_dir" ]] || continue
      tr="$(basename "$tr_dir")"
      runs_ready=()
      for eng in "${ENGINES[@]}"; do
        [[ -f "$tr_dir/$eng/scores.tsv" ]] && runs_ready+=("$tr_dir/$eng")
      done
      if [[ "${#runs_ready[@]}" -gt 0 ]]; then
        echo "=== Evaluating $tr (${#runs_ready[@]} engines) ==="
        python3 eval_casf2016.py \
          --prep-dir inputs/prep \
          --runs "${runs_ready[@]}" \
          --out-json "reports/${tr}.json" \
          --paired-tsv "reports/${tr}_paired.tsv"
      fi
    done
    for box_exh in pocket_e8 blind_e16; do
      t1_dir="runs_nikon/cognate_${box_exh}_t1"
      [[ -d "runs_nikon/rep57_${box_exh}_t1" ]] && t1_dir="runs_nikon/rep57_${box_exh}_t1"
      t6_dir="runs_nikon/rep57_${box_exh}_t6"
      if [[ -d "$t1_dir" && -d "$t6_dir" ]]; then
        comb=()
        for eng in "${ENGINES[@]}"; do
          [[ -f "$t1_dir/$eng/scores.tsv" ]] && comb+=("$t1_dir/$eng")
          [[ -f "$t6_dir/$eng/scores.tsv" ]] && comb+=("$t6_dir/$eng")
        done
        if [[ "${#comb[@]}" -ge 2 ]]; then
          echo ""
          echo "=== Combined 1T vs 6T Paired Scaling Report (57 official reps): $box_exh ==="
          python3 eval_casf2016.py \
            --prep-dir inputs/prep \
            --runs "${comb[@]}" \
            --out-json "reports/scaling_${box_exh}.json"
        fi
      fi
    done
    ;;

  *)
    echo "Usage: $0 {push|start|status|stop|pull|eval}" >&2
    exit 2
    ;;
esac
