#!/bin/sh
# Run from the repository root. Only fixed build inputs enter the compiler.
set -eu
image=$(node -p 'require("./engines/planegcs/build.json").compilerImage')
commit=$(node -p 'require("./engines/planegcs/build.json").sourceCommit')
mkdir -p target
work=$(mktemp -d "$PWD/target/planegcs.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/input" "$work/out"
cp engines/planegcs/compile.sh engines/planegcs/*.cpp engines/planegcs/*.sha256 "$work/input/"
node --input-type=module -e 'import { nativeRequests } from "./engines/planegcs/cases.mjs"; process.stdout.write(nativeRequests())' \
    > "$work/input/requests.bin"
fetch() {
    curl -fsSL --retry 3 --proto '=https' "$1" -o "$work/input/$2"
}
fetch "https://codeload.github.com/CadQuery/PlaneGCS/tar.gz/$commit" source.tar.gz
fetch https://deb.debian.org/debian/pool/main/e/eigen3/eigen3_3.4.0.orig.tar.bz2 eigen.tar.bz2
fetch https://deb.debian.org/debian/pool/main/b/boost1.83/libboost1.83-dev_1.83.0-4.2_arm64.deb boost.deb

docker run --rm --network none --platform linux/arm64 --cpus 2 \
    --mount "type=bind,src=$work/input,dst=/input,readonly" \
    --mount "type=bind,src=$work/out,dst=/out" "$image" sh -ec '
        cd /input
        sha256sum source.tar.gz eigen.tar.bz2 boost.deb compile.sh probe.cpp standalone.cpp solver.cpp requests.bin \
            | diff -u inputs.sha256 -
        cd /src
        mkdir upstream eigen
        tar -xzf /input/source.tar.gz --strip-components=1 -C upstream
        tar -xjf /input/eigen.tar.bz2 --strip-components=1 -C eigen
        dpkg-deb -x /input/boost.deb deps
        sha256sum -c /input/notices.sha256
        sh /input/compile.sh
        sed -n "1,4p" /input/artifacts.sha256 > binaries.sha256
        sha256sum reference probe.wasm solver solver.wasm | diff -u binaries.sha256 -
        ./reference > native.bin
        ./solver < /input/requests.bin > solver.bin
        sha256sum reference probe.wasm solver solver.wasm native.bin solver.bin | diff -u /input/artifacts.sha256 -
        cp native.bin probe.wasm solver.bin solver.wasm /out/
        mkdir /src/material
        cp /input/source.tar.gz /input/eigen.tar.bz2 /input/boost.deb /input/compile.sh \
            /input/solver.cpp /input/standalone.cpp /src/material/
        awk "{print \$2}" /input/notices.sha256 | xargs cp --parents -t /src/material
        # Keep the bind mount flat: nested directories must be owned by the host runner.
        tar -cf /out/material.tar -C /src/material .
    '
mkdir -p target/planegcs/material
tar --no-same-owner -xf "$work/out/material.tar" -C target/planegcs/material
mv "$work/out/"*.bin "$work/out/"*.wasm target/planegcs/
node --input-type=module -e 'import { packConsumer } from "./browser/pack.mjs"; packConsumer(["sketch.ts", "sketch-worker.ts"], "target/planegcs")'
