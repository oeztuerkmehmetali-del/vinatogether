#!/usr/bin/env bash
# Build once on this laptop (source of truth) and mirror it to every host that serves VinaTogether:
#   home    ~/webdock               local preview mirror (serve_isolated.py :8097)
#   nikon   /srv/webdock            workstation preview mirror (caddy :8097)
#   bwcloud /srv/vinatogether/dist  production nginx, https://vinatogether.192-52-42-129.sslip.io/ (deploy/bwcloud-user-data.yaml)
# A failed or empty build copies nothing, so the sites keep the last good build; one host failing does not stop the others.
# Usage: scripts/sync-all.sh [--watch]   (subset: SYNC_HOSTS="home bwcloud")
set -uo pipefail
cd "$(dirname "$0")/.."
LOG="$(mktemp -t sync-all.XXXXXX)"
# --delete-after --delay-updates: old hashed assets stay until the new index.html is in place
RSYNC=(rsync -az --delete-after --delay-updates)
PROJECT=(--exclude node_modules --exclude .git --exclude tools/vendor --exclude serve_isolated.py --exclude serve.log --exclude compat.html ./)
push() {
  case "$1" in
    home)    "${RSYNC[@]}" "${PROJECT[@]}" home:webdock/ ;;
    nikon)   "${RSYNC[@]}" "${PROJECT[@]}" nikon:/srv/webdock/ ;;
    bwcloud) "${RSYNC[@]}" --chmod=D755,F644 dist/ bwcloud-tools:/srv/vinatogether/dist/ ;;
    *) echo "unknown host $1"; return 1 ;;
  esac
}
sync() {
  cp -f ../LICENSE public/LICENSE.txt
  cp -f ../SECURITY.md public/SECURITY.md
  cp -f ../THIRD_PARTY_LICENSES.md public/THIRD_PARTY_LICENSES.txt
  [ -f ../paper/VinaTogether_paper.pdf ] && cp -f ../paper/VinaTogether_paper.pdf public/VinaTogether_paper.pdf
  # Clear local dev/Tailnet VITE_TURN_* overrides unless PROD_TURN=1 is explicitly set, so private .env.local credentials never leak into public bundles.
  local turn_env=(VITE_TURN_URLS= VITE_TURN_USERNAME= VITE_TURN_CREDENTIAL=)
  [ "${PROD_TURN:-0}" = "1" ] && turn_env=()
  if ! env "${turn_env[@]}" npm run build >"$LOG" 2>&1 || [ ! -s dist/index.html ]; then
    echo "$(date +%T) build FAILED, nothing synced (see $LOG)"; return
  fi
  for h in ${SYNC_HOSTS:-home nikon bwcloud}; do
    push "$h" && echo "$(date +%T) $h synced" || echo "$(date +%T) $h FAILED"
  done
}
sync
[ "${1:-}" = "--watch" ] || exit 0
# -m keeps watching during build/rsync, so saves made meanwhile trigger the next round instead of being lost
inotifywait -mqr -e close_write,create,delete,move src public wasm samples index.html vite.config.ts package.json |
while read -r _; do
  while read -r -t 2 _; do :; done  # debounce: drain the burst
  sync
done
