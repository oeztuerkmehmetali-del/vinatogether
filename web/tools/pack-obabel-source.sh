#!/usr/bin/env bash
# Reproducible GPL-2.0 Section 3(a) complete corresponding source archive packer for obabel.wasm.
# Preserves exact relative directory hierarchy so every TypeScript import (../core/types, ./types,
# ../../tools/dict/phmodel.txt?raw, ../../tools/build/obabel.js) and ./tools/build-obabel.sh resolve intact.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OB_SRC="${1:-${OBABEL_SRC:-$ROOT/tools/vendor/openbabel}}"
EIGEN_DIR="${2:-${EIGEN_SRC:-$ROOT/tools/vendor/eigen}}"
OUT="${3:-$ROOT/obabel-3.1.1-vinatogether-src.tar.gz}"

if [ ! -d "$OB_SRC/src" ] || [ ! -d "$EIGEN_DIR/Eigen" ]; then
  echo "Usage: $0 </path/to/openbabel-3.1.1-cbd4db43> </path/to/eigen-3.4.0> [output.tar.gz]" >&2
  exit 1
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
PKG="$STAGE/openbabel-3.1.1-vinatogether"
mkdir -p "$PKG/src/core" "$PKG/src/tools" "$PKG/src/workers" "$PKG/tools/dict"

cp "$ROOT/src/core/types.ts" "$PKG/src/core/types.ts"
cp "$ROOT/src/tools/obabel.ts" "$ROOT/src/tools/types.ts" "$ROOT/src/tools/wasm.d.ts" "$PKG/src/tools/"
cp "$ROOT/src/workers/obabel.worker.ts" "$PKG/src/workers/obabel.worker.ts"
cp "$ROOT/tools/build-obabel.sh" "$PKG/tools/build-obabel.sh"
chmod +x "$PKG/tools/build-obabel.sh"
cp "$ROOT/tools/dict/phmodel.txt" "$PKG/tools/dict/phmodel.txt"
cp "$ROOT/../THIRD_PARTY_LICENSES.md" "$PKG/THIRD_PARTY_LICENSES.md"
cp -a "$OB_SRC" "$PKG/tools/openbabel"
rm -rf "$PKG/tools/openbabel/.git"
mkdir -p "$PKG/tools/eigen"
cp -a "$EIGEN_DIR/Eigen" "$PKG/tools/eigen/Eigen"
cp "$EIGEN_DIR/COPYING.MPL2" "$EIGEN_DIR/COPYING.README" "$PKG/tools/eigen/"

cat > "$PKG/README-GPL-SOURCE.txt" <<'EOF'
VinaTogether — Complete Corresponding Source for obabel.wasm (GPL-2.0-only)
===========================================================================

Contents (preserving exact repository relative paths):
  tools/openbabel/             Open Babel 3.1.1 upstream source (commit cbd4db43)
  tools/eigen/                 Eigen 3.4.0 header-only library (commit 3147391d, MPL-2.0, GPL-2.0-compatible)
  tools/dict/phmodel.txt       Modified pH model rules (with GPL-2.0 Section 2(a) change notice)
  tools/build-obabel.sh        Emscripten compilation script producing tools/build/obabel.{js,wasm}
  src/workers/obabel.worker.ts Isolated OS-thread Web Worker entry point (MIT, GPL-2.0-compatible)
  src/tools/obabel.ts          CLI Wasm wrapper & V2000 valence verifier (MIT, GPL-2.0-compatible)
  src/tools/types.ts           Worker IPC interface definitions (MIT, GPL-2.0-compatible)
  src/tools/wasm.d.ts          Emscripten & raw text module type declarations (MIT, GPL-2.0-compatible)
  src/core/types.ts            Shared plain-data types (MIT, GPL-2.0-compatible)
  THIRD_PARTY_LICENSES.md      Full GPL-2.0 license text & third-party notices

Rebuilding obabel.js and obabel.wasm with Emscripten SDK:
  ./tools/build-obabel.sh
EOF

tar -C "$STAGE" -czf "$OUT" openbabel-3.1.1-vinatogether
ls -lh "$OUT"
