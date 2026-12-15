#!/usr/bin/env bash
# Build Open Babel (openbabel/openbabel, GPL-2.0) CLI to a Wasm module: SMILES/SDF/MOL2/PDB in, -p <pH> and --gen3d ops,
# MDL mol out. Only the sources those formats/ops need are compiled (same source set as the static CMake build,
# minus every other format, descriptors, fingerprints, charge models). Upstream data files are embedded at BABEL_DATADIR.
# A 4 MB stack replaces the 64 KB default: gen3d's ring-fragment search overflows it (wasm "null function" trap).
set -euo pipefail
cd "$(dirname "$0")"
command -v emcc >/dev/null 2>&1 || source "${EMSDK:-$HOME/software/emsdk}/emsdk_env.sh" >/dev/null 2>&1
R="${OBABEL_SRC:-$([ -d vendor/openbabel ] && echo vendor/openbabel || echo openbabel)}"
E="${EIGEN_SRC:-$([ -d vendor/eigen ] && echo vendor/eigen || echo eigen)}"
test -d "$E/Eigen" || { echo "missing Eigen headers at $E/Eigen (run ./fetch-vendor.sh)" >&2; exit 1; }
B=build/obabel-obj
rm -rf $B && mkdir -p $B build

# babelconfig.h comes from upstream's cmake template (configure only; we compile the source list ourselves).
cfg=$(mktemp -d)
emcmake cmake -S $R -B $cfg -DBUILD_SHARED=OFF -DENABLE_TESTS=OFF -DRUN_SWIG=OFF -DWITH_INCHI=OFF -DWITH_JSON=OFF \
  -DWITH_MAEPARSER=OFF -DWITH_COORDGEN=OFF -DENABLE_OPENMP=OFF -DPTHREAD_LIBRARY= -DEIGEN3_INCLUDE_DIR="$E" >/dev/null
# babelconfig.h carries the sysroot install path; the data files are embedded under /babel instead
sed -i 's|^#define BABEL_DATADIR .*|#define BABEL_DATADIR "/babel"|' $cfg/include/openbabel/babelconfig.h
INC="-I$cfg/include -I$R/include -I$R/src -I$R/data -I$E"
DATA="atomtyp.txt rigid-fragments-index.txt rigid-fragments.txt ring-fragments.txt bondtyp.txt types.txt resdata.txt torlib.txt mmff94.ff UFF.prm $(cd $R/data && ls mmff*.par | tr '\n' ' ')"
EMBED=" --embed-file dict/phmodel.txt@/babel/3.1.0/phmodel.txt"
for f in $DATA; do test -f $R/data/$f || { echo "missing data file $f"; exit 1; }; EMBED+=" --embed-file $R/data/$f@/babel/3.1.0/$f"; done

CORE="src/*.cpp src/math/spacegroup.cpp src/math/transform3d.cpp src/math/vector3.cpp src/math/matrix3x3.cpp src/stereo/*.cpp \
  src/ops/*.cpp src/forcefields/forcefieldmmff94.cpp src/forcefields/forcefielduff.cpp \
  src/formats/smilesformat.cpp src/formats/mdlformat.cpp src/formats/mol2format.cpp src/formats/pdbformat.cpp tools/obabel.cpp"
# excluded: conformersearch/align/confab, RDKitConv, spectrophore, dlhandler_win32,
# forcefieldmm2 (std::bond clash), other formats, descriptors, fingerprints, charge models;
# distgeom.cpp is included with header-only Eigen 3.4.0 (MPL-2.0) so --gen3d falls back to distance geometry on complex chiral rings.
SRC=$(cd $R && ls $CORE | grep -v 'conformer\|confsearch\|confab\|opalign\|RDKitConv\|spectrophore\|dlhandler_win32\|op2d\|unique.cpp')
FLAGS="-O3 -DNDEBUG -w -std=c++11 -fexceptions -DHAVE_EIGEN -DHAVE_EIGEN3 -D'dbinary_function(a,b,c)='"
# shellcheck disable=SC2086
echo "$SRC" | xargs -P "$(nproc)" -I{} sh -c "emcc $FLAGS $INC -c $R/{} -o $B/\$(echo {} | md5sum | cut -c1-12).o || exit 255"
# shellcheck disable=SC2086
emcc $B/*.o $FLAGS $EMBED \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createObabel -sENVIRONMENT=web,worker,node \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=1GB -sSTACK_SIZE=4194304 -sSTACK_OVERFLOW_CHECK=1 -sEXPORTED_RUNTIME_METHODS=callMain,FS \
  -o build/obabel.js
ls -l build/obabel.*
