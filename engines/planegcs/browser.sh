#!/bin/sh
set -eu
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
run() {
    docker run --rm --init --network none --platform linux/arm64 --shm-size 1g \
    --memory=1g --memory-swap=1g \
    --mount "type=bind,src=$PWD/node_modules,dst=/suite/node_modules,readonly" \
    --mount "type=bind,src=$PWD/package.json,dst=/suite/package.json,readonly" \
    --mount "type=bind,src=$PWD/packages,dst=/suite/packages,readonly" \
    --mount "type=bind,src=$PWD/engines/planegcs,dst=/suite/engines/planegcs,readonly" \
    --mount "type=bind,src=$PWD/target/planegcs,dst=/suite/target/planegcs,readonly" \
    -w /suite "$image" node engines/planegcs/run.mjs "$@"
}
run
# Measure the bracket separately, without the preceding conformance workload.
run --bracket
