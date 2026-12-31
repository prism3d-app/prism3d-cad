import { decodeMesh, distanceToMesh, sectionMesh, type Point } from "@prism3d/cad/analysis";
import { splitForEnvelope, type SplitPlan, type SplitSource } from "@prism3d/cad/attachments";
import { createPrimitive } from "@prism3d/cad/polygon";

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

function beam() {
  const box = createPrimitive({ kind: "box", sizeMm: [300, 40, 20] });
  const points = box.points.map(([x, y, z]) => x > 0 ? [x, y * 0.8 + 1, z * 0.75] : [x, y, z]);
  const buffer = new ArrayBuffer(8 + 12 * points.length + 4 * box.indices.length);
  new Uint32Array(buffer, 0, 2).set([points.length, box.indices.length / 3]);
  new Float32Array(buffer, 8, points.length * 3).set(points.flat());
  new Uint32Array(buffer, 8 + 12 * points.length).set(box.indices);
  return new Uint8Array(buffer);
}

async function run(x: number, envelopeMm: Point, clearanceMm: number) {
  const bytes = beam();
  const binding = {
    bodyId: "beam", revision: "v2", sha256: await digest(bytes),
    axis: { name: "seat", origin: [x, 1, 9], direction: [1, 0, 0] },
    negativeId: "left", positiveId: "right",
  } as const;
  const source: SplitSource = { ...binding, bytes, errorMm: 0 };
  const plan: SplitPlan = { ...binding, version: 1, widthMm: 8, heightMm: 4, depthMm: 6,
    clearanceMm, minWallMm: 2, maxFaces: 64, envelopeMm };
  self.postMessage("started");
  const result = await splitForEnvelope(source, plan);
  if (binding.sha256 !== await digest(bytes)) throw Error("Source changed");
  if (!result.ok) return result;
  const { negative, positive, clearanceLowerMm, planSha256 } = result;
  const section = sectionMesh(decodeMesh(negative.bytes, 0),
    { origin: [x + 2, 0, 0], normal: binding.axis.direction });
  if (!section.complete || !section.segments.length) throw Error("Missing key section");
  const ends = section.segments.flatMap(s => [s.start, s.end]);
  const tip = distanceToMesh([x + 6, 1, 9], decodeMesh(positive.bytes, 0));
  return {
    source: binding.sha256, planSha256, ids: [negative.id, positive.id],
    outputs: [negative.sha256, positive.sha256], clearanceLowerMm, gap: tip.distanceMm,
    width: Math.max(...ends.map(p => p[1])) - Math.min(...ends.map(p => p[1])),
    wall: positive.wallLowerMm, span: negative.bounds[0]!.spanMm,
  };
}

self.onmessage = async ({ data }) => self.postMessage(await run(data.x, data.envelope, data.clearance));
