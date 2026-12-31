import { expect, test } from "bun:test";
import {
  admitInspection, decodeMesh, inspectionLimits, inspectMesh, inspectPackedMesh,
  type InspectionLimits, type Point,
} from "@prism3d/cad/analysis";

const tetra: Point[] = [[0, 0, 0], [2, 0, 0], [0, 3, 0], [0, 0, 4]];
const shell = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
const invalid = { ok: false, reason: "invalid-mesh" } as const;
const stale = { ok: false, reason: "source-mismatch" } as const;
const limit = (key: keyof InspectionLimits) => ({ ok: false, reason: "limit", limit: key } as const);
const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

function pack(points: Point[], ids: number[]) {
  const bytes = new Uint8Array(8 + 12 * points.length + 4 * ids.length);
  new Uint32Array(bytes.buffer, 0, 2).set([points.length, ids.length / 3]);
  new Float32Array(bytes.buffer, 8, points.length * 3).set(points.flat());
  new Uint32Array(bytes.buffer, 8 + 12 * points.length).set(ids);
  return bytes;
}

function inspect(bytes: Uint8Array, patch: Partial<InspectionLimits> = {}) {
  return inspectPackedMesh(bytes, 0.125, { ...inspectionLimits, ...patch }, digest(bytes));
}

test("match the entire reference report, including defect order and original face IDs", async () => {
  const folded: Point[] = [[0, 0, 0], [4, 0, 0], [0, 4, 0], [1, 1, 0], [0, 0, 1]];
  const shifted = tetra.map(([x, y, z]): Point => [x + 999_990, y, z]);
  for (const bytes of [
    pack(tetra, shell), pack(tetra, [...shell].reverse()), pack(shifted, shell),
    pack(tetra, shell.slice(3)), pack(tetra, [...shell, 0, 2, 1]),
    pack(folded, [0, 1, 4, 0, 1, 2, 1, 0, 3]),
    pack([...tetra, ...shifted], [...shell, ...shell.map(i => i + 4)]),
    pack([...tetra, [-1, 0, 0], [0, -1, 0], [0, 0, -1]], [...shell, ...shell.map(i => i ? i + 3 : 0)]),
    pack([[0, 0, 0], [0, 3, 0], [3, 0, 0], [1, 1, -1], [1, 1, 1], [5, 5, 1]], [3, 4, 5, 0, 1, 2]),
  ]) {
    const before = bytes.slice();
    const result = await inspect(bytes);
    if (!result.ok) throw new Error(result.reason);
    expect(result.report).toEqual(inspectMesh(decodeMesh(bytes, 0.125)));
    expect(result.work.diagnostics).toBe(result.report.defects.length);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(result.work.reportBytes);
    expect(bytes).toEqual(before);
  }
});

test("charge every allocation and work dimension; equality succeeds and exhaustion never returns a report", async () => {
  const bytes = pack(tetra, [...shell, 0, 2, 1]);
  const accepted = await inspect(bytes);
  if (!accepted.ok) throw new Error(accepted.reason);
  for (const name of Object.keys(inspectionLimits) as (keyof InspectionLimits)[]) {
    expect(accepted.work[name]).toBeGreaterThan(0);
    expect(await inspect(bytes, { [name]: accepted.work[name] - 1 })).toEqual(limit(name));
    expect(await inspect(bytes, { [name]: inspectionLimits[name] + 1 })).toEqual(limit(name));
    expect(await inspect(bytes, { [name]: NaN })).toEqual(limit(name));
  }
  expect(await inspect(bytes, accepted.work)).toEqual(accepted);
  expect(accepted.report.volumeMm3).toBeNull();
});

test("all six shared edges still cost one candidate each, including on retry", async () => {
  const bytes = pack(tetra, shell);
  expect(await inspect(bytes, { candidatePairs: 5 })).toEqual(limit("candidatePairs"));
  expect(await inspect(bytes, { candidatePairs: 6 })).toMatchObject({
    ok: true, work: { candidatePairs: 6 }, report: { defects: [], volumeMm3: 4 },
  });
});

