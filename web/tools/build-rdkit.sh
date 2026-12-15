#!/usr/bin/env bash
# Build minimal BSD-3-Clause RDKit ETKDGv3 + MMFF94s ring-pucker Wasm module (web/tools/build/rdkit_etkdg.{js,wasm}).
# Compiles only the 3D distance-geometry, MMFF94s/UFF force-field, ring-alignment, and SMILES/MOL parsers from
# pinned upstream rdkit/rdkit (Release_2025_09_6, commit 0ece02e9) + header-only Boost and Eigen 3.4.0.
set -euo pipefail
cd "$(dirname "$0")"
command -v emcc >/dev/null 2>&1 || source "${EMSDK:-$HOME/software/emsdk}/emsdk_env.sh" >/dev/null 2>&1

R="${RDKIT_SRC:-$([ -d vendor/rdkit ] && echo vendor/rdkit || echo /tmp/rdkit_wasm_work/rdkit)}"
E="${EIGEN_SRC:-$([ -d vendor/eigen ] && echo vendor/eigen || echo /tmp/ob_eigen_work/eigen)}"
B="${RDKIT_BUILD:-/tmp/rdkit_wasm_work/build}"
BOOST_INC_SRC="${BOOST_INCLUDE_DIR:-/usr/include/boost}"
test -d "$R/Code/GraphMol/DistGeomHelpers" || { echo "missing RDKit source at $R (run ./fetch-vendor.sh)" >&2; exit 1; }
test -d "$E/Eigen" || { echo "missing Eigen headers at $E/Eigen (run ./fetch-vendor.sh)" >&2; exit 1; }
test -d "$BOOST_INC_SRC" || { echo "missing Boost headers at $BOOST_INC_SRC" >&2; exit 1; }

# Isolated boost_inc prevents host /usr/include/math.h from shadowing Emscripten's sysroot headers.
BINC="$B/boost_inc"
mkdir -p "$BINC/lib/cmake/Boost-1.88.0" "$B"
ln -sfn "$BOOST_INC_SRC" "$BINC/boost"
if [ ! -f "$B/Code/GraphMol/DistGeomHelpers/libRDKitDistGeomHelpers_static.a" ]; then
  cat > "$BINC/lib/cmake/Boost-1.88.0/BoostConfig.cmake" <<CMAKE
set(Boost_FOUND TRUE)
set(Boost_VERSION "1.88.0")
set(Boost_INCLUDE_DIRS "$BINC")
if(NOT TARGET Boost::headers)
  add_library(Boost::headers INTERFACE IMPORTED)
  set_target_properties(Boost::headers PROPERTIES INTERFACE_INCLUDE_DIRECTORIES "$BINC")
endif()
if(NOT TARGET Boost::boost)
  add_library(Boost::boost INTERFACE IMPORTED)
  set_target_properties(Boost::boost PROPERTIES INTERFACE_INCLUDE_DIRECTORIES "$BINC")
endif()
CMAKE
  cat > "$BINC/lib/cmake/Boost-1.88.0/BoostConfigVersion.cmake" <<'CMAKE'
