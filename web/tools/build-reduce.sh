#!/usr/bin/env bash
# Build reduce (rlabduke/reduce, Apache-2.0) to Wasm CLI module; trimmed het dict embedded at /reduce_wwPDB_het_dict.txt.
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v emcc >/dev/null 2>&1; then
  source "${EMSDK:-$HOME/software/emsdk}/emsdk_env.sh" >/dev/null 2>&1
fi
R=vendor/reduce
mkdir -p build
SRC="$(ls $R/reduce_src/*.cpp | grep -v "reduce_bpl\|neighbors") $R/reduce_src/hybrid_36_c.c $R/libpdb/*.cpp $R/toolclasses/*.cpp"
emcc -O2 -w \
  -DAROMATICS_ACCEPT_HBONDS -DCHARFUNCMACROS -DBOOLPREDEFINED -DBRACKETOPERPARMS -DLEFT_JUSTIFY_NUC_RES_OK -DLISTFRIENDFIX -DINCTEMPLATEDEFNS \
  -I$R/reduce_src -I$R/toolclasses -I$R/libpdb $SRC \
  --embed-file dict/reduce_het_min.txt@/reduce_wwPDB_het_dict.txt \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createReduce -sENVIRONMENT=web,worker,node \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 -sSTACK_SIZE=2097152 -sSTACK_OVERFLOW_CHECK=1 -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=1GB -sEXPORTED_RUNTIME_METHODS=callMain,FS \
  -o build/reduce.js
ls -l build/reduce.*
