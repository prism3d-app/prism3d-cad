#!/bin/sh
set -eu
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
for op in union difference intersection; do
    docker run --rm --init --platform linux/arm64 --network none \
        --memory=1g --memory-swap=1g --shm-size=256m \
        --mount "type=bind,src=$PWD/node_modules,dst=/suite/node_modules,readonly" \
        --mount "type=bind,src=$PWD/package.json,dst=/suite/package.json,readonly" \
        --mount "type=bind,src=$PWD/packages,dst=/suite/packages,readonly" \
        --mount "type=bind,src=$PWD/engines/manifold,dst=/suite/engines/manifold,readonly" \
        --mount "type=bind,src=$PWD/engines/clipper2,dst=/suite/engines/clipper2,readonly" \
        --mount "type=bind,src=$PWD/target/manifold/boolean.wasm,dst=/suite/target/manifold/boolean.wasm,readonly" \
        --mount "type=bind,src=$PWD/target/clipper2,dst=/suite/target/clipper2,readonly" \
        -w /suite "$image" node engines/clipper2/run.mjs "$op"
done
