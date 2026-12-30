import { inspectMesh, type Mesh } from "@prism3d/cad/analysis";
import { selectRegion } from "@prism3d/cad/polygon";
import { sculpt, SculptError, type Stroke } from "@prism3d/cad/sculpt";

const stroke: Stroke = {
  centresMm: [[7 / 3, -5 / 3, 12], [-7 / 3, 5 / 3, 12]], radiusMm: 3,
  strength: 1, falloff: "smooth", symmetry: "none",
  brush: { kind: "stamp", depthMm: 1, normal: [0, 0, 1], tangent: [1, 0, 0], minorRadiusMm: 2 },
  detail: { splitAboveMm2: 36, maxDeviationMm: 0 },
};

self.onmessage = ({ data }: MessageEvent<{ mesh: Mesh; maxFaces: number }>) => {
  const { mesh, maxFaces } = data;
  const start = performance.now();
  const cap = selectRegion(mesh, { kind: "faces", ids: [2, 3] });
  const mask = mesh.points.map((_, i) => i < 4 ? 1 : 0);
  self.postMessage("started");
  try {
    const preview = sculpt(mesh, cap, mask, stroke, { maxFaces, maxMoveMm: 1 });
    self.postMessage({
      elapsedMs: performance.now() - start,
      volumeMm3: inspectMesh(preview.mesh).volumeMm3, moved: preview.moved, mask: preview.mask,
      mesh: preview.mesh,
    });
  } catch (error) {
    if (!(error instanceof SculptError)) throw error;
    self.postMessage(error.code);
  }
};
