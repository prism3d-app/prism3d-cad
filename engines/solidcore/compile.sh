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
    rustc --edition=2021 --target "$target" -Cpanic=abort -Cstrip=symbols \
        --extern solidcore_kernel="$lib/libsolidcore_kernel.rlib" "$@" "$probe"
}

probe=$1
out=$2
build "$(rustc --print host-tuple)" -o "$out/native"
# Split the large kernel into smaller sequential LLVM jobs on WASM.
export CARGO_BUILD_JOBS=1 CARGO_PROFILE_DEV_CODEGEN_UNITS=512
build wasm32-unknown-unknown --crate-type cdylib -o "$out/probe.wasm" \
    -Clink-arg=-zstack-size=8388608 -Clink-arg=--max-memory=67108864 -Clink-arg=--threads=3
