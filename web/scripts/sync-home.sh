#!/usr/bin/env bash
# Live sync to home: on every saved change, rebuild and mirror project + dist to home:~/webdock.
# home serves ~/webdock/dist (serve_isolated.py on :8097) publicly via Tailscale Funnel at https://home.tail4100c4.ts.net/
# A failed build skips the copy, so the public site keeps the last good build.
set -uo pipefail
cd "$(dirname "$0")/.."
sync() {
  if npm run build >/tmp/sync-home-build.log 2>&1; then
    rsync -az --delete --exclude node_modules --exclude .git --exclude tools/vendor \
      --exclude serve_isolated.py --exclude serve.log ./ home:webdock/ \
      && echo "$(date +%T) synced" || echo "$(date +%T) rsync FAILED"
  else
    echo "$(date +%T) build FAILED, not synced (see /tmp/sync-home-build.log)"
  fi
}
sync
[ "${1:-}" = "--watch" ] || exit 0
while inotifywait -qq -r -e close_write,create,delete,move \
  src public wasm samples index.html vite.config.ts package.json 2>/dev/null; do
  sleep 2  # debounce bursts of saves
  sync
done
