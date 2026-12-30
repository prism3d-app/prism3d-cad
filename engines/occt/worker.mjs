// Standalone test host only. All module routes are served from the verified archive.
import { OcctKernel } from "./dist/index.js";

function measure(kernel, shape) {
  if (!kernel.isValid(shape)) throw new Error("Invalid B-rep");
  const { xmin, ymin, zmin, xmax, ymax, zmax } = kernel.getBoundingBox(shape);
  const faces = kernel.getSubShapes(shape, "face");
  const cylinders = faces.map(face => kernel.getFaceCylinderData(face)).filter(Boolean);
  if (cylinders.length > 1) throw new Error("Ambiguous bore");
  return {
    solids: kernel.subShapeCount(shape, "solid"), faces: faces.length,
    volumeMm3: kernel.getVolume(shape), radiusMm: cylinders[0]?.radius ?? 0,
    bounds: [xmin, ymin, zmin, xmax, ymax, zmax],
  };
}

function roundTrip(kernel, shape) {
  const step = kernel.exportStep(shape);
  if (!step.startsWith("ISO-10303-21;")) throw new Error("Not STEP");
  return measure(kernel, kernel.importStep(step));
}

function exercise(kernel, length, radius, wall) {
  const stock = kernel.makeBox(length, 24, 20);
  const notch = kernel.translate(kernel.makeBox(length, 26, 20), 4, -1, 4);
  const bore = kernel.translate(kernel.makeCylinder(radius, 6), length - 12, 12, -1);
  const bracket = kernel.cut(kernel.cut(stock, notch), bore);
  const inner = kernel.makeBox(length - 2 * wall, 24 - 2 * wall, 20);
  const enclosure = kernel.cut(stock, kernel.translate(inner, wall, wall, wall));
  return {
    bracket: measure(kernel, bracket), bracketStep: roundTrip(kernel, bracket),
    enclosure: measure(kernel, enclosure), enclosureStep: roundTrip(kernel, enclosure),
    stock: measure(kernel, stock),
  };
}

async function run() {
  const wasm = await (await fetch("/dist/occt-wasm.wasm")).arrayBuffer();
  const kernel = await OcctKernel.init({ wasm });
  try {
    const before = exercise(kernel, 40, 3, 2);
    kernel.releaseAll();
    let rejected = false;
    try {
      kernel.makeBox(40, 0, 20);
    } catch {
      rejected = true;
    }
    const after = exercise(kernel, 48, 4, 3);
    kernel.releaseAll();
    return { measurements: [before, after], rejected, remaining: kernel.shapeCount };
  } finally {
    kernel[Symbol.dispose]();
  }
}

run().then(result => self.postMessage(result), error => self.postMessage({ error: String(error) }));
