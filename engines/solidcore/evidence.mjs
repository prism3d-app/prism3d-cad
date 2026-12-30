import { createHash } from "node:crypto";
import { evidenceFailures } from "../../packages/qualification/evidence.ts";

const hash = data => createHash("sha256").update(data).digest("hex");
const mm = expected => ({ expected, tolerance: 0.00001 });
const stock = {
  id: "stock", representation: "solid.solidcore.binary.v1", references: ["stock/top"],
  bytes: 13374, sha256: "0d7e5c737d3aa21e96909a5f2a684713647601cb145234a7ebb70fbf659e663b",
  space: "design", units: "mm",
};

// Fixed analytic controls, deliberately independent of the browser requests.
function control(length, x, radius, depth, bracket) {
  const bore = { centerXMm: x, centerYMm: 12, radiusMm: radius, depthMm: depth };
  const parameters = bracket
    ? { lengthMm: length, widthMm: 24, heightMm: 20, thicknessMm: 4, ...bore }
    : { ...bore, count: 1, pitchMm: 0 };
  const volume = length * 24 * 20 - (bracket ? (length - 4) * 24 * 16 : 0) - Math.PI * radius ** 2 * depth;
  const floor = (bracket ? 4 : 20) - depth;
  return {
    operation: bracket ? "solid.bracket" : "solid.holes",
    parameters, inputs: bracket ? [] : [stock],
    outputs: [{ id: bracket ? "bracket" : "stock", representation: stock.representation }],
    measurements: {
      length: mm(length), width: mm(24), height: mm(20), x: mm(x), y: mm(12),
      radius: mm(radius), depth: mm(depth), floor: mm(floor),
      faces: { expected: bracket ? (floor === 0 ? 9 : 10) : 8, tolerance: 0 },
      volumeMm3: { expected: volume, tolerance: 0.001 },
    },
  };
}

const controls = {
  "bracket-40-4": control(40, 28, 3, 4, true),
  "bracket-40-2": control(40, 28, 3, 2, true),
  "bracket-48-4": control(48, 36, 4, 4, true),
  "bracket-48-2": control(48, 36, 4, 2, true),
  hole: control(40, 28, 3, 4, false),
  edited: control(40, 24, 4, 2, false),
};

function fixture({ parameters, inputs, outputs }) {
  // Normalize object key order, not source or reference order.
  const keys = Object.keys(parameters).sort();
  const fields = inputs.map(s => [s.id, s.representation, s.references, s.bytes, s.sha256, s.space, s.units]);
  return hash(JSON.stringify([keys.map(k => [k, parameters[k]]), fields, outputs.map(p => [p.id, p.representation])]));
}

function criteriaFor(test, build) {
  return {
    target: {
      capability: `${test.operation}/1`, fixtureSha256: fixture(test),
      sourceCommit: "d0a8d1b8b9280508fd341c7041ddeb98c770273d",
      nativeSha256: build.lockedNative, wasmSha256: build.lockedWasm,
      license: "Apache-2.0 AND MIT AND Zlib AND Unicode-3.0",
      platform: "linux-arm64/wasm32", browser: "Chromium 161.0.8219.4",
    },
    inputBytes: test.inputs[0]?.bytes ?? 0,
    maxOutputBytes: 262144, maxElapsedMs: 15000, maxResidentBytes: 1024 ** 3,
    measurements: test.measurements,
  };
}

function checkReceipt(gaps, recipe, run, recipeSha256) {
  // The fixture sends exactly JSON.stringify(recipe), without whitespace.
  if (hash(JSON.stringify(recipe)) !== recipeSha256) gaps.push("recipeSha256");
  if (recipe.protocol !== 1 || recipe.toleranceMm !== 0.001) gaps.push("recipe");
  for (const role of ["engine", "adapter", "extension"]) {
    if (recipe.pins[role] !== run.pins[role] || !/^[a-f0-9]{64}$/.test(run.pins[role])) gaps.push(`pins.${role}`);
  }
}

export function qualify(name, result, run, build, native, memory) {
  const test = controls[name];
  const criteria = criteriaFor(test, build);
  const { recipe, recipeSha256, sha256, bytes, elapsedMs } = result;
  const recovery = test.inputs.length ? run.results.holeRecovery : run.results.bracketRecovery;
  const nativeAgreement = hash(native.bytes) === sha256 && native.bytes.length === bytes;
  // Only an identical B-rep can inherit the native reader's measurements.
  // That reader rejects invalid shells and unexpected planes, cylinders or corners.
  const observation = {
    target: {
      capability: `${recipe.operation}/${recipe.version}`, fixtureSha256: fixture(recipe),
      sourceCommit: build.sourceCommit, nativeSha256: build.nativeSha256, wasmSha256: recipe.pins.engine,
      license: build.license, browser: run.browser, platform: run.platform,
    },
    inputBytes: recipe.inputs.reduce((total, source) => total + source.bytes, 0),
    outputBytes: bytes, elapsedMs, memory, nativeAgreement,
    measurements: nativeAgreement ? native.measurements : {},
    topologyValid: nativeAgreement && native.measurements.faces === test.measurements.faces.expected,
    unchangedRegions: nativeAgreement && run.results.preserved,
    recovery: {
      refusedOverBudget: recovery.refused.reason === "limit", cancelled: recovery.stopped.reason === "cancelled",
      retried: nativeAgreement && /^[a-f0-9]{64}$/.test(recipeSha256),
    },
  };
  const gaps = evidenceFailures(criteria, observation);
  if (recovery.timedOut.reason !== "timeout") gaps.push("recovery.timeout");
  checkReceipt(gaps, recipe, run, recipeSha256);
  return { kind: "solidcore-qualification", name, pins: run.pins, recipeSha256, outputSha256: sha256,
    criteria, observation, gaps };
}
