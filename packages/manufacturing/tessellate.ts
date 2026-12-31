import { inspectMesh, type Point } from "../analysis/index.ts";
import { design, maxFaces, maxMeshBytes } from "../analysis/geometry.ts";
import { Evaluator, type Pins, type Recipe, type Result, type Source } from "../evaluation/index.ts";
import { meshFormat } from "../evaluation/manifold.ts";
import { brepFormat } from "../evaluation/occt.ts";
import { placePointMm, validPins } from "../evaluation/protocol.ts";
import { bodyLimit } from "../evaluation/solid-worker.ts";
import { expectedSolid, resolvePatches, type Patch, type TessellationKernel } from "./patches.ts";
import { measureStrips, type Group } from "./strips.ts";

const signature = { operation: "solid.tessellate", version: 1, inputs: [brepFormat], outputs: [meshFormat] };
const angularDeflection = 1;
const allowanceMm = 0.000001;
type Raw = ReturnType<TessellationKernel["meshShape"]>;

function translationOnly(source: Source) {
  if (source.space === "design") return true;
  const [a, b, c, x, d, e, f, y, g, h, i, z] = source.transform;
  return source.units === "mm" && [a, e, i].every(v => v === 1) && [b, c, d, f, g, h].every(v => v === 0)
    && Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 1000;
}

function controls(recipe: Recipe) {
  const source = recipe.inputs[0]!;
  if (source.id !== recipe.outputs[0]!.id || source.references.length || !translationOnly(source)) return;
  return expectedSolid(recipe.parameters);
}

function corners({ indices, positions }: Raw) {
  const points: Point[] = [];
  for (const id of indices) {
    const offset = 3 * id;
    if (offset + 2 >= positions.length) return;
    const p: Point = [positions[offset]!, positions[offset + 1]!, positions[offset + 2]!];
    if (!p.every(Number.isFinite)) return;
    points.push(p);
  }
  return points;
}

function contiguous(start: number, count: number, expected: number, end: number) {
  return start === expected && count > 0 && count % 3 === 0 && start + count <= end;
}

function groups({ faceGroups: ranges, faceGroupsIndexed: roles }: Raw, patches: Patch[], points: Point[]) {
  if (ranges?.length !== patches.length * 3 || roles?.length !== patches.length) return;
  if (new Set(roles).size !== patches.length) return;
  const result: Group[] = [];
  let start = 0;
  for (const [i, role] of roles.entries()) {
    // The pinned binding reports offsets in index elements, not triangles.
    // Its third field is a transient face hash, deliberately not an identity.
    const count = ranges[3 * i + 1]!, patch = patches[role];
    if (!patch || !contiguous(ranges[3 * i]!, count, start, points.length)) return;
    const span = { name: patch.name, firstTriangle: start / 3, triangles: count / 3 };
    result.push({ patch, points: points.slice(start, start + count), span });
    start += count;
  }
  return start === points.length ? result : undefined;
}

function place(source: Source, corners: Point[]) {
  const ids = new Map<string, number>();
  const points: Point[] = [];
  let placementMm = 0;
  const indices = corners.map(p => {
    // Share exact input coordinates only. A collapse during placement must
    // fail topology inspection, never weld two different input vertices.
    const key = String(p);
    const known = ids.get(key);
    if (known !== undefined) return known;
    const [x, y, z] = placePointMm(source, p);
    const stored: Point = [Math.fround(x), Math.fround(y), Math.fround(z)];
    placementMm = Math.max(placementMm, Math.hypot(x - stored[0], y - stored[1], z - stored[2]));
    const id = points.push(stored) - 1;
    ids.set(key, id);
    return id;
  });
  return { points, indices, placementMm };
}

function encode(points: Point[], indices: number[]) {
  const view = new DataView(new ArrayBuffer(8 + 12 * points.length + 4 * indices.length));
  view.setUint32(0, points.length, true);
  view.setUint32(4, indices.length / 3, true);
  points.flat().forEach((v, i) => view.setFloat32(8 + 4 * i, v, true));
  indices.forEach((v, i) => view.setUint32(8 + 12 * points.length + 4 * i, v, true));
  return new Blob([view.buffer]);
}

