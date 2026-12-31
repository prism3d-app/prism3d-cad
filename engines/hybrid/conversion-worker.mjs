import { OcctKernel } from "./dist/index.js";
import { tessellateSolid } from "./occt.js";

// Original unmeshed source solids. The consumer keeps these blobs, never handles.
function fixtures(k) {
  const bytes = shape => new Blob([k.toBREPBinary(k.getSubShapes(shape, "solid")[0])]);
  const blank = k.makeBox(20, 15, 6);
  const vertical = k.getSubShapes(blank, "edge").filter(edge => {
    const b = k.getBoundingBox(edge);
    return b.zmax - b.zmin === 6;
  });
  const hollow = (radius, floor) => k.cut(k.makeCylinder(10, 6), k.translate(k.makeCylinder(radius, 6), 0, 0, floor));
  const sleeve = hollow(3, 0);
  const sources = {
    sleeve: bytes(sleeve), wider: bytes(hollow(4, 0)), cup: bytes(hollow(8, 2)),
    mount: bytes(k.fillet(blank, vertical, 3)),
  };
  k.meshShape(sleeve, { linearDeflection: 0.04, relative: false });
  return { ...sources, premeshed: bytes(sleeve) };
}

self.onmessage = async ({ data }) => {
  const wasm = await (await fetch("/dist/occt-wasm.wasm")).arrayBuffer();
  using kernel = await OcctKernel.init({ wasm });
  const result = data === "fixtures" ? fixtures(kernel)
    : await tessellateSolid(kernel, data.pins, data.json, data.source, new AbortController().signal);
  self.postMessage(result);
};
