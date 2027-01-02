#!/bin/sh
set -eu
destination=${1:?expected an output directory}
base=$PWD/engines/occt
wrapper=e9c09ce14549a6c323b8c94c91fa021b111fc578
kernel=$(cat "$base/kernel.commit")
image=ghcr.io/andymai/occt-wasm-builder@sha256:d202d29a06e786c502afb18ebd89e849d0ea848d31c1925c7e24ab06e8bf620a
mkdir -p target "$destination"
work=$(mktemp -d "$PWD/target/occt-bounded.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/occt" "$work/wrapper" "$work/out"
cp "$base/bounded/compile.sh" "$work/"
fetch() {
    curl -fsSL --proto '=https' --retry 3 --max-filesize "$1" "$2" -o "$3"
}
(
    cd "$work"
    fetch 55000000 "https://codeload.github.com/andymai/OCCT/tar.gz/$kernel" occt.tar.gz
    fetch 6500000 "https://codeload.github.com/andymai/occt-wasm/tar.gz/$wrapper" wrapper.tar.gz
    grep -E '  occt\.tar\.gz$' "$base/native.sha256" | sha256sum --strict -c -
    echo 'e6ab207b0400489c80fe37fdb62a517d3f6635d9ff50420685d3eba949aa3190  wrapper.tar.gz' | sha256sum --strict -c -
    tar -xzf occt.tar.gz -C occt --strip-components=1
    tar -xzf wrapper.tar.gz -C wrapper --strip-components=1
    (cd occt && sha256sum --strict -c "$base/notices.sha256")
)

docker run --rm --init --platform linux/amd64 --network none --cpus 4 --memory=8g --memory-swap=8g \
    --mount "type=bind,src=$work,dst=/input,readonly" \
    --mount "type=bind,src=$work/out,dst=/out" \
    "$image" sh /input/compile.sh
cp "$work/out/occt-wasm.js" "$work/out/occt-wasm.wasm" "$destination/"