function measure(raw: Raw, patches: Patch[], recipe: Recipe) {
  if (raw.indices.length > maxFaces * 3 || raw.positions.length > maxFaces * 9) return "limit";
  const vertices = corners(raw);
  if (!vertices) return "invalid-mesh";
  const faces = groups(raw, patches, vertices);
  if (!faces) return "invalid-mesh";
  const strips = measureStrips(faces);
  if (!strips) return "invalid-mesh";
  const { points, indices, placementMm } = place(recipe.inputs[0]!, vertices);
  const surfaceErrorMm = strips.chordMm + strips.endpointMm + placementMm + allowanceMm;
  if (surfaceErrorMm > recipe.toleranceMm) return "unsupported";
  const inspection = inspectMesh({ ...design, points, indices, errorMm: surfaceErrorMm });
  if (inspection.volumeMm3 === null) return "invalid-mesh";
  const evidence = {
    ...design, ...strips, placementMm, allowanceMm, surfaceErrorMm,
    deflectionMm: recipe.parameters["deflectionMm"]!, angularDeflection,
    spans: faces.map(f => f.span), volumeMm3: inspection.volumeMm3,
  };
  return { evidence, data: encode(points, indices) };
}

function convert(k: TessellationKernel, recipe: Recipe, source: Uint8Array) {
  const expected = controls(recipe);
  if (!expected) return "unsupported";
  const solid = k.fromBREPBinary(source);
  const patches = resolvePatches(k, solid, expected);
  if (!patches) return "unsupported";
  const linearDeflection = recipe.parameters["deflectionMm"]!;
  const mesh = k.meshShape(solid, { linearDeflection, angularDeflection, relative: false });
  try {
    return measure(mesh, patches, recipe);
  } catch {
    return "invalid-mesh";
  }
}

type Measurement = Exclude<ReturnType<typeof measure>, string>["evidence"];
type Success = Extract<Result, { ok: true }>;
export type Conversion = Exclude<Result, Success> | {
  ok: true;
  result: Success;
  evidence: Measurement & {
    id: string; recipeSha256: string; sourceSha256: string; outputSha256: string; bodyId: string;
  };
};

/** Run once inside a host-owned disposable worker with a verified OCCT binding.
 * The caller must still validate the placed bytes against the current plan. */
export async function tessellateSolid(
  kernel: TessellationKernel, pins: Pins, json: string, source: Blob, grant: AbortSignal,
): Promise<Conversion> {
  if (!validPins(pins)) return { ok: false, reason: "invalid-request" };
  let measurement: Measurement | undefined;
  const limits = { maxInputBytes: bodyLimit, maxOutputBytes: maxMeshBytes, timeoutMs: 15000 };
  const evaluator = new Evaluator({ pins, operations: [signature] }, limits, async job => {
    const { id, recipeSha256, recipe, sources } = job;
    const converted = convert(kernel, recipe, new Uint8Array(await sources[0]!.arrayBuffer()));
    if (typeof converted === "string") return { id, recipeSha256, ok: false, reason: converted };
    measurement = converted.evidence;
    return { id, recipeSha256, ok: true, outputs: [{ ...recipe.outputs[0]!, data: converted.data }] };
  }, { grant, check: recipe => controls(recipe) ? undefined : "unsupported" });
  const result = await evaluator.evaluate(json, [source]);
  if (!result.ok) return result;
  if (!measurement) return { ok: false, reason: "invalid-result" };
  const { id, recipeSha256, recipe } = result.provenance;
  const { id: bodyId, sha256: outputSha256 } = result.outputs[0]!;
  return { ok: true, result, evidence: {
    ...measurement, id, bodyId, recipeSha256, sourceSha256: recipe.inputs[0]!.sha256, outputSha256,
  } };
}