set(PACKAGE_VERSION "1.88.0")
set(PACKAGE_VERSION_COMPATIBLE TRUE)
set(PACKAGE_VERSION_EXACT FALSE)
CMAKE
  (cd "$B" && emcmake cmake "$R" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=BOTH \
    -DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=BOTH \
    -DRDK_BUILD_PYTHON_WRAPPERS=OFF -DRDK_BUILD_CPP_TESTS=OFF -DRDK_BUILD_INCHI_SUPPORT=OFF \
    -DRDK_BUILD_FREETYPE_SUPPORT=OFF -DRDK_BUILD_CAIRO_SUPPORT=OFF -DRDK_BUILD_COORDGEN_SUPPORT=OFF \
    -DRDK_BUILD_MAEPARSER_SUPPORT=OFF -DRDK_BUILD_SLN_SUPPORT=OFF -DRDK_BUILD_CHEMDRAW_SUPPORT=OFF \
    -DRDK_BUILD_DESCRIPTORS3D=OFF -DRDK_BUILD_XYZ2MOL_SUPPORT=OFF -DRDK_BUILD_MINIMAL_LIB=OFF \
    -DRDK_BUILD_CFFI_LIB=OFF -DRDK_BUILD_SWIG_WRAPPERS=OFF -DRDK_BUILD_PGSQL=OFF \
    -DRDK_USE_BOOST_SERIALIZATION=OFF -DRDK_USE_BOOST_IOSTREAMS=OFF -DRDK_USE_BOOST_REGEX=OFF \
    -DRDK_USE_BOOST_STACKTRACE=OFF -DRDK_OPTIMIZE_POPCNT=OFF -DRDK_BUILD_THREADSAFE_SSS=OFF \
    -DRDK_TEST_MULTITHREADED=OFF -DRDK_INSTALL_INTREE=OFF -DRDK_INSTALL_STATIC_LIBS=ON \
    -DRDK_INSTALL_DLLS_MSVC=OFF -DRDK_BUILD_URF_LIBS=OFF \
    -DBoost_DIR="$BINC/lib/cmake/Boost-1.88.0" \
    -DEIGEN3_INCLUDE_DIR="$E" \
    -DCMAKE_CXX_FLAGS="-O3 -DNDEBUG -fwasm-exceptions" \
    -DCMAKE_C_FLAGS="-O3 -DNDEBUG -fwasm-exceptions" >/dev/null
  make -j"$(nproc)" DistGeomHelpers_static ForceFieldHelpers_static MolAlign_static Depictor_static SmilesParse_static)
fi

mkdir -p build
em++ -O3 -DNDEBUG -std=c++20 -fwasm-exceptions \
  -I"$R/Code" -I"$B/Code" -I"$BINC" -I"$E" \
  src/rdkit_etkdg.cpp \
  "$R/Code/GraphMol/FileParsers/MolFileWriter.cpp" \
  "$R/Code/GraphMol/FileParsers/MolFileStereochem.cpp" \
  "$R/Code/GraphMol/FileParsers/MolSGroupWriting.cpp" \
  "$B/Code/GraphMol/DistGeomHelpers/libRDKitDistGeomHelpers_static.a" \
  "$B/Code/GraphMol/ForceFieldHelpers/libRDKitForceFieldHelpers_static.a" \
  "$B/Code/GraphMol/MolAlign/libRDKitMolAlign_static.a" \
  "$B/Code/GraphMol/MolTransforms/libRDKitMolTransforms_static.a" \
  "$B/Code/GraphMol/Depictor/libRDKitDepictor_static.a" \
  "$B/Code/DistGeom/libRDKitDistGeometry_static.a" \
  "$B/Code/ForceField/libRDKitForceField_static.a" \
  "$B/Code/Numerics/Alignment/libRDKitAlignment_static.a" \
  "$B/Code/Numerics/EigenSolvers/libRDKitEigenSolvers_static.a" \
  "$B/Code/Numerics/Optimizer/libRDKitOptimizer_static.a" \
  "$B/Code/GraphMol/Substruct/libRDKitSubstructMatch_static.a" \
  "$B/Code/GraphMol/SmilesParse/libRDKitSmilesParse_static.a" \
  "$B/Code/GraphMol/GenericGroups/libRDKitGenericGroups_static.a" \
  "$B/Code/GraphMol/libRDKitGraphMol_static.a" \
  "$B/Code/Geometry/libRDKitRDGeometryLib_static.a" \
  "$B/Code/DataStructs/libRDKitDataStructs_static.a" \
  "$B/Code/RDGeneral/libRDKitRDGeneral_static.a" \
  "$B/External/RingFamilies/libRDKitRingDecomposerLib_static.a" \
  -sDYNAMIC_EXECUTION=0 \
  -sEXPORTED_FUNCTIONS='["_rdkit_embed_puckers","_free"]' \
  -sEXPORTED_RUNTIME_METHODS='["UTF8ToString","stringToNewUTF8"]' \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createRdkitEtkdg -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=1GB -sSTACK_SIZE=4194304 -sSTACK_OVERFLOW_CHECK=1 \
  -o build/rdkit_etkdg.js

ls -lh build/rdkit_etkdg.*
