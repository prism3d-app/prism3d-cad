import { expect, test } from "bun:test";
import {
  admitPackedQuery, clearance, decodeMesh, deviation, distanceToMesh, queryLimits, queryPackedMesh, sectionMesh,
  type MeshQuery, type PackedSurface, type Plane, type Point, type QueryLimits,
} from "@prism3d/cad/analysis";
import { triangles } from "../geometry.ts";
import { probe } from "../probes.ts";
import { index } from "../spatial.ts";

function pack(points: Point[], ids = points.map((_, i) => i), errorMm = 0) {
  const bytes = new Uint8Array(8 + 12 * points.length + 4 * ids.length);
  new Uint32Array(bytes.buffer, 0, 2).set([points.length, ids.length / 3]);
  new Float32Array(bytes.buffer, 8, points.length * 3).set(points.flat());
  new Uint32Array(bytes.buffer, 8 + 12 * points.length).set(ids);
  return { bytes, errorMm, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
}

const floor = pack([[0, 0, 0], [4, 0, 0], [0, 4, 0]]);
const reference = (source: PackedSurface) => decodeMesh(source.bytes, source.errorMm);
const nearest = { kind: "nearest", point: [0, 0, 0] } as const;
const limit = (key: keyof QueryLimits) => ({ ok: false, reason: "limit", limit: key } as const);

async function accepted(source: PackedSurface, query: MeshQuery) {
  const result = await queryPackedMesh(source, query, queryLimits);
  if (!result.ok) throw new Error(JSON.stringify(result));
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(result.work.reportBytes);
  return result;
}

function interval(a: PackedSurface, b: PackedSurface) {
  const { lowerMm, upperMm, errorMm } = deviation(reference(a), reference(b));
  return { lowerMm, upperMm, errorMm };
}

async function compare(a: PackedSurface, b: PackedSurface) {
  const gap = await accepted(a, { kind: "clearance", other: b });
  expect(gap.report).toEqual({ kind: "clearance", ...clearance(reference(a), reference(b)) });
  const delta = await accepted(a, { kind: "deviation", other: b });
  expect(delta.report).toEqual({
    kind: "deviation", space: "design", units: "mm", forward: interval(a, b), reverse: interval(b, a),
  });
}

function sheets(z: number[], x = 0, errorMm = 0) {
  return pack(z.flatMap((h): Point[] => [[x, 0, h], [x + 4, 0, h], [x, 4, h]]), undefined, errorMm);
}

function leaves(tree: ReturnType<typeof index>): number[][] {
  if ("leaf" in tree) return [tree.leaf.map(face => face.face)];
  return tree.children.flatMap(leaves);
}

test("equal centres at a child split inherit parent order, not source or face ID order", () => {
  // X separates two groups. Within each group Y is longest, and all
  // Y centres coincide. The median must preserve the previous X sort.
  const xs = [3, 0, 5, 1, 4, 2, 105, 104, 103, 102, 101, 100];
  const mesh = pack(xs.flatMap((x): Point[] => [[x, 0, 0], [x + 1, 0, 0], [x, 16, 0]]));
  const faces = triangles(reference(mesh));
  const before = [...faces];
  expect(leaves(index(faces))).toEqual([[1, 3, 5], [0, 4, 2], [11, 10, 9], [8, 7, 6]]);
  expect(faces).toEqual(before);
  expect(leaves(index([faces[10]!, faces[4]!, faces[1]!]))).toEqual([[10, 4, 1]]);
});

test("exact box centres stay distinct even if their sums round to the same double", () => {
  const tiny = 2 ** -149;
  const mesh = pack([tiny, 0, -tiny, 0, tiny, -tiny].flatMap((x): Point[] =>
    [[x, 0, 0], [1, 0, 0], [1, 0.5, 0]]));
  expect(leaves(index(triangles(reference(mesh))))).toEqual([[2, 5, 1], [3, 0, 4]]);
});

test("exact ties do not depend on tree order, and a subnormal gap is not a tie", async () => {
  const stack = sheets([1, 15, -3, 17, -1, -18, -4, -9, -11], 0, 0.001);
  const subnormal = sheets([2 ** -148, 4, 5, 7, 2 ** -149, 12, 9]);
  for (const source of [stack, subnormal]) {
    await compare(floor, source);
    await compare(source, floor);
    const result = await accepted(source, nearest);
    expect(result.report).toEqual({ kind: "nearest", ...distanceToMesh(nearest.point, reference(source)) });
    expect(result.report).toMatchObject({ face: source === stack ? 0 : 4 });
  }
  expect((await accepted(stack, { kind: "clearance", other: floor })).report).toMatchObject({ faceA: 0, faceB: 0 });
  expect((await accepted(subnormal, { kind: "clearance", other: floor })).report).toMatchObject({ faceA: 4 });
  // Both distances round to 1,000,000 mm. Exact comparison must still
  // prefer the second surface, one float32 subnormal closer.
  const far = sheets([0, 2 ** -149]);
  expect((await accepted(far, { kind: "nearest", point: [0, 0, 1e6] })).report)
    .toMatchObject({ face: 1, distanceMm: 1e6 });
  expect((await accepted(sheets([1e6]), { kind: "clearance", other: far })).report)
    .toMatchObject({ faceA: 0, faceB: 1, distanceMm: 1e6 });
});

test("match exhaustive crossings, skew edge minima, translations and near ties", async () => {
  const skew = pack([[2, -2, 0.25], [2, 2, 0.25], [0, 0, 4]]);
  const edge = pack([[0, 0, 0], [4, 0, 0], [2, -1, 0]]);
  expect((await accepted(skew, { kind: "clearance", other: edge })).report).toMatchObject({ distanceMm: 0.25 });
  const cross = pack([[1, 1, -1], [1, 1, 1], [4, 0, 4]]);
  const levels = [1, 4, 3, -3, -4, 0, 2, 6];
  await compare(skew, edge);
  await compare(cross, sheets(levels));
  await compare(sheets(levels, 999_990), sheets(levels.map(x => x + 0.00001), 999_991, 0.01));
  const tilted = pack(levels.flatMap((x): Point[] => [[x, 0, 1], [2, 3, x], [1, 1, -1]]));
  await compare(tilted, sheets(levels));
  await compare(tilted, tilted);
});

test("both conservative directions contain the known patch change; a bridge cannot pass on samples", async () => {
  const lifted = sheets([0.25]);
  const changed = await accepted(floor, { kind: "deviation", other: lifted });
  if (changed.report.kind !== "deviation") throw new Error("Wrong query");
  for (const direction of [changed.report.forward, changed.report.reverse]) {
    expect(direction.lowerMm).toBeLessThanOrEqual(0.25);
    expect(direction.upperMm).toBeGreaterThanOrEqual(0.25);
    expect(direction.upperMm).toBeCloseTo(0.25, 6);
  }
  const bridge = pack([[0, 0, 0], [0, 4, 0], [0, 0, 8]]);
  const hole = sheets([0, 8, -2, -4, -8, -16]);
  const measured = await accepted(bridge, { kind: "deviation", other: hole });
  if (measured.report.kind !== "deviation") throw new Error("Wrong query");
  expect(measured.report.forward.lowerMm).toBe(0);
  expect(measured.report.forward.upperMm).toBeGreaterThanOrEqual(4);
  await compare(bridge, hole);
});

test("indexed line probes match both signs, axis-parallel rays, grazing edges and source tie order", async () => {
  const planes = [0, -1, 1, 2, -5, -3, 4, -1, 1, 3];
  const stack = pack(planes.flatMap((z, i): Point[] => i === 0 ?
    [[0, 0, z], [3, 0, z], [0, 3, z]] : [[0, 0, z], [0, 2, z], [2, 0, z]]));
  const tilted = pack(planes.flatMap((z): Point[] => [[0, 0, z], [2, 1, z + 1], [1, 3, z - 1]]));
  for (const source of [stack, tilted]) {
    const targets = triangles(reference(source));
    const result = await accepted(source, { kind: "probe", faces: targets.map(t => t.face) });
    if (result.report.kind !== "probe") throw new Error("Wrong query");
    expect(result.report.samples).toEqual(targets.map(face => {
      const { thickness, gap } = probe(face, targets);
      return { face: face.face, thickness: thickness ?? null, gap: gap ?? null };
    }));
    if (source === stack) {
      expect(result.report.samples[0]).toEqual({ face: 0, thickness: { face: 1, mm: 1 }, gap: { face: 2, mm: 1 } });
    }
  }
});

test("aggregate counts and both digest claims are checked before admission, no partial work or results", async () => {
  const other = sheets([1]);
  const query = { kind: "deviation", other } as const;
  for (const key of ["bytes", "vertices", "faces"] as const) {
    const limits = { ...queryLimits, [key]: { bytes: floor.bytes.length, vertices: 3, faces: 1 }[key] };
    expect(admitPackedQuery(floor, nearest, limits).ok).toBe(true);
    expect(admitPackedQuery(floor, query, limits)).toEqual(limit(key));
    expect(await queryPackedMesh(floor, query, limits)).toEqual(limit(key));
  }
  const probes = { kind: "probe", faces: [0] } as const;
  const ok = await accepted(floor, probes);
  for (const key of ["reportBytes", "nodes", "candidates", "probes"] as const) {
    expect(await queryPackedMesh(floor, probes, { ...queryLimits, [key]: ok.work[key] - 1 })).toEqual(limit(key));
    expect(await queryPackedMesh(floor, probes, { ...queryLimits, [key]: queryLimits[key] + 1 })).toEqual(limit(key));
  }
  const delta = await accepted(floor, query);
  expect(await queryPackedMesh(floor, query, { ...queryLimits, candidates: delta.work.candidates - 1 }))
    .toEqual(limit("candidates"));
  expect(await queryPackedMesh(floor, query, delta.work)).toEqual(delta);
  const atLimit = { ...queryLimits, reportBytes: delta.work.reportBytes };
  expect(await queryPackedMesh(floor, query, atLimit)).toEqual(delta);
  expect(await queryPackedMesh(floor, query, { ...atLimit, reportBytes: atLimit.reportBytes - 1 }))
    .toEqual(limit("reportBytes"));
});

test("nonzero offsets, shared buffers and probe-list ceilings use the same worker admission", async () => {
  const subarray = new Uint8Array(floor.bytes.length + 12).fill(0xff).subarray(7, -5);
  subarray.set(floor.bytes);
  const other = { ...floor, bytes: subarray };
  const result = await accepted(floor, { kind: "clearance", other });
  expect(result.report).toMatchObject({ faceA: 0, faceB: 0, distanceMm: 0 });
  const shared = new Uint8Array(new SharedArrayBuffer(subarray.length));
  shared.set(subarray);
  expect(await queryPackedMesh(floor, { kind: "clearance", other: { ...other, bytes: shared } }, queryLimits))
    .toEqual({ ok: false, reason: "invalid-mesh" });
  const faces = Array<number>(queryLimits.probes).fill(0);
  const probes = await accepted(floor, { kind: "probe", faces });
  expect(probes.work.probes).toBe(queryLimits.probes);
  expect(await queryPackedMesh(floor, { kind: "probe", faces: [...faces, 0] }, queryLimits)).toEqual(limit("probes"));
});

test("reject bad arguments, malformed geometry and hostile overlap, then retry", async () => {
  for (const query of [
    { kind: "nearest", point: [NaN, 0, 0] }, { kind: "unknown" },
    { kind: "probe", faces: [] }, { kind: "probe", faces: [1] }, { kind: "probe", faces: [0.01] },
  ]) expect(await queryPackedMesh(floor, query as MeshQuery, queryLimits)).toEqual({ ok: false, reason: "invalid-query" });
  const invalid = { ok: false, reason: "invalid-mesh" } as const;
  expect(await queryPackedMesh({ ...floor, errorMm: NaN }, nearest, queryLimits)).toEqual(invalid);
  expect(await queryPackedMesh(pack([[0, 0, 0], [1, 0, 0], [2, 0, 0]]), nearest, queryLimits)).toEqual(invalid);
  const crowded = sheets(Array(64).fill(0));
  expect(admitPackedQuery(floor, { kind: "clearance", other: { ...crowded, sha256: "malformed" } }, queryLimits))
    .toEqual({ ok: false, reason: "source-mismatch" });
  const query = { kind: "deviation", other: crowded } as const;
  expect(await queryPackedMesh(floor, query, { ...queryLimits, candidates: 100 })).toEqual(limit("candidates"));
  expect((await accepted(floor, query)).report).toMatchObject({ forward: { lowerMm: 0 } });
});

test("mutation, view replacement and detachment during either digest cannot change the admitted pair", async () => {
  const stale = { ok: false, reason: "source-mismatch" } as const;
  const other = sheets([1]);
  const query = { kind: "clearance", other } as const;
  const initial = await accepted(floor, query);
  const replacement = { kind: "clearance" as const, other };
  const switched = queryPackedMesh(floor, replacement, queryLimits);
  replacement.other = sheets([1]);
  expect(await switched).toEqual(stale);
  const pending = queryPackedMesh(floor, query, queryLimits);
  other.bytes = other.bytes.slice();
  expect(await pending).toEqual(stale);
  const revised = queryPackedMesh(floor, query, queryLimits);
  other.errorMm = 0.25;
  expect(await revised).toEqual(stale);
  other.errorMm = 0;
  const changed = queryPackedMesh(floor, query, queryLimits);
  other.bytes[12] = 3;
  expect(await changed).toEqual(stale);
  expect(await queryPackedMesh(floor, query, queryLimits)).toEqual(stale);
  other.bytes = sheets([1]).bytes;
  const detached = queryPackedMesh(floor, query, queryLimits);
  structuredClone(other.bytes, { transfer: [other.bytes.buffer] });
  expect(await detached).toEqual(stale);
  expect(await queryPackedMesh(floor, { ...query, other: sheets([1]) }, queryLimits)).toEqual(initial);
  const probeIds = [0];
  const limits = { ...queryLimits, probes: 1 };
  const job = queryPackedMesh(floor, { kind: "probe", faces: probeIds }, limits);
  limits.probes = 0;
  probeIds[0] = 7;
  expect(await job).toMatchObject({ ok: true, report: { samples: [{ face: 0 }] } });
});

const horizontal = (z: number): Plane => ({ origin: [0, 0, z], normal: [0, 0, -1] });
const cut = (plane: Plane) => ({ kind: "section", plane } as const);

async function compareSection(source: PackedSurface, plane: Plane) {
  const { report, work } = await accepted(source, cut(plane));
  const expected = sectionMesh(reference(source), plane);
  expect(report).toEqual({ kind: "section", ...expected });
  expect(work).toMatchObject({
    nodes: 0, candidates: work.faces, segments: expected.segments.length, ambiguousFaces: expected.ambiguousFaces.length,
  });
  return expected;
}

test("packed sections retain original IDs and order for transverse, grazing, coplanar and missed faces", async () => {
  const transverse: Point[] = [[0, 0, -1], [2, 0, 1], [0, 2, 1]];
  const coplanar: Point[] = [[0, 0, 0], [4, 0, 0], [0, 4, 0]];
  const edge: Point[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const vertex: Point[] = [[0, 0, 0], [1, 0, 1], [0, 1, -1]];
  const groups = [coplanar, transverse, edge, vertex, transverse];
  const result = await compareSection(pack(groups.flat()), horizontal(0));
  expect(result).toMatchObject({
    segments: [1, 4].map(face => ({ face, start: [1, 0, 0], end: [0, 1, 0] })),
    ambiguousFaces: [0, 2, 3], complete: false, sourceErrorMm: 1e-8,
  });
  const reordered = pack(groups.reverse().flat(), undefined, 0.001);
  expect(await compareSection(reordered, horizontal(0))).toMatchObject({
    ambiguousFaces: [1, 2, 4], sourceErrorMm: null, complete: false,
  });
  expect(await compareSection(reordered, horizontal(2))).toMatchObject({
    ambiguousFaces: [], segments: [], complete: true, sourceErrorMm: null,
  });
  await compareSection(reordered, { origin: [0, 0, 0.5], normal: [1, -2, 3] });
});

test("sections preserve thin layers and flag endpoints that round to the same point", async () => {
  const tiny = 2 ** -149;
  const translated = pack([[999_998, 0, -tiny], [1e6, 0, tiny], [999_998, 4, tiny]]);
  expect(await compareSection(translated, horizontal(0))).toMatchObject({
    complete: true, segments: [{ face: 0, start: [999_999, 0, 0], end: [999_998, 2, 0] }],
  });
  const sliver = pack([[1, 1, 0], [2, 1, 1], [1, 2, 1]]);
  expect(await compareSection(sliver, horizontal(1e-20))).toMatchObject({
    complete: false, ambiguousFaces: [0], segments: [],
  });
});

test("precharge the full face scan and both kinds of output; exact budgets succeed on retry", async () => {
  const source = pack([[0, 0, -1], [2, 0, 1], [0, 2, 1], [1, 0, 0]], [0, 1, 2, 1, 2, 3]);
  const query = cut(horizontal(0));
  const { segments, ambiguousFaces, ...base } = queryLimits;
  expect(admitPackedQuery(source, query, { ...base, candidates: 1 })).toEqual(limit("candidates"));
  expect((await queryPackedMesh(source, nearest, base)).ok).toBe(true);
  const initial = await accepted(source, query);
  expect(initial.work).toMatchObject({ candidates: 2, segments: 1, ambiguousFaces: 1, reportBytes: 1024 + 224 + 8 });
  expect(await queryPackedMesh(source, query, base)).toEqual(initial);
  for (const key of ["segments", "ambiguousFaces", "reportBytes", "candidates"] as const) {
    const limits = { ...initial.work, [key]: initial.work[key] - 1 };
    expect(await queryPackedMesh(source, query, limits)).toEqual(limit(key));
  }
  expect(await queryPackedMesh(source, query, { ...base, reportBytes: 1024 + 223 })).toEqual(limit("reportBytes"));
  expect(admitPackedQuery(source, query, { ...base, segments: segments + 1 })).toEqual(limit("segments"));
  expect(admitPackedQuery(source, query, { ...base, ambiguousFaces: ambiguousFaces + 1 })).toEqual(limit("ambiguousFaces"));
  expect(await queryPackedMesh(source, query, initial.work)).toEqual(initial);
});

test("a dense cross-section at the segment ceiling succeeds; one more hit refuses the entire report", async () => {
  const points: Point[] = [[0, 0, -1], [2, 0, 1], [0, 2, 1]];
  const ids = Array.from({ length: 3 * queryLimits.segments }, (_, i) => i % 3);
  const query = cut(horizontal(0));
  const result = await accepted(pack(points, ids), query);
  expect(result.work.segments).toBe(queryLimits.segments);
  const over = pack(points, [...ids, 0, 1, 2]);
  expect(await queryPackedMesh(over, query, queryLimits)).toEqual(limit("segments"));
});

test("reject invalid planes and stale geometry; snapshot both plane triples and budgets before hashing", async () => {
  for (const plane of [
    { origin: [1e7, 0, 0], normal: [1, 0, 0] }, { origin: [0, 0, 0], normal: [0, 0, 0] },
    { origin: [0, 0, 0], normal: [NaN, 0, 0] }, { origin: [1, 2], normal: [0, 1, 0] },
  ] as const) {
    expect(admitPackedQuery(floor, cut(plane as Plane), queryLimits)).toEqual({ ok: false, reason: "invalid-query" });
  }
  const origin: [number, number, number] = [1, 0, 0], normal: [number, number, number] = [1, 1, 0];
  const query = cut({ origin, normal });
  const limits = { ...queryLimits, segments: 1 };
  const pending = queryPackedMesh(floor, query, limits);
  origin[0] = 10;
  normal[1] = 0;
  limits.segments = 0;
  expect(await pending).toMatchObject({
    ok: true, report: { segments: [{ face: 0, start: [1, 0, 0], end: [0, 1, 0] }] },
  });
  const changed = sheets([0]);
  const stale = queryPackedMesh(changed, query, queryLimits);
  changed.bytes[8] = 1;
  expect(await stale).toEqual({ ok: false, reason: "source-mismatch" });
  const broken = pack([[1, 0, 0], [1, 0, 0], [1, 2, 0]]);
  expect(await queryPackedMesh(broken, query, queryLimits)).toEqual({ ok: false, reason: "invalid-mesh" });
});
