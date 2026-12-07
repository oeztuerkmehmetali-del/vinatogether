#!/usr/bin/env bash
# Edit locally, run on nikon: build here (nikon has no node/emcc), mirror project + dist to nikon:/srv/webdock.
# Caddy on nikon serves /srv/webdock/dist on 127.0.0.1:8097.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
rsync -az --delete --exclude node_modules --exclude .git ./ nikon:/srv/webdock/
echo "synced -> nikon:/srv/webdock/"
