#!/bin/sh
set -eu
export SOURCE_DATE_EPOCH=0 EMCC_CORES=1 BINARYEN_CORES=1 LC_ALL=C
lib=upstream/CPP/Clipper2Lib
set -- -std=c++17 -O2 -DNDEBUG -ffp-contract=off -I"$lib/include" \
    /input/prisms.cpp "$lib/src/clipper.engine.cpp" "$lib/src/clipper.triangulation.cpp"
g++ "$@" -o prisms
em++ "$@" --no-entry -sEXPORTED_FUNCTIONS=_operandA,_operandB,_resultMesh,_combine \
    -sFILESYSTEM=0 -sINITIAL_MEMORY=33554432 -sALLOW_MEMORY_GROWTH=0 -o prisms.wasm
sha256sum prisms prisms.wasm
