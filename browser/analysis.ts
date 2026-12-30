import { clearance, deviation, inspectMesh, printability, sectionMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import { createPrimitive, editRegion, refineRegion, selectRegion } from "@prism3d/cad/polygon";
import { Evaluator, type Recipe } from "@prism3d/cad";
import { validateManufacturing, type ManufacturingPlan } from "@prism3d/cad/manufacturing";
import { meshFormat } from "@prism3d/cad/manifold";
import { checkInterface, type InterfacePlan } from "@prism3d/cad/protection";
import { splitKeyed } from "@prism3d/cad/attachments";
import { fitMount, reconstructHandle, type HandlePlan, type Observation, type Witness } from "@prism3d/cad/scan";

function measuredMount() {
  const ring = (observation: string, x: number, z: number): Witness[] =>
    Array.from({ length: 8 }, (_, index) => {
      const angle = index * Math.PI / 4;
      return { observation, index, point: [x + Math.cos(angle), Math.sin(angle), z] };
    });
  const hole = (name: string, x: number) => ({ name, near: ring(`${name}/top`, x, 4), far: ring(`${name}/bottom`, x, 0) });
  const fit = fitMount({
    space: "design", units: "mm", toleranceMm: 0.01, plane: ring("seat", 0, 4),
    holes: [hole("right", 4), hole("left", -4)], spacing: { fixed: "left", confirmedMm: 10 },
  });
  if (!fit.ok) throw new Error(fit.reason);
  return { original: Math.round(fit.spacingMm), proposed: fit.proposedSpacingMm, fixed: fit.sketch.find(c => c.name === "left")?.center[0] };
}

function scan() {
  const plan: HandlePlan = {
    lengthMm: 8, calibrationMm: 4, rings: 3, sectors: 4, toleranceMm: 0.1, minimumRadiusMm: 1,
    maxSamples: 12, maxFaces: 24, fill: [], capEnds: true,
  };
  const data = [0, 4, 8].flatMap(z => [[2, 0, z], [0, 2, z], [-2, 0, z], [0, -2, z]] as const);
  const observation: Observation = {
    id: "scan", units: "mm", scale: 1, anchors: [[0, 0, 0], [0, 0, 8], [4, 0, 0]],
    data: data.slice(1),
  };
  const refused = reconstructHandle(plan, [observation]);
  const complete = reconstructHandle(plan, [{ ...observation, data }]);
  return { refused: !refused.ok && refused.reason, faces: complete.ok && complete.mesh.indices.length / 3 };
}

const patch: Mesh = {
  space: "design", units: "mm", errorMm: 0,
  points: [[0, 0, 0], [2, 0, 0], [0, 2, 0]], indices: [0, 1, 2],
};

async function manufacturing() {
  const bytes = new ArrayBuffer(104);
  const view = new DataView(bytes);
  view.setUint32(0, 4, true);
  view.setUint32(4, 4, true);
  [0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4].forEach((x, i) => view.setFloat32(8 + 4 * i, x, true));
  [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3].forEach((i, j) => view.setUint32(56 + 4 * j, i, true));
  const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
  const port = { id: "mount", representation: meshFormat };
  const recipe: Recipe = {
    operation: "fixture.mount", version: 1, protocol: 1, pins, inputs: [], parameters: {},
    toleranceMm: 0.01, outputs: [port],
  };
  const operations = [{ operation: recipe.operation, version: 1, inputs: [], outputs: [meshFormat] }];
  const limits = { maxInputBytes: 1, maxOutputBytes: 104, timeoutMs: 1000 };
  const client = new Evaluator({ pins, operations }, limits, async ({ id, recipeSha256 }) =>
    ({ id, recipeSha256, ok: true, outputs: [{ ...port, data: new Blob([bytes]) }] }));
  const recipeJson = JSON.stringify(recipe);
  const result = await client.evaluate(recipeJson, []);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    x => x.toString(16).padStart(2, "0")).join("");
  const plan: ManufacturingPlan = {
    mode: "joined", surfaceToleranceMm: 0.01,
    parts: [{ id: "mount", recipeJson, sha256, pose: [[0, 0, 0], [2, 0, 0], [0, 3, 0]], surfaceErrorMm: 0 }],
  };
  const refused = await validateManufacturing({ ...plan, surfaceToleranceMm: 0.001 }, [result]);
  const report = await validateManufacturing(plan, [result]);
  if (!report.ok) throw new Error(report.reason);
  const mount = report.parts.find(part => part.id === port.id);
  return { refused: !refused.ok && refused.reason, volume: mount?.volumeMm3 };
}

