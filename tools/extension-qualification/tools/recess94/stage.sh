#!/bin/sh
set -eu
root=$PWD
out=${1:?missing staging directory}
mkdir -p .delta
work=$(mktemp -d "$PWD/.delta/recess94.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/cad" "$work/tools" "$work/node_modules/@prism3d/cad"
cp -R src tsconfig.json "$work/"
cp -R tools/recess94 tools/organizer "$work/tools/"
cd "$work"
curl -fsSL --retry 3 --proto '=https' --max-filesize 596805 \
    https://codeload.github.com/prism3d-app/prism3d-cad/tar.gz/6659164fe605b3dc8371d70865b68a6dfe510a6d \
    -o cad.tar.gz
echo '04d76573b2ea9c083667e39358e5574ee8f5ecda76ecf1e87f8658f618c5df8a  cad.tar.gz' | sha256sum --strict -c -
tar -xzf cad.tar.gz --strip-components=1 -C cad
(cd cad && bun pm pack --ignore-scripts --filename ../sdk.tgz --quiet)
tar -xzf sdk.tgz --strip-components=1 -C node_modules/@prism3d/cad
"$root/node_modules/.bin/tsc" --noEmit -p tools/recess94
bun build tools/recess94/caller.ts --target=browser --outfile=dist/recess-caller.js
bun build cad/engines/manifold/recess-foot.mjs --target=node --outfile=dist/recess-foot.js
node --input-type=module -e '
    import { checkedCaller } from "./tools/recess94/bundle-pin.mjs";
    const { adapter } = checkedCaller("dist/recess-caller.js");
    console.log("recess-caller.js:", adapter);
'
cp -R dist "$out/"
