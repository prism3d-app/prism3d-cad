#!/bin/sh
# Cross-check the exact npm release. No npm install, postinstall or runtime download.
set -eu
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
mkdir -p target
work=$(mktemp -d "$PWD/target/occt-browser.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/features"
if [ ! -f target/planegcs/solver.wasm ]; then
    sh engines/planegcs/build.sh
fi
cp target/planegcs/solver.wasm "$work/"
node --input-type=module -e 'import { packConsumer } from "./browser/pack.mjs"; packConsumer(["occt.ts", "precision.mjs", "sketch-worker.ts"], process.argv[1])' "$work"
curl -fsSL --retry 3 --proto '=https' https://registry.npmjs.org/occt-wasm/-/occt-wasm-5.29.0.tgz \
    -o "$work/occt-wasm.tgz"
docker run --rm --init --platform linux/arm64 --network none --memory=1g --memory-swap=1g --shm-size=256m \
    --mount "type=bind,src=$PWD/node_modules,dst=/suite/node_modules,readonly" \
    --mount "type=bind,src=$PWD/engines/occt,dst=/suite/test,readonly" \
    --mount "type=bind,src=$work/occt.js,dst=/suite/occt.js,readonly" \
    --mount "type=bind,src=$work/precision.js,dst=/suite/precision.js,readonly" \
    --mount "type=bind,src=$work/sketch-worker.js,dst=/suite/sketch-worker.js,readonly" \
    --mount "type=bind,src=$work/solver.wasm,dst=/suite/solver.wasm,readonly" \
    --mount "type=bind,src=$PWD/engines/planegcs/artifacts.sha256,dst=/suite/sketch.sha256,readonly" \
    --mount "type=bind,src=$work/occt-wasm.tgz,dst=/suite/occt-wasm.tgz,readonly" \
    --mount "type=bind,src=$work/features,dst=/features" \
    -w /suite "$image" sh -ec '
        grep -E "^[0-9a-f]{64}  solver\\.wasm$" sketch.sha256 | sha256sum --strict -c -
        sed -n "1p" test/browser.sha256 > archive.sha256
        sha256sum occt-wasm.tgz | diff -u archive.sha256 -
        tar -xzf occt-wasm.tgz
        sha256sum --strict -c test/browser.sha256
        grep -Fx "OCCT commit: $(cat test/kernel.commit)" package/SOURCE.txt
        (cd test && sed -n "5p" native.sha256 | sha256sum --strict -c -)
        node test/run.mjs
        node test/adapter-run.mjs /features
        node test/occurrence-run.mjs /features
        test "$(cat /sys/fs/cgroup/memory.swap.max)" = 0
        test "$(cat /sys/fs/cgroup/memory.max)" = 1073741824
        peak=$(cat /sys/fs/cgroup/memory.peak)
        test "$peak" -gt 0 && test "$peak" -le 1073741824 || exit 1
        echo "$peak" > /features/peak
        echo "OCCT reference + adapter no-swap cgroup peak: $peak bytes"
    '
if [ "${1:-}" = --native ]; then
    sh engines/occt/native.sh "$work/features"
    node engines/occt/qualify.mjs "$work/features"
fi
