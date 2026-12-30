import { clearance, deviation, inspectMesh, printability, sectionMesh, type Mesh } from "@prism3d/cad/analysis";
import { createPrimitive, editRegion, refineRegion, selectRegion } from "@prism3d/cad/polygon";

const patch: Mesh = {
  space: "design", units: "mm", errorMm: 0,
  points: [[0, 0, 0], [2, 0, 0], [0, 2, 0]], indices: [0, 1, 2],
};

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
    source: body.mesh,
    refused, before: inspectMesh(body.mesh).volumeMm3, point: edited.mesh.points[12],
    seat: edited.mesh.points[0], oldTop: body.remap.faces[2], original: box.points.length,
  };
}

self.onmessage = () => {
  const reference: Mesh = { ...patch, points: [[0, 0, 1], [2, 0, 1], [0, 2, 1]] };
  const report = inspectMesh(patch);
  const fin = createPrimitive({ kind: "box", sizeMm: [0.25, 2, 8] });
  const advice = printability("miniature", fin, { nozzleMm: 0.4 });
  const cut = sectionMesh(patch, { origin: [1, 0, 0], normal: [1, 0, 0] });
  self.postMessage({
    wallMm: advice.findings.find(f => f.kind === "thin-wall")?.value,
    unavailable: advice.unavailable.map(check => check.kind).sort(),
    detail: refinePatch(),
    polygon: editTip(),
    volume: report.volumeMm3, defects: report.defects.map(d => d.kind),
    segments: cut.segments, distance: clearance(patch, reference).distanceMm,
    samples: deviation(patch, reference).samples.map(s => s.distanceMm),
  });
};
