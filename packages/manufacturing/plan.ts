import { cross, dot, sub, vector, type Mesh, type Point } from "../analysis/geometry.ts";
import { identifier } from "../evaluation/protocol.ts";
import type { ManufacturingPlan, Opening, Part } from "./contract.ts";

function positive(x: number) {
  return Number.isFinite(x) && x > 0 && x <= 1e6;
}

export function validFrame(name: string, origin: Point, inward: Point) {
  vector(origin);
  vector(inward);
  return identifier(name) && inward.filter(x => x !== 0).length === 1 && inward.includes(1) !== inward.includes(-1);
}

export function validOpening({ name, inward, mouth, diameterMm, toleranceMm, depthMm }: Opening) {
  return validFrame(name, mouth, inward) && positive(diameterMm)
    && positive(toleranceMm) && toleranceMm < diameterMm && positive(depthMm);
}

function paired(a: Opening, b: Opening) {
  return validOpening(a) && validOpening(b) && a.name !== b.name
    && a.mouth.every((x, i) => x === b.mouth[i]) && a.inward.every((x, i) => x === -b.inward[i]!);
}

function validPart(part: Part) {
  return identifier(part.id) && typeof part.recipeJson === "string" && part.recipeJson.length <= 65536
    && typeof part.sha256 === "string" && /^[0-9a-f]{64}$/.test(part.sha256)
    && (part.surfaceErrorMm === 0 || positive(part.surfaceErrorMm));
}

function validPair(parts: Extract<ManufacturingPlan, { mode: "detachable" }>["parts"]) {
  const [a, b] = parts;
  return parts.length === 2 && validPart(a) && validPart(b) && a.id !== b.id && paired(a.opening, b.opening);
}

function validPlan(plan: ManufacturingPlan) {
  if (!positive(plan.surfaceToleranceMm) || !Array.isArray(plan.parts)) return false;
  const { parts } = plan;
  if (plan.mode === "joined") return parts.length === 1 && validPart(parts[0]) && !("opening" in parts[0]);
  return plan.mode === "detachable" && validPair(plan.parts);
}

export function snapshotPlan(plan: ManufacturingPlan) {
  try {
    if (!Array.isArray(plan.parts) || plan.parts.length > 2) return;
    const copy = structuredClone(plan);
    return validPlan(copy) ? copy : undefined;
  } catch {
    return;
  }
}

/** These are design-space landmarks in the approved float32 output, not
 * triangle indices or a transformation to apply a second time. */
export function matchesPose(mesh: Mesh, pose: Part["pose"]) {
  if (!Array.isArray(pose) || pose.length !== 3) return false;
  try {
    const [a, b, c] = pose.map(vector);
    const n = cross(sub(b!, a!), sub(c!, a!));
    const matches = (p: Point) => mesh.points.some(q => q.every((x, i) => x === p[i]));
    return dot(n, n) > 0n && pose.every(matches);
  } catch {
    return false;
  }
}
