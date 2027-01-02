#!/bin/sh
set -eu
suite=$PWD/tools/extension-qualification
mkdir -p target
work=$(mktemp -d "$PWD/target/extension-qualification.XXXXXXXX")
trap 'rm -rf "$work"' EXIT

# Only the plugin infrastructure and public test signer enter staging.
# Keep the historical suite layout so Bun reproduces the reviewed bundle bytes.
extensions=8615cb642591adb0713686f48dba6caad9302208
prefix=prism3d-extensions-$extensions
cp -R "$suite/tools" "$suite/package.json" "$suite/bun.lock" "$work/"
cd "$work"
curl -fsSL --retry 3 --proto '=https' --max-filesize 128544 \
    "https://codeload.github.com/prism3d-app/prism3d-extensions/tar.gz/$extensions" -o extensions.tar.gz
echo '4b467df3ec9fe2ef6f44680c1af8eaf8b528c8d8fb428d7ad28386a79eb0a324  extensions.tar.gz' | sha256sum --strict -c -
tar -xzf extensions.tar.gz --strip-components=1 \
    "$prefix/src" "$prefix/__tests__/fixtures.ts" "$prefix/tsconfig.json" "$prefix/LICENSE"
bun install --frozen-lockfile --ignore-scripts
bun test ./tools/manifold/package-candidate.check.mjs

case ${1:-} in
    --organizer-local) sh tools/organizer/check.sh ;;
    --bundle-check|--local|--recess-local) sh tools/manifold/check.sh "$@" ;;
    '') sh tools/organizer/check.sh --container && sh tools/manifold/check.sh ;;
    *) printf 'Unknown CAD qualification mode: %s\n' "$1" >&2; exit 2 ;;
esac
