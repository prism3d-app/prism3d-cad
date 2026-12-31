// Standalone consumer: both adapters were built from the same SDK tarball.
import { compareSolidResults } from "./solid-comparison.js";
import { digest, edited, initial, moved, precisionCaller } from "./precision.js";

const size = { lengthMm: 40, widthMm: 24, heightMm: 20 };
const cases = [
  { name: "bracket-40-4", parameters: initial },
  { name: "bracket-48-4", parameters: edited },
  { name: "edited", parameters: moved },
];

async function stock(data, representation) {
  return { id: "stock", representation, data, references: ["stock/top"],
    bytes: data.size, sha256: await digest(data), space: "design", units: "mm" };
}

async function sample(call, parameters, input, build, measure) {
  const { pins, readerSha256, representation } = build;
  const name = input ? "stock" : "bracket";
  let json;
  const start = performance.now();
  const receipt = await call(input ? "holes" : "bracket", parameters, input ? [input] : [], [name], "run",
    original => { json = original; });
  const elapsedMs = performance.now() - start;
  if (!receipt.ok) throw Error(receipt.reason);
  const port = receipt.outputs.find(output => output.id === name);
  const { id, recipeSha256 } = receipt.provenance;
  const measurements = await measure(port);
  const revisionSha256 = await digest(new Blob(["origin XYZ; 40x24x20 mm; stock revision 1"]));
  return {
    receipt, json, elapsedMs, representation, pins, readerSha256,
    stock: input ? { data: input.data, revisionSha256, ...size } : null,
    readback: {
      id, recipeSha256, readerSha256, outputId: port.id, outputSha256: port.sha256, bytes: port.bytes,
      measurements, validSingleSolid: true, space: "design", units: "mm", approach: "-Z",
      errorMm: 0.00001, volumeErrorMm3: 0.0001,
      matches: input ? { "stock/top": ["stock/top"], "bore/axis": ["bore/axis"] } : { "bore/axis": ["bore/axis"] },
    },
  };
}

async function solidcore(build, native) {
  const { bindAdapter, brepFormat, solidcoreAdapter } = await import("./solidcore.js");
  const [engine, file] = document.querySelector("input").files;
  const call = precisionCaller({ bindAdapter, brepFormat, factory: solidcoreAdapter, pins: build.pins, engine });
  const blank = await stock(file, brepFormat);
  const sides = [];
  for (const { name, parameters } of cases) {
    const reference = native[name];
    const measure = port => {
      if (port.bytes !== reference.bytes || port.sha256 !== reference.sha256) throw Error("Native readback mismatch");
      return reference.measurements;
    };
    sides.push(await sample(call, parameters, name === "edited" ? blank : null, { ...build, representation: brepFormat }, measure));
  }
  return sides;
}

function verticalBore(kernel, faces) {
  const curved = faces.filter(face => kernel.surfaceType(face) !== "plane");
  if (curved.length !== 1) throw Error("Expected one curved face");
  const [face] = curved;
  const { kind, radius, axis, location } = kernel.surfaceData(face);
  if (kind !== "cylinder" || Math.hypot(axis.x, axis.y, axis.z - 1) > 1e-5) throw Error("Expected vertical cylinder");
  const box = kernel.getBoundingBox(face);
  if (Math.abs(box.xmax - box.xmin - 2 * radius) > 1e-5 ||
      Math.abs(box.ymax - box.ymin - 2 * radius) > 1e-5) throw Error("Unexpected cylinder extents");
  return { x: location.x, y: location.y, radius, floor: box.zmin, depth: box.zmax - box.zmin };
}

function readOcct(kernel) {
  return async port => {
    const shape = kernel.fromBREPBinary(new Uint8Array(await port.data.arrayBuffer()));
    if (!kernel.isValid(shape) || !kernel.isSolid(shape)) throw Error("Invalid OCCT body");
    const { xmin, ymin, zmin, xmax, ymax, zmax } = kernel.getBoundingBox(shape);
    if (xmin || ymin || zmin) throw Error("Wrong solid origin");
    const faces = kernel.getSubShapes(shape, "face");
    return {
      length: xmax, width: ymax, height: zmax, faces: faces.length, volumeMm3: kernel.getVolume(shape),
      ...verticalBore(kernel, faces),
    };
  };
}

export async function compare({ rust, occt, native }) {
  const candidates = await solidcore(rust, native);
  const { bindAdapter, brepFormat, occtAdapter } = await import("./occt.js");
  const { OcctKernel } = await import("./dist/index.js");
  const call = precisionCaller({ bindAdapter, brepFormat, factory: occtAdapter, pins: occt.pins, workerUrl: "/occt-worker.mjs" });
  const wasm = await (await fetch("/dist/occt-wasm.wasm")).arrayBuffer();
  using kernel = await OcctKernel.init({ wasm });
  const blank = await stock(new Blob([kernel.toBREPBinary(kernel.makeBox(40, 24, 20))]), brepFormat);
  const reports = [];
  for (const [i, { name, parameters }] of cases.entries()) {
    const adopted = await sample(call, parameters, name === "edited" ? blank : null,
      { ...occt, representation: brepFormat }, readOcct(kernel));
    const request = { adopted, candidate: candidates[i], maxVolumeChangeMm3: 0.001 };
    const signal = new AbortController().signal;
    const report = await compareSolidResults(request, signal, signal);
    if (!report.ok || !report.compatible) throw Error(`${name}: ${JSON.stringify(report)}`);
    reports.push(report);
  }
  return reports;
}
