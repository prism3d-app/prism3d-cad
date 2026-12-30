#!/bin/sh
# Run from the repository root. No host checkout or shared compiler cache.
set -eu
image=emscripten/emsdk@sha256:ee03ae8611b1f71584b8419bb0edcecbde7c1003a6d45269049bbb51df1227bd
commit=$(cat engines/occt/kernel.commit)
mkdir -p target
work=$(mktemp -d "$PWD/target/occt.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cp engines/occt/reference.cpp engines/occt/native.sha256 engines/occt/compile.sh engines/occt/notices.sha256 "$work/"
cp engines/occt/readback.cpp engines/occt/readback.sha256 "$work/"
mkdir "$work/out"
if [ "$#" -eq 1 ]; then
    mkdir "$work/parts"
    cp "$1"/*.brep "$work/parts/"
fi
curl -fsSL --retry 3 --proto '=https' "https://codeload.github.com/andymai/OCCT/tar.gz/$commit" \
    -o "$work/occt.tar.gz"
docker run --rm --platform linux/arm64 --network none --cpus=4 --memory=7g \
    --mount "type=bind,src=$work/out,dst=/out" \
    --mount "type=bind,src=$work,dst=/test,readonly" "$image" sh -ec '
        cd /test
        sha256sum occt.tar.gz reference.cpp compile.sh > /tmp/inputs
        sed -n "1,3p" native.sha256 > /tmp/expected
        diff -u /tmp/expected /tmp/inputs
        cd /src
        tar -xzf /test/occt.tar.gz --strip-components=1
        sha256sum LICENSE_LGPL_21.txt OCCT_LGPL_EXCEPTION.txt > /tmp/licenses
        diff -u /test/notices.sha256 /tmp/licenses
        sh /test/compile.sh
        sha256sum reference >> /tmp/inputs
        sed -n "1,4p" /test/native.sha256 > /tmp/expected
        diff -u /tmp/expected /tmp/inputs
        ./reference
        sha256sum reference.json >> /tmp/inputs
        diff -u /test/native.sha256 /tmp/inputs
        cat reference.json
        if [ -d /test/parts ]; then
            cd /test
            sha256sum readback.cpp > /tmp/checker
            sed -n "1p" readback.sha256 > /tmp/source
            diff -u /tmp/source /tmp/checker
            cd /src
            export SOURCE_DATE_EPOCH=0 LC_ALL=C
            g++ -std=c++17 -O1 -DNDEBUG -DNo_Exception -DOCCT_NO_PLUGINS -I/build/include/opencascade \
                /test/readback.cpp -Wl,--start-group /build/lin64/gcc/lib/libTK*.a -Wl,--end-group \
                -pthread -ldl -s -o readback
            sha256sum readback >> /tmp/checker
            diff -u /test/readback.sha256 /tmp/checker
            ./readback /test/parts/*.brep
            cp measurements.json /out/
        fi
    '
if [ "$#" -eq 1 ]; then
    node --input-type=module -e '
      import { readFileSync } from "node:fs";
      import { checkReadback } from "./engines/occt/feature-checks.mjs";
      const native = JSON.parse(readFileSync(process.argv[1], "utf8"));
      checkReadback(native, JSON.parse(readFileSync(process.argv[2], "utf8")));
      console.log(JSON.stringify({kind: "occt-native-readback", native}));
    ' "$work/out/measurements.json" "$1/browser.json"
fi
