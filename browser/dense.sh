#!/bin/sh
set -eu
image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
mkdir -p target
work=$(mktemp -d "$PWD/target/dense.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
node --input-type=module -e 'import { packConsumer } from "./browser/pack.mjs";
  const draw = process.argv[2] === "--draw";
  const extra = draw ? ["draw-trial.ts", "draw-worker.ts", "draw-render.ts", "draw-basis.ts", "draw-profile.ts",
    "draw-pocket.ts", "draw-startup.ts", "dense-pocket.ts"] : ["dense-detail.ts", "dense-pocket.ts"];
  const assets = draw ? ["draw.vert.glsl", "draw.frag.glsl"] : [];
  packConsumer(["dense.ts", "dense-worker.ts", "dense-fixtures.ts", "dense-brush.ts", ...extra], process.argv[1], assets)' "$work" "${1:-}"
trial() {
    docker run --rm --init --platform linux/arm64 --network none \
        --memory=1g --memory-swap=1g --shm-size=256m \
        --mount "type=bind,src=$PWD/node_modules,dst=/suite/node_modules,readonly" \
        --mount "type=bind,src=$PWD/browser/${2:-dense}-run.mjs,dst=/suite/runner.mjs,readonly" \
        --mount "type=bind,src=$PWD/browser/dense-summary.mjs,dst=/suite/dense-summary.mjs,readonly" \
        --mount "type=bind,src=$work,dst=/suite/target/dense,readonly" \
        -w /suite "$image" node runner.mjs "$1" "${3:-}" "${4:-detail}" "${5:-none}"
}

if [ "${1:-}" = "--draw" ]; then
    if [ "${2:-}" = "--local" ]; then
        node browser/draw-run.mjs --local "$work" "${3:-draw}" "${4:-detail}" "${5:-none}"
    else
        trial --isolated draw "${2:-draw}" "${3:-detail}" "${4:-none}"
    fi
elif [ "${1:-}" = "--measure" ]; then
    for round in 1 2 3 4 5; do
        for case in draw brushes detail pocket; do
            echo "Trial $round: $case" >&2
            trial "$case" >> "$work/trials.jsonl"
        done
    done
    node browser/dense-summary.mjs "$work/trials.jsonl"
else
    for case in pocket detail cold-1 cold-2 cold-3 brushes section-mechanical section-organic separated coincident mechanical organic strip; do
        trial "$case"
    done
fi
