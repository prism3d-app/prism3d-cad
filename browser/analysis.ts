import { clearance, deviation, inspectMesh, sectionMesh, type Mesh } from "@prism3d/cad/analysis";

const patch: Mesh = {
  space: "design", units: "mm", errorMm: 0,
  points: [[0, 0, 0], [2, 0, 0], [0, 2, 0]], indices: [0, 1, 2],
};

self.onmessage = () => {
  const reference: Mesh = { ...patch, points: [[0, 0, 1], [2, 0, 1], [0, 2, 1]] };
  const report = inspectMesh(patch);
  const cut = sectionMesh(patch, { origin: [1, 0, 0], normal: [1, 0, 0] });
  self.postMessage({
    volume: report.volumeMm3, defects: report.defects.map(d => d.kind),
    segments: cut.segments, distance: clearance(patch, reference).distanceMm,
    samples: deviation(patch, reference).samples.map(s => s.distanceMm),
  });
};
