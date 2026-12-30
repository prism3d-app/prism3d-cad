#!/bin/sh
set -eu
dir=engines/clipper2
commit=$(cat "$dir/upstream.commit")
image=emscripten/emsdk@sha256:ee03ae8611b1f71584b8419bb0edcecbde7c1003a6d45269049bbb51df1227bd
mkdir -p target
work=$(mktemp -d "$PWD/target/clipper2.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/input" "$work/out"
cp "$dir/compile.sh" "$dir/prisms.cpp" "$dir/"*.sha256 "$work/input/"
node --input-type=module -e 'import { nativeRequests } from "./engines/manifold/cases.mjs";
    import { matrix } from "./engines/clipper2/cases.mjs"; process.stdout.write(nativeRequests(matrix))' \
    > "$work/input/requests.bin"
curl -fsSL --retry 3 --proto '=https' "https://codeload.github.com/AngusJohnson/Clipper2/tar.gz/$commit" \
    -o "$work/input/clipper2.tar.gz"
docker run --rm --network none --platform linux/arm64 \
    --mount "type=bind,src=$work/input,dst=/input,readonly" \
    --mount "type=bind,src=$work/out,dst=/out" "$image" sh -ec '
        cd /input
        sha256sum -c inputs.sha256
        cd /src
        mkdir upstream
        tar -xzf /input/clipper2.tar.gz --strip-components=1 -C upstream
        (cd upstream && sha256sum -c /input/notices.sha256)
        sh /input/compile.sh
        sha256sum prisms prisms.wasm > binaries.sha256
        sed -n "1,2p" /input/artifacts.sha256 | diff -u - binaries.sha256
        ./prisms </input/requests.bin >native.results
        sha256sum -c /input/artifacts.sha256
        cp prisms.wasm native.results /out/
    '
mkdir -p target/clipper2
mv "$work/out/"* target/clipper2/
node --input-type=module -e 'import { packConsumer } from "./browser/pack.mjs";
    packConsumer(["boolean.ts", "clipper2-worker.ts", "boolean-worker.ts"], "target/clipper2")'