function refinePatch() {
  const budget = { maxFaces: 3, maxDeviationMm: 0 };
  const face = selectRegion(patch, { kind: "faces", ids: [0] });
  const split = refineRegion(patch, face, { kind: "adaptive", splitAboveMm2: 1 }, budget);
  const centre = selectRegion(split.mesh, { kind: "vertices", ids: [3] });
  const reduced = refineRegion(split.mesh, centre, { kind: "simplify" }, budget);
  const again = selectRegion(reduced.mesh, { kind: "faces", ids: [0] });
  const uniform = refineRegion(reduced.mesh, again, { kind: "subdivide" }, budget);
  return {
    counts: [split.after.faces, reduced.after.faces, uniform.after.faces],
    lost: reduced.remap.vertices[3], bound: reduced.deviationUpperMm, restored: reduced.mesh.indices,
  };
}

function protectSeat(source: Mesh, candidate: Mesh) {
  const block = createPrimitive({ kind: "box", sizeMm: [6, 6, 2] });
  const plan: InterfacePlan = {
    anchor: { kind: "seat", name: "miniature/seat", origin: [0, 0, 0], inward: [0, 0, 1] },
    gauge: { ...block, points: block.points.map(([x, y, z]) => [x, y, z - 2.5]) },
    minClearanceMm: 0.49, maxDeviationMm: 0,
  };
  const region = selectRegion(source, { kind: "faces", ids: [0, 1] });
  const crossed = editRegion(source, region, {
    kind: "transform", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0.25],
  }, 28);
  const refused = checkInterface(plan, source, crossed.mesh);
  const remote = checkInterface(plan, source, candidate);
  if (!remote.ok) throw new Error(remote.reason);
  return {
    refused: !refused.ok && refused.reason, name: remote.name,
    gap: remote.candidate.clearance.distanceMm, deviation: remote.deviation.upperMm,
  };
}

function editTip() {
  const box = createPrimitive({ kind: "box", sizeMm: [20, 16, 4] });
  const top = selectRegion(box, { kind: "faces", ids: [2, 3] });
  const base = editRegion(box, top, { kind: "inset", distanceMm: 3 }, 20);
  const cap = selectRegion(base.mesh, { kind: "faces", ids: base.capFaces });
  const extrude = { kind: "extrude", offsetMm: [0, 0, 8] } as const;
  let refused = false;
  try {
    editRegion(base.mesh, cap, extrude, 27);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    refused = true;
  }
  const body = editRegion(base.mesh, cap, extrude, 28);
  const tip = selectRegion(body.mesh, { kind: "vertices", ids: [12] });
  const edited = editRegion(body.mesh, tip, {
    kind: "transform", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2],
  }, 28);
  return {
    protection: protectSeat(body.mesh, edited.mesh),
    source: body.mesh,
    refused, before: inspectMesh(body.mesh).volumeMm3, point: edited.mesh.points[12],
    seat: edited.mesh.points[0], oldTop: body.remap.faces[2], original: box.points.length,
  };
}

function split() {
  const mesh = createPrimitive({ kind: "box", sizeMm: [300, 40, 20] });
  const { first, second } = splitKeyed(mesh, {
    axis: { name: "seam", origin: [20, 1, 9], direction: [1, 0, 0] },
    widthMm: 8, heightMm: 4, depthMm: 6, clearanceMm: 0.2, minWallMm: 2, maxFaces: 64,
  });
  return [first, second].map(piece => inspectMesh(piece.mesh).volumeMm3);
}

// 256 independent closed tetrahedra. All X/Y bounds coincide; only Z
// separates them. Each shell contributes six candidate face pairs.
function inspectStack() {
  const points: Point[] = [], indices: number[] = [];
  for (let i = 0; i < 256; i++) {
    const z = 2 * ((i * 73) % 256);
    const start = points.length;
    points.push([0, 0, z], [1, 0, z], [0, 1, z], [0, 0, z + 1]);
    for (const id of [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]) indices.push(start + id);
  }
  const start = performance.now();
  const { components, defects, volumeMm3 } = inspectMesh({ ...patch, points, indices });
  return {
    elapsedMs: performance.now() - start, volumeMm3, shells: components.length, defects: defects.length,
    detached: defects.every(d => d.kind === "disconnected" && d.faces.length === 4),
  };
}

self.onmessage = async () => {
  const reference: Mesh = { ...patch, points: [[0, 0, 1], [2, 0, 1], [0, 2, 1]] };
  const report = inspectMesh(patch);
  const fin = createPrimitive({ kind: "box", sizeMm: [0.25, 2, 8] });
  const advice = printability("miniature", fin, { nozzleMm: 0.4 });
  const cut = sectionMesh(patch, { origin: [1, 0, 0], normal: [1, 0, 0] });
  self.postMessage({
    stack: inspectStack(),
    mount: measuredMount(),
    scan: scan(),
    wallMm: advice.findings.find(f => f.kind === "thin-wall")?.value,
    unavailable: advice.unavailable.map(check => check.kind).sort(),
    detail: refinePatch(),
    polygon: editTip(),
    volume: report.volumeMm3, defects: report.defects.map(d => d.kind),
    segments: cut.segments, distance: clearance(patch, reference).distanceMm,
    samples: deviation(patch, reference).samples.map(s => s.distanceMm),
    manufacturing: await manufacturing(),
    split: split(),
  });
};
