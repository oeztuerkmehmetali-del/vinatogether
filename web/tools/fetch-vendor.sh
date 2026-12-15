#!/usr/bin/env bash
# Fetch the exact pinned upstream C/C++ sources into web/tools/vendor/ to rebuild fpocket.wasm, reduce.wasm, and obabel.wasm.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p vendor

clone_at() {
  local dir="vendor/$1" url="$2" commit="$3"
  if [ ! -d "$dir/.git" ]; then
    git clone "$url" "$dir"
  fi
  git -C "$dir" fetch --depth 1 origin "$commit" 2>/dev/null || git -C "$dir" fetch origin
  git -C "$dir" checkout -q "$commit"
  echo "Ready: $dir @ $(git -C "$dir" rev-parse --short HEAD)"
}

clone_at fpocket   https://github.com/Discngine/fpocket.git   4bb0d844
clone_at reduce    https://github.com/rlabduke/reduce.git     6749e64d
clone_at openbabel https://github.com/openbabel/openbabel.git cbd4db43
clone_at eigen     https://gitlab.com/libeigen/eigen.git      3147391d
clone_at rdkit     https://github.com/rdkit/rdkit.git         0ece02e9
