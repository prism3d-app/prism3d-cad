#!/bin/sh
# Inside the pinned ARM64 image, with no network or shared build cache.
set -eu
export SOURCE_DATE_EPOCH=0 EMCC_CORES=1 BINARYEN_CORES=1 LC_ALL=C

build() {
    dir=$1
    shift
    "$@" cmake -S upstream -B "$dir" -DCMAKE_BUILD_TYPE=Release \
        -DBUILD_SHARED_LIBS=OFF -DMANIFOLD_PAR=OFF -DMANIFOLD_TEST=OFF \
        -DMANIFOLD_DOWNLOADS=OFF -DMANIFOLD_CBIND=OFF -DMANIFOLD_JSBIND=OFF \
        -DMANIFOLD_NO_IOSTREAM=ON
    cmake --build "$dir" --target manifold --parallel 4 > "$dir/build.log" || {
        cat "$dir/build.log" >&2
        exit 1
    }
}

build native
build wasm emcmake
set -- -std=c++17 -O2 -DNDEBUG -ffp-contract=off -DMANIFOLD_PAR=-1 \
    -DMANIFOLD_NO_IOSTREAM -DMANIFOLD_NO_FILESYSTEM -Iupstream/include
g++ "$@" /input/probe.cpp -Inative/include native/src/libmanifold.a -o reference
em++ "$@" /input/probe.cpp -Iwasm/include wasm/src/libmanifold.a --no-entry -sEXPORTED_FUNCTIONS=_probe \
    -sFILESYSTEM=0 -sINITIAL_MEMORY=33554432 -sALLOW_MEMORY_GROWTH=0 -o probe.wasm
g++ "$@" /input/boolean.cpp -Inative/include native/src/libmanifold.a -o boolean
em++ "$@" /input/boolean.cpp -Iwasm/include wasm/src/libmanifold.a --no-entry \
    -sEXPORTED_FUNCTIONS=_operandA,_operandB,_resultMesh,_combine \
    -sFILESYSTEM=0 -sINITIAL_MEMORY=33554432 -sALLOW_MEMORY_GROWTH=0 -o boolean.wasm
sha256sum reference probe.wasm boolean boolean.wasm
