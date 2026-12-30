#!/bin/sh
# Run from the repository root. No host checkout or shared compiler cache.
set -eu
image=emscripten/emsdk@sha256:ee03ae8611b1f71584b8419bb0edcecbde7c1003a6d45269049bbb51df1227bd
commit=$(cat engines/occt/kernel.commit)
mkdir -p target
work=$(mktemp -d "$PWD/target/occt.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cp engines/occt/reference.cpp engines/occt/native.sha256 engines/occt/compile.sh engines/occt/notices.sha256 "$work/"
curl -fsSL --retry 3 --proto '=https' "https://codeload.github.com/andymai/OCCT/tar.gz/$commit" \
    -o "$work/occt.tar.gz"
docker run --rm --platform linux/arm64 --network none --cpus=4 --memory=7g \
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
    '
