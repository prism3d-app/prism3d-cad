#!/bin/sh
# Run from the repository root. Only the isolated input directory enters the compiler.
set -eu
commit=$(cat engines/manifold/upstream.commit)
image=emscripten/emsdk@sha256:ee03ae8611b1f71584b8419bb0edcecbde7c1003a6d45269049bbb51df1227bd
mkdir -p target
work=$(mktemp -d "$PWD/target/build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/input" "$work/out"
cp engines/manifold/compile.sh engines/manifold/probe.cpp engines/manifold/boolean.cpp engines/manifold/*.sha256 "$work/input/"
node --input-type=module -e 'import { nativeRequests, cases, boundaryCases } from "./engines/manifold/cases.mjs"; process.stdout.write(nativeRequests([...cases, ...boundaryCases]))' \
    > "$work/input/requests.bin"
curl -fsSL --retry 3 --proto '=https' "https://codeload.github.com/elalish/manifold/tar.gz/$commit" \
    -o "$work/input/manifold.tar.gz"

docker run --rm --network none --platform linux/arm64 \
    --mount "type=bind,src=$work/input,dst=/input,readonly" \
    --mount "type=bind,src=$work/out,dst=/out" "$image" sh -ec '
        verify() {
            lock=$1
            shift
            sha256sum "$@" > /tmp/computed.sha256
            diff -u "$lock" /tmp/computed.sha256
        }
        cd /input
        verify inputs.sha256 manifold.tar.gz compile.sh probe.cpp boolean.cpp requests.bin
        cd /src
        mkdir upstream
        tar -xzf /input/manifold.tar.gz --strip-components=1 -C upstream
        (cd upstream && verify /input/notices.sha256 LICENSE src/svd.h src/disjoint_sets.h \
            include/manifold/linalg.h src/quickhull.h src/quickhull.cpp)
        sh /input/compile.sh
        sed -n "1,4p" /input/artifacts.sha256 > binaries.sha256
        verify binaries.sha256 reference probe.wasm boolean boolean.wasm
        ./reference > native.mesh
        ./boolean < /input/requests.bin > native.results
        verify /input/artifacts.sha256 reference probe.wasm boolean boolean.wasm native.mesh native.results
        cp probe.wasm native.mesh boolean.wasm native.results /out/
    '
mkdir -p target/manifold
mv "$work/out/"* target/manifold/
node --input-type=module -e 'import { packConsumer } from "./browser/pack.mjs"; packConsumer(
    ["boolean.ts", "boolean-worker.ts", "organizer.ts"], "target/manifold", ["organizer-recess.ts"])'
