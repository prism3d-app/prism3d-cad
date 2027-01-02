#!/bin/sh
# A fresh cgroup covers Chromium and the caller, including transport copies.
# No host process inspection, device access or network during measurement.
set -eu
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
measure() {
    docker run --rm --init --platform linux/arm64 --network none \
    --memory=1g --memory-swap=1g --shm-size=256m \
    --mount "type=bind,src=$PWD/node_modules,dst=/suite/node_modules,readonly" \
    --mount "type=bind,src=$PWD/package.json,dst=/suite/package.json,readonly" \
    --mount "type=bind,src=$PWD/packages,dst=/suite/packages,readonly" \
    --mount "type=bind,src=$PWD/engines/manifold,dst=/suite/engines/manifold,readonly" \
    --mount "type=bind,src=$PWD/engines/clipper2,dst=/suite/engines/clipper2,readonly" \
    --mount "type=bind,src=$PWD/target/manifold,dst=/suite/target/manifold,readonly" \
    -w /suite "$image" node "$@"
}
measure engines/manifold/run.mjs --isolated
for op in union difference intersection; do
    measure engines/manifold/boolean-run.mjs "$op"
done
