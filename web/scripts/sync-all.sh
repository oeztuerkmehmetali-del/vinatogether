#!/usr/bin/env bash
# Build the VinaTogether static web bundle once and deploy dist/ to the configured rsync destination.
# Usage:
#   DEPLOY_TARGET="user@host:/srv/vinatogether/dist/" bash scripts/sync-all.sh [--watch]
# Defaults to DEPLOY_TARGET="bwcloud-tools:/srv/vinatogether/dist/".
set -uo pipefail
cd "$(dirname "$0")/.."
LOG="$(mktemp -t sync-all.XXXXXX)"
RSYNC=(rsync -az --delete-after --delay-updates)
TARGET="${DEPLOY_TARGET:-bwcloud-tools:/srv/vinatogether/dist/}"

sync() {
  cp -f ../LICENSE public/LICENSE.txt
  cp -f ../SECURITY.md public/SECURITY.md
  cp -f ../THIRD_PARTY_LICENSES.md public/THIRD_PARTY_LICENSES.txt
  [ -f ../paper/VinaTogether_paper.pdf ] && cp -f ../paper/VinaTogether_paper.pdf public/VinaTogether_paper.pdf
  [ -f ../paper/main.tex ] && awk '/^\\input\{numbers\.tex\}/ && system("test -f ../paper/numbers.tex") == 0 { while ((getline l < "../paper/numbers.tex") > 0) print l; close("../paper/numbers.tex"); next } { print }' ../paper/main.tex > public/VinaTogether_paper.tex
  # Clear local dev VITE_TURN_* overrides unless PROD_TURN=1 is explicitly set, so private .env.local credentials never leak into public bundles.
  local turn_env=(VITE_TURN_URLS= VITE_TURN_USERNAME= VITE_TURN_CREDENTIAL=)
  [ "${PROD_TURN:-0}" = "1" ] && turn_env=()
  if ! env "${turn_env[@]}" npm run build >"$LOG" 2>&1 || [ ! -s dist/index.html ]; then
    echo "$(date +%T) build FAILED, nothing synced (see $LOG)"; return 1
  fi
  if "${RSYNC[@]}" --chmod=D755,F644 dist/ "$TARGET"; then
    rm -f "$LOG"
    echo "$(date +%T) synced -> $TARGET"
  else
    echo "$(date +%T) deploy FAILED ($TARGET)"
    return 1
  fi
}
sync || exit 1
[ "${1:-}" = "--watch" ] || exit 0
inotifywait -mqr -e close_write,create,delete,move src public wasm samples index.html vite.config.ts package.json |
while read -r _; do
  while read -r -t 0.5 _; do :; done
  sync || true
done
