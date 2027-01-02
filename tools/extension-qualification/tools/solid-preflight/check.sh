#!/bin/sh
set -eu
cad=$1
mode=$2
work=$PWD
mkdir -p node_modules/@prism3d/cad
(cd "$cad" && bun pm pack --ignore-scripts --filename "$work/sdk.tgz" --quiet)
tar -xzf sdk.tgz --strip-components=1 -C node_modules/@prism3d/cad
node_modules/.bin/tsc --noEmit -p tools/solid-preflight
bun build tools/solid-preflight/caller.ts --target=browser --outfile=caller.js

cp "$cad/engines/occt/browser.sha256" "$cad/engines/solidcore/artifacts.sha256" .
curl -fsSL --retry 3 --proto '=https' --max-filesize 7086809 \
    https://registry.npmjs.org/occt-wasm/-/occt-wasm-5.29.0.tgz -o occt-wasm.tgz
sed -n '1p' browser.sha256 | sha256sum --strict -c -
tar -xzf occt-wasm.tgz
sha256sum --strict -c browser.sha256
if [ "$mode" = --solid-preflight-local ]; then
    node tools/solid-preflight/run.mjs
    exit
fi
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
docker run --rm --init --platform linux/arm64 --network none --memory=1g --memory-swap=1g --shm-size=256m \
    --mount "type=bind,src=$PWD,dst=/suite,readonly" -w /suite \
    "$image" node tools/solid-preflight/run.mjs --isolated
