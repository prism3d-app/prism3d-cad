#!/bin/sh
# From the unpacked upstream root. Reuse the upstream lock without editing it.
set -eu
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_PANIC=abort
export CARGO_BUILD_JOBS=3

build() {
    target=$1
    shift
    cargo build --frozen -p solidcore-kernel --target "$target"
    # Cargo 1.100 separates each crate's output, including host proc macros.
    lib=$CARGO_TARGET_DIR/$target/debug
    for dep in "$lib"/build/*/*/out "$CARGO_TARGET_DIR"/debug/build/*/*/out; do
        set -- "$@" -L "dependency=$dep"
    done
    for name in probe bridge; do
        file=$name
        if [ "$target" = wasm32-unknown-unknown ]; then
            file=$name.wasm
        elif [ "$name" = probe ]; then
            file=native
        fi
        rustc --edition=2021 --target "$target" -Cpanic=abort -Cstrip=symbols \
            --extern solidcore_kernel="$lib/libsolidcore_kernel.rlib" "$@" "$input/$name.rs" -o "$out/$file"
    done
}

input=${1%/}
out=$2
build "$(rustc --print host-tuple)"
# Split the large kernel into smaller sequential LLVM jobs on WASM.
export CARGO_BUILD_JOBS=1 CARGO_PROFILE_DEV_CODEGEN_UNITS=512
build wasm32-unknown-unknown --crate-type cdylib \
    -Clink-arg=-zstack-size=8388608 -Clink-arg=--max-memory=67108864 -Clink-arg=--threads=3
