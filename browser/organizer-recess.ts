import {
  clearance, decodeMesh, distanceToMesh, inspectMesh, sectionMesh, type Mesh, type Point,
} from "@prism3d/cad/analysis";
import { reconstructHandle, type HandlePlan, type Observation } from "@prism3d/cad/scan";

const depthMm = 1.5, floorMm = 7, bottomMm = floorMm - depthMm, reserveMm = 0.2;
const plan: HandlePlan = {
  lengthMm: 4, calibrationMm: 5, rings: 3, sectors: 8, toleranceMm: 0.05,
  minimumRadiusMm: 2, maxSamples: 48, maxFaces: 48, fill: [], capEnds: true,
};
const anchors: Observation["anchors"] = [[0, 0, 0], [0, 0, 4], [5, 0, 0]];

function rings(radius: number): Point[] {
  return [0, 2, 4].flatMap(z => Array.from({ length: 8 }, (_, i): Point =>
    [radius * Math.cos(i * Math.PI / 4), radius * Math.sin(i * Math.PI / 4), z]));
}

function views(hole = false): Observation[] {
  const samples = (radius: number) => rings(radius).filter((_, i) => !hole || i !== 8);
  const rotate = ([x, y, z]: Point): Point => [13 - y / 12.5, -7 + x / 12.5, 5 + z / 12.5];
  return [
    { id: "tool/view-a", units: "mm", scale: 1, anchors, data: samples(4.98) },
    { id: "tool/view-b", units: "cm", scale: null, anchors: [rotate(anchors[0]), rotate(anchors[1]), rotate(anchors[2])],
      data: samples(5.02).map(rotate) },
  ];
}

function pack({ points, indices }: Mesh, baseMm: number, radiusMm: number) {
  const buffer = new ArrayBuffer(8 + 12 * points.length + 4 * indices.length);
  const view = new DataView(buffer);
  view.setUint32(0, points.length, true);
  view.setUint32(4, indices.length / 3, true);
  for (const [i, [x, y, z]] of points.entries()) {
    const angle = Math.atan2(y, x);
    const onAxis = x === 0 && y === 0;
    const values = [onAxis ? 0 : radiusMm * Math.cos(angle), onAxis ? 0 : radiusMm * Math.sin(angle), z + baseMm];
    values.forEach((v, j) => view.setFloat32(8 + 12 * i + 4 * j, v, true));
  }
  indices.forEach((v, i) => view.setUint32(8 + points.length * 12 + i * 4, v, true));
  return new Uint8Array(buffer);
}

const roundUp = (radius: number) => Math.ceil(radius * 16) / 16;

export function measuredTool() {
  const data = views();
  const before = JSON.stringify(data);
  const tool = reconstructHandle(plan, data);
  const sparse = reconstructHandle(plan, views(true));
  if (!tool.ok || sparse.ok) throw Error("Unexpected tool coverage");
  const samples = tool.observations.flat();
  if (samples.length !== 48 || tool.inferredFaces.length !== 16) throw Error("Expected measured sides and inferred caps only");
  const observedRadiusMm = Math.max(...samples.map(sample => sample.radius));
  // The allowance is a fixture premise, not inferred from agreement between views.
  const gaugeRadiusMm = roundUp(observedRadiusMm + 0.03);
  const cutterRadiusMm = roundUp(gaugeRadiusMm + reserveMm / Math.cos(Math.PI / 8));
  return {
    cutter: pack(tool.mesh, bottomMm, cutterRadiusMm),
    gauge: pack(tool.mesh, bottomMm + 0.25, gaugeRadiusMm),
    report: { observedRadiusMm, gaugeRadiusMm, cutterRadiusMm, depthMm, samples: samples.length,
      residualMm: tool.uncertainty.maxResidualMm, sourceErrorMm: tool.uncertainty.sourceErrorMm,
      scale: tool.registration[1]!.scale, inferredFaces: tool.inferredFaces.length,
      sparse: sparse.reason, unchanged: JSON.stringify(data) === before },
  };
}

function line(mesh: Mesh, origin: Point, normal: Point, along: 0 | 2, across: 0 | 1) {
  const section = sectionMesh(mesh, { origin, normal });
  if (!section.complete) throw Error("Ambiguous organizer section");
  const offset = 0.125;
  return section.segments.flatMap(({ start, end }) => {
    if ((start[across] > offset) === (end[across] > offset)) return [];
    const t = (offset - start[across]) / (end[across] - start[across]);
    return [start[along] + t * (end[along] - start[along])];
  }).sort((a, b) => a - b);
}

function horizontal(mesh: Mesh, z: number) {
  return line(mesh, [0, 0, z], [0, 0, 1], 0, 1);
}

function measureBin(mesh: Mesh, columns: number) {
  const feet = horizontal(mesh, 1);
  const wall = horizontal(mesh, 14);
  const lip = horizontal(mesh, 28.5);
  const pitchMm = (feet[2]! + feet[3]! - feet[0]! - feet[1]!) / 2;
  const wallMm = wall[1]! - wall[0]!;
  const lipInsetMm = lip[1]! - wall[1]!;
  const magnetsMm = [-13, 42 * (columns - 1) + 13].flatMap(x => [-13, 55].map(y =>
    distanceToMesh([x, y, 0], mesh).distanceMm));
  return { pitchMm, wallMm, lipInsetMm, magnetsMm, unaffected: [feet, wall, lip] };
}

export function inspectRecess(stock: Uint8Array, result: Uint8Array, gauge: Uint8Array, columns: number) {
  const before = decodeMesh(stock, 0), after = decodeMesh(result, 0);
  const original = inspectMesh(before), settled = inspectMesh(after);
  if (original.volumeMm3 === null || settled.volumeMm3 === null || settled.defects.length || settled.components.length !== 1) {
    throw Error("Expected one valid bin boundary");
  }
  const floor = line(after, [0, 0.125, 0], [0, 1, 0], 2, 0);
  const fit = clearance(after, decodeMesh(gauge, 0));
  const beforeBin = measureBin(before, columns), afterBin = measureBin(after, columns);
  return { original: beforeBin, result: afterBin, floor,
    removedMm3: original.volumeMm3 - settled.volumeMm3, clearanceLowerMm: fit.distanceMm - fit.errorMm };
}
