#!/usr/bin/env bash
# Build fpocket (Discngine/fpocket, MIT; bundles Qhull) to a Wasm CLI module. Qhull runs in-process (run_qvoronoi), MEMFS only.
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v emcc >/dev/null 2>&1; then
  source "${EMSDK:-$HOME/software/emsdk}/emsdk_env.sh" >/dev/null 2>&1
fi
F=vendor/fpocket; Q=$F/src/qhull/src
SRC=""
for f in fpmain psorting pscoring utils pertable memhandler voronoi sort calc writepdb rpdb tparams fparams pocket refine descriptors aa fpocket write_visu fpout atom writepocket voronoi_lst asa clusterlib energy topology read_mmcif; do SRC="$SRC $F/src/$f.c"; done
for f in geom2 geom global io libqhull mem merge poly2 poly qset random rboxlib stat user usermem userprintf userprintf_rbox; do SRC="$SRC $Q/libqhull/$f.c"; done
SRC="$SRC $Q/qvoronoi/qvoronoi.c $Q/qconvex/qconvex.c src/molfile_stub.c"
mkdir -p build
# system() is stubbed: in node, Emscripten would otherwise run it on the real shell (fpocket only uses it for mkdir/chmod of output dirs).
emcc -O2 -w -std=gnu99 -DM_OS_LINUX -Dsystem=wd_system -I$F/headers -I$F/plugins/include -I$F/plugins/LINUXAMD64/molfile -I$Q -I$Q/libqhull -I$Q/qvoronoi -I$Q/qconvex $SRC \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createFpocket -sENVIRONMENT=web,worker,node \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 -sSTACK_SIZE=2097152 -sSTACK_OVERFLOW_CHECK=1 -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=1GB -sEXPORTED_FUNCTIONS=_main,_fflush -sEXPORTED_RUNTIME_METHODS=callMain,FS -lm \
  -o build/fpocket.js
ls -l build/fpocket.*