test("charge a busy projection even when no boxes intersect in three dimensions", async () => {
  const points: Point[] = [];
  for (const x of [0, 2]) for (const y of [0, 2]) for (const z of [0, 2]) {
    points.push([x, y, z], [x + 1, y, z], [x, y + 1, z]);
  }
  const bytes = pack(points, points.map((_, i) => i));
  expect(await inspect(bytes, { projectedPairs: 11 })).toEqual(limit("projectedPairs"));
  expect(await inspect(bytes, { projectedPairs: 12, candidatePairs: 0 })).toMatchObject({
    ok: true, work: { projectedPairs: 12, candidatePairs: 0 },
  });
});

test("preflight rejects impossible lengths, zero counts and over-budget headers before payload allocation", () => {
  const header = new Uint8Array(8);
  const capacity = (points: number, faces: number) => {
    new Uint32Array(header.buffer).set([points, faces]);
    return admitInspection(header, 8 + 12 * (points + faces), inspectionLimits);
  };
  expect(capacity(60_000, 100_000)).toMatchObject({ ok: true, bytes: 1_920_008 });
  expect(capacity(60_001, 99_999)).toEqual(limit("vertices"));
  expect(capacity(50_002, 100_001)).toEqual(limit("faces"));
  for (const faces of [500_000, 2_000_000, 0xffffffff]) {
    expect(capacity(3, faces)).toEqual(limit("bytes"));
  }
  const bytes = pack(tetra, shell);
  expect(admitInspection(bytes, 103, inspectionLimits)).toEqual(invalid);
  expect(admitInspection(bytes, 105, inspectionLimits)).toEqual(invalid);
  expect(admitInspection(bytes.subarray(0, 9), 104, inspectionLimits)).toEqual(invalid);
  expect(admitInspection(bytes.slice(1, 7), 104, inspectionLimits)).toEqual(invalid);
  expect(admitInspection(new Uint8Array(8), 8, inspectionLimits)).toEqual(invalid);
  expect(admitInspection(bytes, 104, { ...inspectionLimits, candidatePairs: 1.5 })).toEqual(limit("candidatePairs"));
});

test("exact subarray, replacement, digest, changed bytes, detached backing and mutable policy", async () => {
  const padded = new Uint8Array(110).fill(9);
  const bytes = padded.subarray(3, -3);
  bytes.set(pack(tetra, shell));
  const expected = digest(bytes);
  expect(admitInspection(bytes.subarray(0, 8), bytes.length, inspectionLimits)).toMatchObject({ ok: true, faces: 4 });
  const limits = { ...inspectionLimits, faces: 4 };
  const pending = inspectPackedMesh(bytes, 0, limits, expected);
  limits.faces = 0;
  padded[0] = 0;
  expect(await pending).toMatchObject({ ok: true, report: { volumeMm3: 4 } });
  for (const hash of ["", "f".repeat(63), digest(padded), expected.toUpperCase()]) {
    expect(await inspectPackedMesh(bytes, 0, inspectionLimits, hash)).toEqual(stale);
  }
  const changed = inspectPackedMesh(bytes, 0, inspectionLimits, expected);
  bytes[22] = 99;
  expect(await changed).toEqual(stale);
  expect(await inspectPackedMesh(bytes.slice(), 0, inspectionLimits, expected)).toEqual(stale);
  bytes.set(pack(tetra, shell));
  const detached = inspectPackedMesh(bytes, 0, inspectionLimits, expected);
  structuredClone(padded, { transfer: [padded.buffer] });
  expect(await detached).toEqual(stale);
  expect(await inspectPackedMesh(bytes, 0, inspectionLimits, expected)).toEqual(invalid);
  const retry = pack(tetra, shell);
  expect(await inspectPackedMesh(retry, 0, inspectionLimits, expected)).toMatchObject({ ok: true });
});

