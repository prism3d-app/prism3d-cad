import { brepFormat, meshFormat, validateManufacturing } from "./occt.js";

function run(request) {
  const worker = new Worker("/conversion-worker.mjs", { type: "module" });
  let timer;
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Error("Conversion timeout")), 15000);
    worker.onmessage = event => resolve(event.data);
    worker.onerror = event => reject(Error(event.message));
    worker.postMessage(request);
  }).finally(() => {
    clearTimeout(timer);
    worker.terminate();
  });
}

async function digest(blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

const sleeve = { outerMm: 10, innerMm: 3, heightMm: 6, floorMm: 0 };
const cup = { ...sleeve, innerMm: 8, floorMm: 2 };
const mount = { lengthMm: 20, widthMm: 15, heightMm: 6, filletMm: 3 };
const box = { lengthMm: 24, widthMm: 20, heightMm: 5, filletMm: 0 };

// Predicted from the independent blank and its placement, not the mesh.
function landmarks(p, x) {
  if (p === box) return [[0, 0, 0], [24, 0, 0], [0, 20, 0]];
  if (p === mount) return [[x + 3, 10, 0], [x + 17, 10, 0], [x + 3, 10, 6]];
  return [[x + 10, 10, 0], [x + 10, 10, 6], [x + p.innerMm, 10, 6]];
}

function placementOf(dimensions, x) {
  return dimensions === box ? { space: "design" }
    : { space: "local", transform: [1, 0, 0, x, 0, 1, 0, 10, 0, 0, 1, 0] };
}

async function assertBinding({ result, evidence }, input, json, source) {
  const { id, bodyId, recipeSha256, sourceSha256 } = evidence;
  if (id !== result.provenance.id || bodyId !== input.id || recipeSha256 !== await digest(new Blob([json]))
    || input.sha256 !== sourceSha256 || sourceSha256 !== await digest(source)) throw Error("Stale evidence");
}

async function conversion(pins, id, source, dimensions, deflectionMm, toleranceMm, placement) {
  const input = { id, ...placement, units: "mm", references: [], representation: brepFormat,
    sha256: await digest(source), bytes: source.size };
  const json = JSON.stringify({
    pins, protocol: 1, operation: "solid.tessellate", version: 1, inputs: [input],
    outputs: [{ id, representation: meshFormat }], parameters: { ...dimensions, deflectionMm }, toleranceMm,
  });
  const converted = await run({ pins, json, source });
  if (!converted.ok) return converted.reason;
  await assertBinding(converted, input, json, source);
  return { converted, json };
}

async function convert(pins, id, source, dimensions, deflectionMm, toleranceMm, x = 12) {
  const receipt = await conversion(pins, id, source, dimensions, deflectionMm, toleranceMm, placementOf(dimensions, x));
  if (typeof receipt === "string") return receipt;
  const { converted, json } = receipt;
  const { result, evidence } = converted;
  const { recipeSha256, sourceSha256, outputSha256, surfaceErrorMm, spans } = evidence;
  const part = { id, recipeJson: json, sha256: outputSha256, surfaceErrorMm, pose: landmarks(dimensions, x) };
  const plan = { mode: "joined", parts: [part], surfaceToleranceMm: toleranceMm };
  const report = await validateManufacturing(plan, [result]);
  if (!report.ok) throw Error(`${id}: ${report.reason}`);
  const [checked] = report.parts;
  if (checked.sha256 !== outputSha256) throw Error("Wrong placed mesh");
  return { id, recipeSha256, sourceSha256, outputSha256, surfaceErrorMm, spans,
    volumeMm3: checked.volumeMm3, data: checked.data };
}

async function denseMount(pins, solid, i) {
  const lengthMm = 20 + 2 * i;
  const receipt = await conversion(pins, "mount", solid, { ...mount, lengthMm }, 0.02, 0.02, placementOf(mount, 12));
  if (typeof receipt === "string") throw Error(`Dense mount: ${receipt}`);
  const { converted, json } = receipt;
  const { evidence: e } = converted;
  return { solid, conversion: converted, part: { id: "mount", revision: `mount-${i + 1}`,
    conversionId: e.id, recipeJson: json, sha256: e.outputSha256, surfaceErrorMm: e.surfaceErrorMm,
    pose: [[15, 10, 0], [lengthMm + 9, 10, 0], [15, 10, 6]] } };
}

export async function denseMounts(pins) {
  const solids = await run("dense-mounts");
  return Promise.all(solids.map((solid, i) => denseMount(pins, solid, i)));
}

export async function measuredMount(pins) {
  const [solid] = await run("dense-mounts");
  const start = performance.now();
  const mount = await denseMount(pins, solid, 0);
  return { mount, conversionMs: performance.now() - start };
}

export async function exerciseConversion(pins, solid) {
  const base = await convert(pins, "plinth", solid, box, 0.01, 0.001);
  if (base.volumeMm3 !== 2400) throw Error(`Plinth conversion: ${base}`);
  const sources = await run("fixtures");
  const reports = {};
  async function check(name, id, data, dimensions, setting, x) {
    const result = await convert(pins, id, data, dimensions, setting, setting, x);
    if (typeof result === "string") throw Error(`${id}: ${result}`);
    const { data: placed, ...evidence } = result;
    reports[name] = { ...evidence, bytes: Array.from(new Uint8Array(await placed.arrayBuffer())) };
  }
  for (const [name, dimensions] of [["sleeve", sleeve], ["mount", mount], ["cup", cup]]) {
    await check(`${name}Preview`, name, sources[name], dimensions, 0.18);
    await check(name, name, sources[name], dimensions, 0.02);
  }
  await check("shifted", "sleeve", sources.sleeve, sleeve, 0.02, 27);
  await check("wider", "sleeve", sources.wider, { ...sleeve, innerMm: 4 }, 0.02);
  for (const [blob, setting] of [[sources.sleeve, 0.18], [sources.premeshed, 0.02], [sources.wider, 0.02]]) {
    if (await convert(pins, "sleeve", blob, sleeve, setting, 0.02) !== "unsupported") {
      throw Error("Expected refusal of coarse, premeshed or changed source");
    }
  }
  await check("retry", "sleeve", sources.sleeve, sleeve, 0.02);
  return { plinth: base.data, reports };
}
