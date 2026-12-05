#!/usr/bin/env bash
# Automated 1->2->3->4 device WebRTC P2P sweep across local, home, nikon, and bwcloud-tools
# Runs Quick (1..4) and Standard/normal (1..4) on 300 clean 3D ZINC molecules against PDB 3PTB.
set -uo pipefail
export PATH="/home/mehmet/.nvm/versions/node/v22.23.2/bin:$PATH"
cd "$(dirname "$0")"

SITE="${1:-https://192-52-42-129.sslip.io/}"
LIB="$(pwd)/zinc300.sdf"
ALL_LOG="sweep300_20261204_all.log"
: > "$ALL_LOG"

REMOTES_BY_N=(
  ""
  "home"
  "home,nikon"
  "home,nikon,bwcloud-tools"
)

for preset in quick normal; do
  for idx in 0 1 2 3; do
    ndev=$((idx + 1))
    rem="${REMOTES_BY_N[$idx]}"
    out="sweep300_20261204_${preset}_${ndev}.log"
    echo "=== [$(date +%T)] START 300-mol preset=$preset devices=$ndev remotes='${rem}' ===" | tee -a "$ALL_LOG"
    REMOTE="$rem" PRESET="$preset" LIB="$LIB" MAXS=2400 node series_win.mjs "$SITE" > "$out" 2>&1
    rc=$?
    cat "$out" >> "$ALL_LOG"
    echo "=== [$(date +%T)] DONE 300-mol preset=$preset devices=$ndev rc=$rc ===" | tee -a "$ALL_LOG"
    grep -E "^(PREPARED|GUESTS-READY|DEVICE|END|SETTLED|HOST|OWN|FAIL)" "$out" || true
    sleep 3
  done
done
echo "=== [$(date +%T)] ALL_8_300MOL_RUNS_FINISHED ===" | tee -a "$ALL_LOG"
