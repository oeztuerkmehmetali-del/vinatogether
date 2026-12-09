#!/usr/bin/env bash
# Usage: wasm/build.sh native|st|mt   (outputs wasm/build/<target>/)
# Emscripten is pinned to 3.1.74 in ~/software/emsdk (./emsdk install 3.1.74 && ./emsdk activate 3.1.74).
# Boost: header-only parts only (array, optional, lexical_cast, random, ptr_container, serialization headers),
# taken from the system /usr/include/boost via a private include dir so emcc never sees host libc headers.
set -euo pipefail
cd "$(dirname "$0")"
T=${1:?native|st|mt}
SRC=$(ls vendor/lib/*.cpp) ; SRC="$SRC src/webdock_api.cpp"
mkdir -p build/$T build/boost-inc; [ -e build/boost-inc/boost ] || ln -s /usr/include/boost build/boost-inc/boost
COMMON="-std=c++17 -O3 -DNDEBUG -ffp-contract=off -Ivendor/lib -isystem build/boost-inc"
if [ "$T" = native ]; then
  g++ $COMMON -pthread -o build/native/wdtest test/native_main.cpp $SRC
  exit
fi
if ! command -v em++ >/dev/null 2>&1; then
  source "${EMSDK:-$HOME/software/emsdk}/emsdk_env.sh" >/dev/null
fi
EXPORTS='_wd_error,_wd_set_grids,_wd_done_ptr,_wd_begin,_wd_score_pose,_wd_set_receptor,_wd_intra,_wd_start,_wd_pump,_wd_progress,_wd_finish,_wd_end,_malloc,_free'
FLAGS="$COMMON -fwasm-exceptions -msimd128 -flto"
LINK="-sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createWdModule -sENVIRONMENT=web,worker,node -sSTACK_SIZE=1048576 -sSTACK_OVERFLOW_CHECK=1 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sMAXIMUM_MEMORY=4GB -sEXPORTED_FUNCTIONS=$EXPORTS -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,HEAPF64,HEAP32,UTF8ToString -sFILESYSTEM=0 -sASSERTIONS=0"
if [ "$T" = mt ]; then
  FLAGS="$FLAGS -pthread"
  LINK="$LINK -pthread -sPTHREAD_POOL_SIZE=Module.poolSize -sMAXIMUM_MEMORY=4GB"
  # shared memory requires a fixed maximum; growth is allowed with -pthread
fi
em++ $FLAGS $SRC $LINK -o build/$T/wd-$T.js
mkdir -p dist && cp build/$T/wd-$T.js build/$T/wd-$T.wasm dist/
sed -i "s/new Worker(new URL(\"wd-mt.js\",import.meta.url),workerOptions)/new Worker(new URL(\"wd-mt.js\",import.meta.url),{type:\"module\",name:\"em-pthread\"})/" dist/wd-mt.js 2>/dev/null || true  # Vite needs static worker options
