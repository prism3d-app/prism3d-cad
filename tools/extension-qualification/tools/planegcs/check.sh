#!/bin/sh
set -eu
cad=$1
mode=$2
mkdir -p cad/engines/manifold node_modules/@prism3d/cad
cp -R "$cad/engines/planegcs" cad/engines/
cp "$cad/engines/manifold/verify.mjs" "$cad/engines/manifold/artifacts.sha256" "$cad/engines/manifold/inputs.sha256" cad/engines/manifold/
(cd "$cad" && bun pm pack --ignore-scripts --filename "$OLDPWD/sdk.tgz" --quiet)
tar -xzf sdk.tgz --strip-components=1 -C node_modules/@prism3d/cad
node_modules/.bin/tsc --noEmit -p tools/planegcs
bun build tools/planegcs/caller.ts tools/planegcs/worker.ts --target=browser --outdir=dist
(cd dist && sha256sum caller.js worker.js | diff -u ../tools/planegcs/bundles.sha256 -)
if [ "$mode" = --planegcs-bundles ]; then
    exit
fi

artifacts=${3:-"$cad/target/planegcs"}
mkdir -p cad/target/planegcs
cp "$artifacts/solver.wasm" "$artifacts/solver.bin" cad/target/planegcs/
cp -R "$artifacts/material" cad/target/planegcs/
(
    cd cad/target/planegcs/material
    grep -E '  (source.tar.gz|eigen.tar.bz2|boost.deb|compile.sh|solver.cpp|standalone.cpp)$' \
        ../../../engines/planegcs/inputs.sha256 | sha256sum --strict -c -
    sha256sum --strict -c ../../../engines/planegcs/notices.sha256
    # Stable container for the exact build inputs; no extracted source is executed here.
    set -- source.tar.gz eigen.tar.bz2 boost.deb compile.sh solver.cpp standalone.cpp
    chmod 644 "$@"
    TZ=UTC touch -t 198001010000 "$@"
    TZ=UTC zip -q -X -0 ../inputs.zip "$@"
)
if [ "$mode" = --planegcs-local ]; then
    node tools/planegcs/run.mjs
    exit
fi

image=$(node -p 'require("./cad/engines/planegcs/build.json").browserImage')
docker run --rm --init --platform linux/arm64 --network none --memory=1g --memory-swap=1g --shm-size=256m \
    --mount "type=bind,src=$PWD,dst=/suite,readonly" -w /suite \
    "$image" node tools/planegcs/run.mjs --isolated
