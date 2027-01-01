#!/bin/sh
# Reuse the Manifold build staged by test:manifold. The runner verifies
# its locked digest before serving either engine to offline Chromium.
set -eu
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
test -f target/manifold/boolean.wasm || { echo "Run bun run test:manifold first" >&2; exit 1; }
work=$(mktemp -d "$PWD/target/hybrid.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cp target/manifold/boolean.wasm "$work/"
node --input-type=module -e 'import { packConsumer } from "./browser/pack.mjs";
    packConsumer(["hybrid.ts", "hybrid-fixture.ts", "boolean-worker.ts", "hybrid-dense.ts", "hybrid-dense-worker.ts",
      "hybrid-join.ts", "hybrid-join-worker.ts", "hybrid-reuse.ts"],
        process.argv[1], ["hybrid-rotated-fit.ts"])' "$work"
curl -fsSL --retry 3 --proto '=https' https://registry.npmjs.org/occt-wasm/-/occt-wasm-5.29.0.tgz \
    -o "$work/occt-wasm.tgz"
docker run --rm --init --platform linux/arm64 --network none --memory=1g --memory-swap=1g --shm-size=256m \
    --mount "type=bind,src=$PWD/node_modules,dst=/suite/node_modules,readonly" \
    --mount "type=bind,src=$PWD/package.json,dst=/suite/package.json,readonly" \
    --mount "type=bind,src=$PWD/packages,dst=/suite/packages,readonly" \
    --mount "type=bind,src=$PWD/engines,dst=/suite/engines,readonly" \
    --mount "type=bind,src=$work,dst=/suite/target/hybrid,readonly" \
    -w /suite "$image" sh -ec '
        mkdir target/occt-package
        cd target/occt-package
        ln -s ../hybrid/occt-wasm.tgz .
        sed -n "1p" ../../engines/occt/browser.sha256 > archive.sha256
        sha256sum --strict -c archive.sha256
        tar -xzf occt-wasm.tgz
        sha256sum --strict -c ../../engines/occt/browser.sha256
        grep -Fx "OCCT commit: $(cat ../../engines/occt/kernel.commit)" package/SOURCE.txt
        cd ../..
        node engines/hybrid/run.mjs --isolated "$@"
    ' sh "$@"
