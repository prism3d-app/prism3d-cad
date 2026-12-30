#!/bin/sh
# Inside the pinned emsdk container. Keep the two builds serial internally.
set -eu
export SOURCE_DATE_EPOCH=0 EMCC_CORES=1 BINARYEN_CORES=1 LC_ALL=C

# Run both QR diagnostic passes synchronously, also on the native reference.
sed -i -E '
    s/^ +auto fut = std::async\(\&System::(identifyDependentParameters(Dense|Sparse)QR),this,/            \1(/
    /^ +fut\.wait\(\);/d
' upstream/src/GCS.cpp
echo 'a9a6d4104f33d3286dabbf3a47ee5487a275b8e796825f84ebe20a00608f8109  upstream/src/GCS.cpp' | sha256sum -c -

compile() {
    compiler=$1
    mkdir "$compiler"
    cd "$compiler"
    "$compiler" -std=c++17 -O1 -DNDEBUG -DEIGEN_MPL2_ONLY -DEIGEN_DONT_VECTORIZE \
        -ffp-contract=off -I../upstream/src -isystem ../eigen -isystem ../deps/usr/include \
        -c ../upstream/src/*.cpp /input/probe.cpp /input/solver.cpp
    set -- Constraints.o GCS.o Geo.o SubSystem.o qp_eq.o
    if [ "$compiler" = g++ ]; then
        g++ "$@" probe.o -o ../reference
        g++ "$@" solver.o -o ../solver
    else
        set -- "$@" /input/standalone.cpp -O1 --no-entry -sFILESYSTEM=0 \
            -sINITIAL_MEMORY=33554432 -sALLOW_MEMORY_GROWTH=0
        em++ "$@" probe.o -sEXPORTED_FUNCTIONS=_probe -o ../probe.wasm
        em++ "$@" solver.o -sEXPORTED_FUNCTIONS=_coordinates,_constraints,_tags,_solveSketch -o ../solver.wasm
    fi
}
compile g++ &
native=$!
(compile em++)
wait "$native"
sha256sum reference probe.wasm solver solver.wasm
