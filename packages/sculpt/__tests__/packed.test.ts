import { expect, test } from "bun:test";
import { createPrimitive, refineRegion, selectRegion } from "@prism3d/cad/polygon";
import { decodeMesh, inspectMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import {
  admitPackedSculpt, sculpt, sculptLimits, sculptPackedMesh, type Brush, type PackedEdit, type SculptJob, type Stroke,
} from "@prism3d/cad/sculpt";

const octahedron = createPrimitive({ kind: "octahedron", sizeMm: [8, 8, 12] });
const draw: Stroke = {
  centresMm: [[4, 0, 6]], radiusMm: 2, strength: 1, symmetry: "mirror-x", falloff: "linear",
  brush: { kind: "draw", direction: [0, 0, 1], heightMm: 1 }, detail: null,
};
const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

function job(mesh: Mesh = octahedron, strokes = [draw], weights = mesh.points.map(() => 0)) {
  const bytes = new Uint8Array(8 + 12 * mesh.points.length + 4 * mesh.indices.length);
  new Uint32Array(bytes.buffer, 0, 2).set([mesh.points.length, mesh.indices.length / 3]);
  new Float32Array(bytes.buffer, 8, 3 * mesh.points.length).set(mesh.points.flat());
  new Uint32Array(bytes.buffer, 8 + 12 * mesh.points.length).set(mesh.indices);
  const mask = new Uint8Array(new Float32Array(weights).buffer);
  const faces = Array.from({ length: mesh.indices.length / 3 }, (_, i) => i);
  return {
    version: "sculpt.v1", space: "design", units: "mm", invocation: "gesture/44", generation: 3, body: "figure",
    source: { bytes, sha256: digest(bytes), errorMm: 0 },
    mask: { format: "mask.f32le.v1", sourceSha256: digest(bytes), sha256: digest(mask), bytes: mask },
    mode: "preview", alternatives: strokes.map((stroke, ordinal) => ({ ordinal, faces, stroke })),
  } satisfies SculptJob;
}

const limits = { ...sculptLimits, maxMoveMm: 2.5 };

async function accepted(input: SculptJob) {
  const result = await sculptPackedMesh(input, limits);
  if (!result.ok) throw new Error(result.reason);
  const { candidate, ...report } = result;
  const binary = (candidate?.bytes.length ?? 0) + (candidate?.mask?.bytes.length ?? 0);
  expect(JSON.stringify(report).length + binary).toBeLessThanOrEqual(result.work.reportBytes);
  expect(result.binding).toMatchObject({
    invocation: input.invocation, generation: input.generation, body: input.body, space: "design", units: "mm",
    sourceSha256: input.source.sha256, maskSha256: input.mask.sha256,
  });
  return result;
}

test("local evaluation matches exhaustive brush semantics, the original mask and independent cold rebuilds", async () => {
  const brushes: Brush[] = [
    draw.brush, { kind: "grab", deltaMm: [1, 0, 0] }, { kind: "inflate", distanceMm: 0.2 },
    { kind: "deflate", distanceMm: 0.2 }, { kind: "smooth" }, { kind: "flatten", normal: [1, 0, 0] },
    { kind: "stamp", normal: [1, 0, 0], tangent: [0, 0, 1], depthMm: 0.1, minorRadiusMm: 1 },
    { kind: "stamp", normal: [1, 0, 0], tangent: [0, 0, 1], depthMm: -0.1, minorRadiusMm: 1 },
  ];
  const mask = [0, 1, 0.5, 0, 0, 0];
  const strokes = brushes.map((brush): Stroke => ({ ...draw, brush, centresMm: [[3.75, 0, 6]], strength: 0.5 }));
  const input = job(octahedron, strokes, mask);
  const result = await accepted(input);
  expect(result.candidate).toBeNull();
  expect(result.patches.length).toBe(8);
  const region = selectRegion(octahedron, { kind: "faces", ids: [0], grow: "connected" });
  for (const [i, patch] of result.patches.entries()) {
    const request = input.alternatives[i]!;
    const full = sculpt(octahedron, region, mask, request.stroke, { maxFaces: 8, maxMoveMm: 2.5 });
    expect(patch.request).toEqual(request);
    expect(patch.affectedFaces).toEqual(full.affected.after);
    expect(patch.positions).toEqual(full.moved.map(vertex => {
      const [x, y, z] = full.mesh.points[vertex]!;
      return { vertex, point: [Math.fround(x) + 0, Math.fround(y) + 0, Math.fround(z) + 0] as const };
    }));
    const rebuilt = await accepted({ ...input, mode: "rebuild", invocation: `cold/${i}`, alternatives: [request] });
    expect(rebuilt.patches).toEqual([patch]);
    const { bytes, sha256 } = rebuilt.candidate!;
    expect(digest(bytes)).toBe(sha256);
    expect(inspectMesh(decodeMesh(bytes, 0)).defects).toEqual([]);
    const expected = input.source.bytes.slice();
    for (const { vertex, point } of patch.positions) {
      const view = new Float32Array(expected.buffer, 8 + 12 * vertex, 3);
      point.forEach((x, j) => { if (x !== view[j]) view[j] = x; });
    }
    expect(bytes).toEqual(expected);
  }
  expect(digest(input.source.bytes)).toBe(input.source.sha256);
  expect(digest(input.mask.bytes)).toBe(input.mask.sha256);
});

test("pin selection boundaries, apply mirror ties once and refuse collapsed or reversed stars", async () => {
  const input = job();
  input.alternatives[0]!.faces = [0, 3, 4, 7];
  expect((await accepted(input)).patches[0]!.positions).toEqual([{ vertex: 2, point: [4, 0, 7] }]);
  input.alternatives[0]!.faces = [0, 3, 4];
  expect(await sculptPackedMesh(input, limits)).toEqual({ ok: false, reason: "empty" });
  const tie = job(octahedron, [{ ...draw, centresMm: [[0, 0, 12]] }]);
  expect((await accepted(tie)).patches[0]!.positions).toEqual([{ vertex: 0, point: [0, 0, 13] }]);
  const flip = job(octahedron, [{ ...draw, brush: { kind: "grab", deltaMm: [-10, 0, 0] } }]);
  expect(await sculptPackedMesh(flip, sculptLimits)).toEqual({ ok: false, reason: "surface" });
  expect(await sculptPackedMesh(flip, limits)).toEqual({ ok: false, reason: "budget" });
});

test("a locally upright fan piercing the unselected bottom is not safe", async () => {
  const box = createPrimitive({ kind: "box", sizeMm: [6, 6, 1] });
  const top = selectRegion(box, { kind: "faces", ids: [2] });
  const { mesh } = refineRegion(box, top, { kind: "subdivide" }, { maxFaces: 14, maxDeviationMm: 0 });
  const stroke: Stroke = {
    ...draw, centresMm: [mesh.points[8]!], symmetry: "none", radiusMm: 0.1, brush: { kind: "grab", deltaMm: [0, 0, -1.1] },
  };
  const input = job(mesh, [stroke]);
  input.alternatives[0]!.faces = [2, 12, 13];
  expect(await sculptPackedMesh(input, limits)).toEqual({ ok: false, reason: "surface" });
  expect(await sculptPackedMesh({ ...input, mode: "rebuild" }, limits)).toEqual({ ok: false, reason: "surface" });
  stroke.brush = { kind: "grab", deltaMm: [0, 0, -0.25] };
  expect((await accepted(input)).patches[0]!.affectedFaces).toEqual([2, 12, 13]);
});

test("validate actual float32 coordinates, not an ideal motion below the stored resolution", async () => {
  const shift = ([x, y, z]: Point): Point => [x + 500_000, y, z];
  const translated = { ...octahedron, points: octahedron.points.map(shift) };
  const grab = (x: number): Stroke => ({
    ...draw, centresMm: [[500_004, 0, 6]], symmetry: "none", brush: { kind: "grab", deltaMm: [x, 0, 0] },
  });
  expect(await sculptPackedMesh(job(translated, [grab(0.001)]), limits)).toEqual({ ok: false, reason: "empty" });
  expect(await sculptPackedMesh(job(translated, [grab(0.02)]), { ...limits, maxMoveMm: 0.025 }))
    .toEqual({ ok: false, reason: "budget" });
  expect((await accepted(job(translated, [grab(0.02)]))).patches[0]!.positions[0]!.point[0]).toBe(500_004.03125);
});

test("atomic aggregate refusal, including reply bytes and collision work, admits a fresh retry", async () => {
  const input = job(octahedron, [draw, draw]);
  const ok = await accepted(input);
  for (const key of ["bytes", "vertices", "faces", "alternatives", "selectedFaces", "candidates", "nodes", "reportBytes"] as const) {
    expect(await sculptPackedMesh(input, { ...limits, [key]: ok.work[key] - 1 }))
      .toEqual({ ok: false, reason: "limit", limit: key });
    expect(admitPackedSculpt(input, { ...limits, [key]: sculptLimits[key] + 1 }))
      .toEqual({ ok: false, reason: "limit", limit: key });
  }
  expect(await sculptPackedMesh(input, { ...limits, ...ok.work })).toMatchObject({ ok: true, patches: ok.patches, work: ok.work });
  expect(admitPackedSculpt(input, { ...limits, maxMoveMm: 0 })).toMatchObject({ ok: false, limit: "maxMoveMm" });
  expect(admitPackedSculpt({ ...input, mode: "rebuild" }, limits)).toEqual({ ok: false, reason: "invalid-job" });
  input.alternatives[1]!.ordinal = 0;
  expect(await sculptPackedMesh(input, limits)).toEqual({ ok: false, reason: "invalid-job" });
});

test("cold validation shares a single inspection budget across source and result", async () => {
  const input = { ...job(), mode: "rebuild" as const };
  const cold = await accepted(input);
  for (const key of ["projectedPairs", "candidatePairs"] as const) {
    const restricted = { ...limits, [key]: cold.work[key] - 1 };
    expect(await sculptPackedMesh(input, restricted)).toEqual({ ok: false, reason: "limit", limit: key });
  }
  expect(await sculptPackedMesh(input, { ...limits, ...cold.work })).toMatchObject({
    ok: true, candidate: cold.candidate, work: cold.work,
  });
});

test("reject mismatched masks, stale views, malformed input and ambiguous source IDs", async () => {
  const input = job();
  for (const x of [-1, Infinity, NaN, 1.01]) {
    expect(await sculptPackedMesh(job(octahedron, [draw], [0, 0, x, 0, 0, 0]), limits))
      .toEqual({ ok: false, reason: "mask" });
  }
  expect(admitPackedSculpt({ ...input, mask: { ...input.mask, bytes: input.mask.bytes.slice(1) } }, limits))
    .toEqual({ ok: false, reason: "mask" });
  expect(admitPackedSculpt({ ...input, mask: { ...input.mask, sourceSha256: "0".repeat(64) } }, limits).ok).toBe(false);
  expect(admitPackedSculpt({ ...input, generation: -1 }, limits).ok).toBe(false);
  expect(admitPackedSculpt({ ...input, source: { ...input.source, errorMm: 1 } }, limits).ok).toBe(false);
  expect(admitPackedSculpt({ ...input, alternatives: [] }, limits).ok).toBe(false);
  const wrong = { ...input, version: "sculpt.v2" } as unknown as SculptJob;
  expect(admitPackedSculpt(wrong, limits).ok).toBe(false);
  const unplaced = { ...input, source: { ...input.source, transform: [] } };
  expect(admitPackedSculpt(unplaced, limits)).toEqual({ ok: false, reason: "invalid-job" });
  const injected = { ...input, alternatives: [{ ...input.alternatives[0]!, patch: {} }] };
  expect(admitPackedSculpt(injected, limits)).toEqual({ ok: false, reason: "invalid-job" });
  const noMask = { ...input, mask: null } as unknown as SculptJob;
  expect(admitPackedSculpt(noMask, limits)).toEqual({ ok: false, reason: "mask" });
  for (const faces of [[], [0, 0], [-1], [8], [1, 0], [0.5]]) {
    input.alternatives[0]!.faces = faces;
    expect(admitPackedSculpt(input, limits)).toEqual({ ok: false, reason: "selection" });
  }
  const open = job({ ...octahedron, indices: octahedron.indices.slice(3) });
  expect(await sculptPackedMesh(open, limits)).toEqual({ ok: false, reason: "surface" });
  for (const key of ["source", "mask"] as const) {
    const altered = job();
    const pending = sculptPackedMesh(altered, limits);
    altered[key].bytes[9] = 17;
    expect(await pending).toEqual({ ok: false, reason: "source-mismatch" });
    expect(await sculptPackedMesh(altered, limits)).toEqual({ ok: false, reason: "source-mismatch" });
  }
});

test("snapshot the request before hashing and reject extra, unknown and malformed operations", async () => {
  const input = job(octahedron, [structuredClone(draw)]);
  const original = structuredClone(input.alternatives[0]);
  const pending = sculptPackedMesh(input, limits);
  input.alternatives[0]!.faces.pop();
  input.alternatives[0]!.stroke.radiusMm = 0;
  expect(await pending).toMatchObject({ ok: true, patches: [{ request: original }] });
  for (const stroke of [
    { ...draw, detail: { splitAboveMm2: 1 } },
    { ...draw, brush: { kind: "unknown" } }, { ...draw, brush: { kind: "smooth", distance: 0 } },
  ]) expect(admitPackedSculpt(job(octahedron, [stroke as Stroke]), limits)).toEqual({ ok: false, reason: "stroke" });
});

const split: PackedEdit = { ordinal: 20, faces: [0, 2], detail: { kind: "subdivide", maxDeviationMm: 1e-5 } };
const collapse: PackedEdit = {
  ordinal: 21, faces: [0, 2], detail: { kind: "simplify", centres: [6, 7], maxDeviationMm: 1e-5 },
};

test("invalid area thresholds refuse the request, not the source geometry", async () => {
  for (const splitAboveMm2 of [0, -1, Infinity, NaN, 1e14, Number.MIN_VALUE]) {
    const detail = { maxDeviationMm: 0, splitAboveMm2 };
    const stroke = job(octahedron, [{ ...draw, detail }]);
    const standalone = { ...job(), alternatives: [{ ...split, detail: { kind: "adaptive" as const, ...detail } }] };
    for (const [input, reason] of [[stroke, "stroke"], [standalone, "selection"]] as const) {
      expect(admitPackedSculpt(input, limits)).toEqual({ ok: false, reason });
      expect(await sculptPackedMesh(input, limits)).toEqual({ ok: false, reason });
    }
  }
});

async function agreement(input: SculptJob) {
  const local = await accepted(input);
  const cold = await accepted({ ...input, invocation: "rebuild", mode: "rebuild" });
  expect(local.patches).toEqual(cold.patches);
  const candidate = cold.candidate!;
  expect(digest(candidate.bytes)).toBe(candidate.sha256);
  expect(digest(candidate.mask!.bytes)).toBe(candidate.mask!.sha256);
  const mesh = decodeMesh(candidate.bytes, 0);
  expect(inspectMesh(mesh).defects).toEqual([]);
  const patch = local.patches[0]!;
  if (patch.correspondence === "identity") throw new Error("Expected a topology patch");
  expect(patch.sizeAfter.minMm).toEqual([0, 1, 2].map(axis => Math.min(...mesh.points.map(p => p[axis]!))));
  expect(patch.sizeAfter.maxMm).toEqual([0, 1, 2].map(axis => Math.max(...mesh.points.map(p => p[axis]!))));
  return { patch, candidate, mesh };
}

test("selected splits preserve the seam and reselect by lineage, not reused face slots", async () => {
  const source = job(octahedron, [draw], [1, 0, 0, 0, 0, 0]);
  const { patch, candidate, mesh } = await agreement({ ...source, alternatives: [split] });
  expect(patch.before).toEqual({ vertices: 6, faces: 8 });
  expect(patch.after).toEqual({ vertices: 8, faces: 12 });
  expect(patch.affectedFaces).toEqual([0, 2]);
  expect(patch.affectedAfter).toEqual([0, 2, 8, 9, 10, 11]);
  expect(patch.fans.map(f => [f.slot, f.centre, f.tail, f.weight])).toEqual([
    [0, 6, [8, 9], Math.fround(1 / 3)], [2, 7, [10, 11], Math.fround(1 / 3)],
  ]);
  expect(selectRegion(mesh, { kind: "faces", ids: patch.affectedAfter }).faces).toEqual(patch.affectedAfter);
  expect(mesh.points.slice(0, 6)).toEqual([...octahedron.points]);
  expect(mesh.indices.slice(9, 24)).toEqual(octahedron.indices.slice(9));
  expect(patch.deviationUpperMm).toBeLessThan(1e-5);
  const restored = await agreement({
    ...source, generation: 4, source: { bytes: candidate.bytes, sha256: candidate.sha256, errorMm: 0 },
    mask: { ...source.mask, ...candidate.mask!, sourceSha256: candidate.sha256 }, alternatives: [collapse],
  });
  expect(restored.patch.correspondence).toBe("collapse");
  expect(restored.patch.affectedFaces).toEqual(patch.affectedAfter);
  expect(restored.patch.affectedAfter).toEqual([0, 2]);
  expect(restored.candidate.bytes).toEqual(source.source.bytes);
  expect(restored.candidate.mask!.bytes).toEqual(source.mask.bytes);
});

test("adaptive stroke uses actual interpolated centre weights, not the old mask by index", async () => {
  const mesh = createPrimitive({ kind: "box", sizeMm: [6, 6, 3] });
  const source = job(mesh, [draw], [0, 0, 0, 0, 1, 0, 0, 0]);
  const stroke: Stroke = {
    ...draw, symmetry: "none", centresMm: [[1, -1, 3]], radiusMm: 0.25, detail: { splitAboveMm2: 17, maxDeviationMm: 0 },
  };
  const request = { ordinal: 1, faces: [2, 4], stroke };
  const result = await agreement({ ...source, alternatives: [request] });
  expect(result.patch.affectedAfter).toEqual([2, 12, 13]);
  expect(result.patch.positions).toEqual([]);
  expect(result.patch.fans[0]).toMatchObject({ centre: 8, point: [1, -1, Math.fround(4 - Math.fround(1 / 3))] });
  expect(result.patch.refinementUpperMm).toBe(0);
  expect(result.patch.motionUpperMm).toBeGreaterThan(0.66);
  expect(result.patch.deviationUpperMm).toBeGreaterThanOrEqual(result.mesh.points[8]![2] - 3);
  expect(result.patch.sizeAfter.maxMm[2]).toBe(result.mesh.points[8]![2]);
  const adaptive: PackedEdit = { ordinal: 2, faces: [2], detail: { kind: "adaptive", splitAboveMm2: 18, maxDeviationMm: 0 } };
  expect(await sculptPackedMesh({ ...source, alternatives: [adaptive] }, limits)).toEqual({ ok: false, reason: "empty" });
});

test("reject wrong tail lineage, external incidents, changed centre masks and excessive deviation", async () => {
  const source = job();
  const { mesh } = await agreement({ ...source, alternatives: [split] });
  const wrong: PackedEdit = {
    ordinal: 1, faces: [0, 2], detail: { kind: "simplify", centres: [7, 6], maxDeviationMm: 1 },
  };
  const detail = (body: Mesh, edit: PackedEdit, weights?: number[]) =>
    sculptPackedMesh({ ...job(body, [draw], weights), alternatives: [edit] }, limits);
  expect(await detail(mesh, wrong)).toEqual({ ok: false, reason: "lineage" });
  expect(await detail(mesh, { ...collapse, faces: [0, 1] })).toEqual({ ok: false, reason: "lineage" });
  expect(await detail(mesh, collapse, [0, 0, 0, 0, 0, 0, 1, 0])).toEqual({ ok: false, reason: "mask" });
  const off = { ...mesh, points: mesh.points.map((p, id): Point => id === 6 ? [p[0], p[1], p[2] + 0.1] : p) };
  expect(await detail(off, collapse)).toEqual({ ok: false, reason: "budget" });
  // A four-face star cannot be reduced by trusting three incident IDs.
  const invalid: PackedEdit = {
    ordinal: 1, faces: [0], detail: { kind: "simplify", centres: [5], maxDeviationMm: 1 },
  };
  expect(await detail(octahedron, invalid)).toEqual({ ok: false, reason: "lineage" });
  expect(await detail(octahedron, { ...invalid, detail: { kind: "simplify", centres: [], maxDeviationMm: 1 } }))
    .toEqual({ ok: false, reason: "lineage" });
});

test("adaptive brushes include unchanged-topology triangles incident to a moved source point", async () => {
  const input = job(octahedron, [{ ...draw, detail: { splitAboveMm2: 1e6, maxDeviationMm: 0 } }]);
  const { patch } = await agreement(input);
  expect(patch.fans).toEqual([]);
  expect(patch.positions.map(p => p.vertex)).toEqual([2, 4]);
  expect(patch.affectedFaces).toEqual(patch.affectedAfter);
  expect(patch.sizeAfter.maxMm).toEqual([4, 4, 12]);
});

test("a mixed source star and inserted centres use the same ordered neighbours on cold replay", async () => {
  const box = createPrimitive({ kind: "box", sizeMm: [6, 6, 3] });
  const source = job(box, [{
    ...draw, centresMm: [[3, 3, 3]], symmetry: "none", radiusMm: 4, strength: 0.05,
    detail: { splitAboveMm2: 17, maxDeviationMm: 0 }, brush: { kind: "smooth" },
  }]);
  const { patch } = await agreement(source);
  expect(patch.positions.some(p => p.vertex === 6)).toBe(true);
  expect(patch.fans).toHaveLength(4);
  expect(patch.affectedFaces.some(id => id >= 4)).toBe(true);
  expect(patch.motionUpperMm).toBeGreaterThan(0);
});

test("no partial fan patch on invalid detail, stroke miss or exceeded clearance of the opposite surface", async () => {
  const box = createPrimitive({ kind: "box", sizeMm: [6, 6, 1] });
  const input = job(box, [{
    ...draw, centresMm: [[1, -1, 1]], symmetry: "none", radiusMm: 0.1,
    detail: { splitAboveMm2: 1, maxDeviationMm: 0 }, brush: { kind: "grab", deltaMm: [0, 0, -1.1] },
  }]);
  input.alternatives[0]!.faces = [2];
  expect(await sculptPackedMesh(input, limits)).toEqual({ ok: false, reason: "surface" });
  input.alternatives[0]!.stroke.centresMm = [[0, 0, 30]];
  expect(await sculptPackedMesh(input, limits)).toEqual({ ok: false, reason: "empty" });
  const bad = { ...split, detail: { kind: "subdivide" as const, maxDeviationMm: -1 } };
  expect(admitPackedSculpt({ ...input, alternatives: [split, bad] }, limits).ok).toBe(false);
  expect(admitPackedSculpt({ ...input, alternatives: [bad] }, limits)).toEqual({ ok: false, reason: "budget" });
});

test("reserve worst-case growth and cumulative reply bytes before copying independent alternatives", async () => {
  const source = job();
  const input = { ...source, alternatives: [split, { ...split, ordinal: 22 }] };
  const exact = { ...limits, faces: 12, vertices: 8, bytes: source.source.bytes.length + source.mask.bytes.length + 80 };
  const admission = admitPackedSculpt(input, exact);
  if (!admission.ok) throw new Error(admission.reason);
  for (const key of ["faces", "vertices", "bytes"] as const) {
    expect(admitPackedSculpt(input, { ...exact, [key]: exact[key] - 1 })).toEqual({ ok: false, reason: "limit", limit: key });
  }
  const reportBytes = admission.work.reportBytes;
  expect(admitPackedSculpt(input, { ...exact, reportBytes: reportBytes - 1 }))
    .toEqual({ ok: false, reason: "limit", limit: "reportBytes" });
  const result = await sculptPackedMesh(input, { ...exact, reportBytes });
  if (!result.ok) throw new Error(result.reason);
  expect(result.patches.map(p => p.after.vertices)).toEqual([8, 8]);
});
