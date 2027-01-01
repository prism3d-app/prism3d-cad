import { inspectPackedMesh, inspectionLimits, type Mesh, type Point } from "@prism3d/cad/analysis";
import { denseFitLimits, type DenseFitLimits, type DenseFitPlan, type fitDense } from "@prism3d/cad/attachments";
import { encode } from "./hybrid-fixture.ts";

type Inputs = Parameters<typeof fitDense>[0];
type Result = Awaited<ReturnType<typeof fitDense>> | "cancelled";
type Run = (inputs: Inputs, plan: DenseFitPlan, limits?: DenseFitLimits, cancel?: boolean,
  reverseParts?: boolean) => Promise<Result>;
type Success = Extract<Result, { ok: true }>;

const quarterTurn = [3, 2, -1] as const;
const turn = ([x, y, z]: Point): Point => [z, y, -x];

function assembled(plan: DenseFitPlan): DenseFitPlan {
  const { seam, attachment } = plan;
  return { ...plan, invocation: "rotated-magnets", assemblyAxes: quarterTurn,
    seam: { ...seam, origin: turn(seam.origin), direction: [1, 0, 0], ring: seam.ring.map(turn) },
    attachment: { ...attachment, axis: { ...attachment.axis, origin: turn(attachment.axis.origin), direction: [1, 0, 0] } },
  };
}

function variant(plan: DenseFitPlan, invocation: string, edit: Partial<DenseFitPlan["attachment"]>) {
  return { ...plan, invocation, attachment: { ...plan.attachment, ...edit } };
}

function storedPair(result: Result) {
  if (result === "cancelled" || !result.ok) throw Error(`Rotated fit: ${JSON.stringify(result)}`);
  // Keep the full bytes but avoid serializing each octet as a Playwright value.
  return { ...result, parts: result.parts.map(part => ({ ...part, bytes: part.bytes.toBase64() })) };
}

function refusal(result: Result) {
  if (result !== "cancelled" && (result.ok || "parts" in result)) throw Error("Unexpected rotated fit output");
  return result;
}

function bytesOf(blob: Blob) {
  return blob.arrayBuffer().then(bytes => new Uint8Array(bytes));
}

async function snapshot(inputs: Inputs) {
  if (!inputs.conversion.ok) throw Error("Expected a converted mount");
  return Promise.all([inputs.figure, inputs.solid, inputs.conversion.result.outputs[0]!.data].map(bytesOf));
}

// Split one exterior foot-wall triangle into a triangular bump. Its new
// corner is either tangent to the mount outside the figure seat or inside
// the mount. The original planar seat, collar and detailed shell still exist.
async function bump(mesh: Mesh, z: number) {
  const points: Point[] = [...mesh.points, [26.25, 18, z]];
  const indices = [...mesh.indices];
  const face = indices.findIndex((v, i) => i % 3 === 0 && v === 0 && indices[i + 1] === 17 && indices[i + 2] === 16);
  if (face < 0) throw Error("Expected the original foot-wall facet");
  const q = points.length - 1;
  indices.splice(face, 3, 0, 17, q, 17, 16, q, 16, 0, q);
  const figure = encode({ ...mesh, points, indices });
  const bytes = await bytesOf(figure);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  const inspected = await inspectPackedMesh(bytes, 0, inspectionLimits, sha256);
  if (!inspected.ok || inspected.report.volumeMm3 === null) throw Error("Expected a sound bump source");
  return { figure, sha256 };
}

async function controls(run: Run, inputs: Inputs, mesh: Mesh, plan: DenseFitPlan, pin: DenseFitPlan, result: Success) {
  const touch = await bump(mesh, 6);
  const obstruct = await bump(mesh, 5.875);
  const changed = ({ figure, sha256 }: typeof touch, invocation: string) =>
    run({ ...inputs, figure }, { ...plan, invocation, figure: { ...plan.figure, sha256, revision: invocation } });
  const { source, restored } = result.work;
  return {
    reflected: refusal(await run(inputs, { ...plan, assemblyAxes: [3, 2, 1] })),
    unplaced: refusal(await run(inputs, { ...plan, assemblyAxes: [1, 2, 3] })),
    insufficientFit: refusal(await run(inputs, variant(plan, "large-insert", { diameterMm: 6.5 }))),
    insufficientEndWall: refusal(await run(inputs, variant(pin, "long-pin", { depthMm: 3 }))),
    contact: refusal(await changed(touch, "off-seat-contact")),
    obstruction: refusal(await changed(obstruct, "off-seat-obstruction")),
    overLocal: refusal(await run(inputs, variant(plan, "over-local", { maxFaces: 1025 }))),
    shortAggregate: refusal(await run(inputs, plan, {
      ...denseFitLimits, projectedPairs: source.projectedPairs + restored.projectedPairs - 1,
    })),
    cancelled: refusal(await run(inputs, pin, denseFitLimits, true)),
  };
}

export async function rotatedFit(run: Run, inputs: Inputs, mesh: Mesh, request: DenseFitPlan) {
  const before = await snapshot(inputs);
  const magnets = assembled(request);
  const pin = variant(magnets, "rotated-pin", { kind: "pin" });
  const insertEdit = variant(magnets, "wider-insert", { diameterMm: 4.5 });
  const fitEdit = variant(magnets, "wider-allowance", { clearanceMm: 0.25 });
  const baseline = await run(inputs, magnets);
  if (baseline === "cancelled" || !baseline.ok) throw Error(`Rotated magnets: ${JSON.stringify(baseline)}`);
  const firstPin = storedPair(await run(inputs, pin));
  const refused = await controls(run, inputs, mesh, magnets, pin, baseline);
  // Reverse both the named source declarations and the returned enumeration.
  // Pin recovery also starts a fresh worker after cancellation.
  const reordered = { conversion: inputs.conversion, solid: inputs.solid, figure: inputs.figure };
  const redeclare = ({ figure, mount, ...rest }: DenseFitPlan) => ({ mount, figure, ...rest });
  const reversedMagnets = storedPair(await run(reordered, redeclare(magnets), denseFitLimits, false, true));
  const retry = storedPair(await run(reordered, redeclare(pin), denseFitLimits, false, true));
  const larger = storedPair(await run(inputs, insertEdit));
  const looser = storedPair(await run(inputs, fitEdit));
  const after = await snapshot(inputs);
  before.forEach((bytes, i) => {
    if (after[i]!.length !== bytes.length || !bytes.every((byte, j) => byte === after[i]![j])) {
      throw Error("Source bytes changed during fit or recovery");
    }
  });
  return { plans: { magnets, pin, insertEdit, fitEdit }, refused, magnets: storedPair(baseline), pin: firstPin,
    reversedMagnets, retry, insertEdit: larger, fitEdit: looser, inputsPreserved: true,
    convertedMount: { sha256: request.mount.sha256, bytes: before[2]!.toBase64() } };
}

export { assembled };