test("refuse shared or resizable buffers, bad indices and invalid coordinates", async () => {
  const good = pack(tetra, shell);
  for (const backing of [new SharedArrayBuffer(104), new ArrayBuffer(104, { maxByteLength: 200 })]) {
    const bytes = new Uint8Array(backing);
    bytes.set(good);
    expect(admitInspection(bytes, 104, inspectionLimits)).toEqual(invalid);
    expect(await inspectPackedMesh(bytes, 0, inspectionLimits, digest(good))).toEqual(invalid);
  }
  for (const bytes of [
    pack(tetra, [...shell.slice(0, -1), 4]), pack(tetra, [0, 0, 1, 0, 2, 3]), pack(tetra, [0, 1, 2, 1, 2, 0]),
    pack([[NaN, 0, 0], ...tetra.slice(1)], shell), good.subarray(0, -1),
  ]) expect(await inspect(bytes)).toEqual(invalid);
  expect(await inspectPackedMesh(good, -1, inspectionLimits, digest(good))).toEqual(invalid);
  expect(await inspect(good)).toMatchObject({ ok: true });
});

test("opt-in never widens the default face envelope or stages a dense defect list", async () => {
  const ids = Array(1025).fill([0, 1, 2]).flat();
  const bytes = pack(tetra.slice(0, 3), ids);
  expect(() => decodeMesh(bytes, 0)).toThrow(RangeError);
  expect(() => inspectMesh({ space: "design", units: "mm", errorMm: 0, points: tetra.slice(0, 3), indices: ids }))
    .toThrow(RangeError);
  expect(await inspect(bytes, { diagnostics: 1 })).toEqual(limit("diagnostics"));
  expect(await inspect(bytes, { candidatePairs: 1 })).toEqual(limit("candidatePairs"));
  expect(await inspect(pack(tetra, shell), { valence: 2 })).toEqual(limit("valence"));
});

test("repeated links keep first-edge order and charge each component member once", async () => {
  const shifted = tetra.map(([x, y, z]): Point => [x + 5, y, z]);
  const bytes = pack([...tetra, ...shifted], [...shell, 0, 2, 1, ...shell.map(i => i + 4)]);
  // Face 4 repeats face 0. All three over-subscribed edges link them.
  const first = [0, 2, 4, 3, 1], second = [5, 7, 8, 6];
  expect(await inspect(bytes, { diagnosticIds: 25 })).toEqual(limit("diagnosticIds"));
  const accepted = await inspect(bytes, { diagnosticIds: 26 });
  if (!accepted.ok) throw new Error(accepted.reason);
  expect(accepted.work).toMatchObject({ adjacency: 108, valence: 4, diagnostics: 6, diagnosticIds: 26 });
  expect(accepted.report.components).toEqual([first, second]);
  expect(accepted.report.defects).toEqual([
    { kind: "non-manifold-edge", edge: [0, 2], faces: [0, 2, 4] },
    { kind: "non-manifold-edge", edge: [2, 1], faces: [0, 3, 4] },
    { kind: "non-manifold-edge", edge: [1, 0], faces: [0, 1, 4] },
    { kind: "disconnected", faces: first },
    { kind: "disconnected", faces: second },
    { kind: "self-intersection", faces: [0, 4] },
  ]);
});

test("high-valence fan and long disconnected references stop without a partial pass", async () => {
  const points: Point[] = [[0, 0, 0]];
  const indices: number[] = [];
  for (let i = 0; i < 32; i++) {
    const t = i * Math.PI / 16;
    points.push([Math.cos(t), Math.sin(t), 0]);
    indices.push(0, i + 1, (i + 1) % 32 + 1);
  }
  const fan = pack(points, indices);
  expect(await inspect(fan, { valence: 31 })).toEqual(limit("valence"));
  const accepted = await inspect(fan, { valence: 32 });
  if (!accepted.ok) throw new Error(accepted.reason);
  expect(accepted.report).toEqual(inspectMesh(decodeMesh(fan, 0.125)));
  expect(accepted.work.diagnosticIds).toBe(96);
  const pair = pack([...tetra, ...tetra.map(([x, y, z]): Point => [x + 5, y, z])], [...shell, ...shell.map(i => i + 4)]);
  expect(await inspect(pair, { diagnosticIds: 7 })).toEqual(limit("diagnosticIds"));
  expect(await inspect(pair, { diagnosticIds: 8 })).toMatchObject({ ok: true, work: { diagnostics: 2 } });
});
