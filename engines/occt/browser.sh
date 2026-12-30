#!/bin/sh
# Cross-check the exact npm release. No npm install, postinstall or runtime download.
set -eu
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
mkdir -p target
work=$(mktemp -d "$PWD/target/occt-browser.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 3 --proto '=https' https://registry.npmjs.org/occt-wasm/-/occt-wasm-5.29.0.tgz \
    -o "$work/occt-wasm.tgz"
docker run --rm --init --platform linux/arm64 --network none --memory=1g --memory-swap=1g --shm-size=256m \
    --mount "type=bind,src=$PWD/node_modules,dst=/suite/node_modules,readonly" \
    --mount "type=bind,src=$PWD/engines/occt,dst=/suite/test,readonly" \
    --mount "type=bind,src=$work/occt-wasm.tgz,dst=/suite/occt-wasm.tgz,readonly" \
    -w /suite "$image" sh -ec '
        sed -n "1p" test/browser.sha256 > archive.sha256
        sha256sum occt-wasm.tgz | diff -u archive.sha256 -
        tar -xzf occt-wasm.tgz
        sha256sum --strict -c test/browser.sha256
        grep -Fx "OCCT commit: $(cat test/kernel.commit)" package/SOURCE.txt
        (cd test && sed -n "5p" native.sha256 | sha256sum --strict -c -)
        node test/run.mjs
    '
