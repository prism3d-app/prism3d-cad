#!/bin/sh
set -eu
cad=$1
mode=$2
work=$PWD
mkdir -p node_modules/@prism3d/cad
(cd "$cad" && bun pm pack --ignore-scripts --filename "$work/sdk.tgz" --quiet)
tar -xzf sdk.tgz --strip-components=1 -C node_modules/@prism3d/cad
node_modules/.bin/tsc --noEmit -p tools/solidcore
bun build tools/solidcore/caller.ts tools/solidcore/worker.ts --target=browser --outdir=dist
(cd dist && sha256sum caller.js worker.js | diff -u ../tools/solidcore/bundles.sha256 -)
if [ "$mode" = --solidcore-bundles ]; then
    exit
fi

build=${3:?expected the Solidcore build directory}
mkdir material out
cp "$cad/engines/solidcore/"*.sha256 ./
cp "$build/build.info" ./
for name in bridge.wasm stock.bin ambiguous.bin bracket-40-4.bin bracket-48-2.bin hole.bin edited.bin \
    bracket-40-4.json bracket-48-2.json hole.json edited.json; do
    cp "$build/out/$name" "out/$name"
done
sha256sum "$build/out/bridge" > reader.sha256
cp "$build/compile.sh" "$build/probe.rs" "$build/bridge.rs" material/
(
    cd "$build"
    sha256sum --strict -c "$work/inputs.sha256"
    sha256sum --strict -c "$work/notices.sha256"
    awk '{print $2}' "$work/notices.sha256" | xargs cp --parents -t "$work/material"
)
(
    cd material
    set -- compile.sh probe.rs bridge.rs src/Cargo.lock
    chmod 644 "$@"
    TZ=UTC touch -t 198001010000 "$@"
    TZ=UTC zip -q -X -0 ../inputs.zip "$@"
)
if [ "$mode" = --solidcore-local ]; then
    node tools/solidcore/run.mjs
    exit
fi

image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
docker run --rm --init --platform linux/arm64 --network none --cpus 2 --memory=2g --memory-swap=2g --shm-size=256m \
    --mount "type=bind,src=$PWD,dst=/suite,readonly" -w /suite \
    "$image" node tools/solidcore/run.mjs --isolated
