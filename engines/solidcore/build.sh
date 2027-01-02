#!/bin/sh
# From the repository root on Linux ARM64 with Docker and cgroup v2.
set -eu
rust=rust@sha256:032561515e852b73703d9195de6fcbfb134a29048eaa822950c67df83c1453a3
browser=mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
commit=d0a8d1b8b9280508fd341c7041ddeb98c770273d
root=$PWD
mkdir -p target
work=$(mktemp -d "$PWD/target/solidcore.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
node --input-type=module -e 'import { packConsumer } from "./browser/pack.mjs";
    packConsumer(["solidcore.ts", "precision.mjs", "occt.ts", "solid-comparison.ts"], process.argv[1])' "$work"
cd "$work"
mkdir cargo out src std results
cp "$root/engines/solidcore/compile.sh" "$root/engines/solidcore/probe.rs" "$root/engines/solidcore/bridge.rs" .
fetch() {
    curl -fsSL --proto '=https' --retry 2 --max-time 120 --max-filesize 120000000 "$1" -o "$2"
}
fetch "https://codeload.github.com/tangency-labs/solidcore/tar.gz/$commit" source.tar.gz
fetch https://static.rust-lang.org/dist/2026-11-27/rust-std-1.100.1-wasm32-unknown-unknown.tar.xz std.tar.xz
sha256sum source.tar.gz std.tar.xz compile.sh probe.rs bridge.rs | diff -u "$root/engines/solidcore/inputs.sha256" -
tar xzf source.tar.gz -C src --strip-components=1
tar xJf std.tar.xz -C std --strip-components=4 \
    rust-std-1.100.1-wasm32-unknown-unknown/rust-std-wasm32-unknown-unknown/lib/rustlib/wasm32-unknown-unknown

# Populate a private cache, without running any build scripts on the network.
compiler() {
    docker run --rm --init --platform linux/arm64 --cpus 3 \
        -e RUSTUP_TOOLCHAIN=1.100.1 -v "$work/src:/src:ro" -w /src "$@"
}
compiler --user "$(id -u):$(id -g)" --memory=1g --memory-swap=1g \
    -v "$work/cargo:/cargo" -e CARGO_HOME=/cargo "$rust" \
    timeout 180 cargo fetch --locked
sha256sum src/Cargo.lock src/LICENSE src/NOTICE src/ATTRIBUTION.md \
    cargo/registry/src/*/foldhash-*/LICENSE cargo/registry/src/*/libm-*/LICENSE.txt \
    cargo/registry/src/*/unicode-ident-*/LICENSE-UNICODE | diff -u "$root/engines/solidcore/notices.sha256" -

compiler --network none --memory=12g --memory-swap=12g -i \
    -v "$work/cargo:/cache:ro" -e CARGO_HOME=/tmp/cargo \
    -v "$work/std:/std:ro" -v "$work/compile.sh:/compile.sh:ro" -v "$work/probe.rs:/probe.rs:ro" \
    -v "$work/bridge.rs:/bridge.rs:ro" -v "$work/out:/out" \
    -v "$root/engines/solidcore/artifacts.sha256:/artifacts.sha256:ro" \
    -e CARGO_TARGET_DIR=/tmp/build "$rust" sh -e <<'BUILD'
cp -r /cache /tmp/cargo
cp -r /std/wasm32-unknown-unknown "$(rustc --print sysroot)/lib/rustlib/"
timeout 900 sh /compile.sh / /out
cd /out
echo "build peak bytes: $(cat /sys/fs/cgroup/memory.peak)"
sha256sum native probe.wasm bridge bridge.wasm | diff -u /artifacts.sha256 -
RAYON_NUM_THREADS=1 timeout 20 ./native > native.json
RAYON_NUM_THREADS=1 timeout 20 ./bridge
BUILD
cmp "$root/engines/solidcore/reference.json" out/native.json
mv solidcore.js precision.js occt.js solid-comparison.js out/
docker run --rm --init --platform linux/arm64 --network none --cpus 2 \
    --memory=1g --memory-swap=1g --shm-size=1g \
    -v "$work/out:/suite/out:ro" -v "$root/node_modules:/suite/node_modules:ro" \
    -v "$root/engines/solidcore:/suite/test:ro" -v "$work/results:/results" \
    -w /suite -i "$browser" sh -e <<'BROWSER'
test "$(cat /sys/fs/cgroup/memory.max)" = 1073741824
test "$(cat /sys/fs/cgroup/memory.swap.max)" = 0
timeout 60 node test/run.mjs
timeout 90 node test/adapter-run.mjs /results/adapter.json
peak=$(cat /sys/fs/cgroup/memory.peak)
test "$peak" -gt 0
test "$peak" -le 1073741824
echo "$peak" > /results/peak
BROWSER
node "$root/engines/solidcore/qualify.mjs" "$work" "$commit"

# Separate comparison charge: keep the existing single-engine qualification
# measurement independent of the second provider and its reader.
fetch https://registry.npmjs.org/occt-wasm/-/occt-wasm-5.29.0.tgz occt-wasm.tgz
docker run --rm --init --platform linux/arm64 --network none --cpus 2 \
    --memory=1g --memory-swap=1g --shm-size=256m \
    -v "$work/out:/suite/out:ro" -v "$root/node_modules:/suite/node_modules:ro" \
    -v "$work/occt-wasm.tgz:/suite/occt-wasm.tgz:ro" -v "$root/engines/occt:/suite/occt:ro" \
    -v "$root/engines/solidcore:/suite/test:ro" -w /suite -i "$browser" sh -e <<'PAIR'
sed -n '1p' occt/browser.sha256 > archive.sha256
sha256sum --strict -c archive.sha256
tar -xzf occt-wasm.tgz
sha256sum --strict -c occt/browser.sha256
grep -Fx "OCCT commit: $(cat occt/kernel.commit)" package/SOURCE.txt
test "$(cat /sys/fs/cgroup/memory.max)" = 1073741824
test "$(cat /sys/fs/cgroup/memory.swap.max)" = 0
timeout 90 node test/pair-run.mjs
peak=$(cat /sys/fs/cgroup/memory.peak)
test "$peak" -gt 0 && test "$peak" -le 1073741824 || exit 1
echo "Solid comparison no-swap peak: $peak bytes"
PAIR

# Reuse this exact compiler output for signed qualification. That test has
# its own container and never changes the 1 GiB reference or paired checks.
if [ "${1:-}" = --signed ]; then
    printf '%s\n' "$rust" "$commit" > build.info
    (cd "$root" && bun run test:extensions --solidcore "$work")
fi
