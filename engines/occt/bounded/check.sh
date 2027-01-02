#!/bin/sh
set -eu
root=$PWD
base=$root/engines/occt
policy=$base/bounded
mkdir -p target
work=$(mktemp -d "$PWD/target/occt-candidate.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
build="$work/build"
case ${1:-} in
    --local|--replay) build=$(cd "${2:?expected an already built candidate directory}" && pwd) ;;
    '')
        sh "$policy/build.sh" "$build"
        sh "$policy/build.sh" "$work/repeat"
        for artifact in occt-wasm.js occt-wasm.wasm; do
            cmp "$build/$artifact" "$work/repeat/$artifact"
        done ;;
    *) printf 'Unknown bounded OpenCascade mode: %s\n' "$1" >&2; exit 2 ;;
esac
mkdir -p "$work/staged/vendor" "$work/staged/node_modules/@prism3d/cad" "$work/site"
bun pm pack --ignore-scripts --filename "$work/cad.tgz" --quiet
tar -xzf "$work/cad.tgz" --strip-components=1 -C "$work/staged/node_modules/@prism3d/cad"
cp "$policy/worker.mjs" "$policy/abi.mjs" "$policy/imports.json" "$policy/candidate-cases.mjs" \
    "$root/browser/precision.mjs" "$base/inspect-body.mjs" "$work/staged/"
(
    cd "$work"
    curl -fsSL --retry 3 --proto '=https' --max-filesize 7086809 \
        https://registry.npmjs.org/occt-wasm/-/occt-wasm-5.29.0.tgz -o occt-wasm.tgz
    grep -E '  occt-wasm\.tgz$' "$base/browser.sha256" | sha256sum --strict -c -
    tar -xzf occt-wasm.tgz
    sha256sum --strict -c "$base/browser.sha256"
    node "$policy/prepare.mjs" package/dist "$build" staged/vendor
    (cd staged && bun build worker.mjs candidate-cases.mjs --target=browser --outdir=../site)
    (cd site && sha256sum worker.js candidate-cases.js)
)
(cd "$base" && grep -E '  reference\.json$' native.sha256 | sha256sum --strict -c -)
if [ "${1:-}" = --local ]; then
    node "$policy/run.mjs" "$build" "$work/site" "$base/reference.json"
    exit
fi

image=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
docker run --rm --init --network none --platform linux/amd64 --memory=1g --memory-swap=1g --shm-size=256m \
    --mount "type=bind,src=$root/node_modules,dst=/suite/node_modules,readonly" \
    --mount "type=bind,src=$policy,dst=/suite/test,readonly" \
    --mount "type=bind,src=$base/reference.json,dst=/suite/reference.json,readonly" \
    --mount "type=bind,src=$work/site,dst=/suite/site,readonly" \
    --mount "type=bind,src=$build,dst=/suite/build,readonly" \
    -w /suite "$image" node test/run.mjs build site reference.json --isolated
