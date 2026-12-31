import { dot, roundingMm, scale, triangles, type Mesh, type Point, type Triangle } from "./geometry.ts";
import { inspectFaces, type Defect } from "./inspect.ts";
import { probe } from "./probes.ts";

export interface Process {
  readonly nozzleMm?: number;
  readonly minimumGapMm?: number;
  /** Degrees from a vertical wall towards a downward-facing horizontal surface. */
  readonly maxOverhangDeg?: number;
  /** Signed up direction in design space. Bed is at the lowest mesh point. */
  readonly up?: "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z";
  /** Available spans along design X, Y, Z after accounting for orientation. */
  readonly envelopeMm?: Point;
}

type Kind = "disconnected" | "build-volume" | "thin-wall" | "fragile" | "small-gap" | "overhang";
export interface Finding {
  kind: Kind;
  basis: "measurement" | "estimate";
  severity: "notice" | "warning";
  faces: number[];
  value: number;
  unit: "components" | "mm" | "deg";
  threshold: number;
  axis?: "x" | "y" | "z";
  suggestion: string;
}

interface Unavailable {
  kind: Kind;
  reason: "missing-context" | "invalid-surface";
  needs: (keyof Process)[];
}

function positive(n: number) {
  if (!Number.isFinite(n) || n <= 0 || n > 1e6) throw new RangeError("Expected positive process dimension");
}

function checkOrientation({ maxOverhangDeg, up }: Process) {
  if (maxOverhangDeg !== undefined && !(Number.isFinite(maxOverhangDeg) && maxOverhangDeg >= 0 && maxOverhangDeg <= 90)) {
    throw new RangeError("Invalid overhang angle");
  }
  if (up !== undefined && !["+X", "-X", "+Y", "-Y", "+Z", "-Z"].includes(up)) throw new RangeError("Invalid up axis");
}

function validate({ nozzleMm, minimumGapMm, envelopeMm }: Process) {
  if (nozzleMm !== undefined) positive(nozzleMm);
  if (minimumGapMm !== undefined) positive(minimumGapMm);
  if (envelopeMm !== undefined) {
    if (!Array.isArray(envelopeMm) || envelopeMm.length !== 3) throw new RangeError("Expected xyz envelope");
    for (const value of envelopeMm) positive(value);
  }
}

function envelope(mesh: Mesh, faces: Triangle[], available: Point, findings: Finding[]) {
  for (const [i, axis] of (["x", "y", "z"] as const).entries()) {
    const values = mesh.points.map(point => point[i]!);
    const low = Math.min(...values), high = Math.max(...values);
    const threshold = available[i]!;
    if (high - low <= threshold) continue;
    const ends = faces.filter(f => f.ids.some(id => values[id] === low || values[id] === high));
    findings.push({
      kind: "build-volume", basis: "measurement", severity: "warning", axis,
      faces: ends.map(f => f.face), value: high - low, unit: "mm", threshold,
      suggestion: "Try another orientation, reduce the scale or split the part.",
    });
  }
}

function overhangs(faces: Triangle[], up: NonNullable<Process["up"]>, threshold: number, findings: Finding[]) {
  const axis = "XYZ".indexOf(up[1]!);
  const sign = up[0] === "+" ? 1 : -1;
  const height = (z: bigint) => BigInt(sign) * z;
  const heights = faces.flatMap(face => face.corners.map(point => height(point[axis]!)));
  const bed = heights.reduce((a, b) => a < b ? a : b);
  for (const face of faces) {
    if (face.corners.every(point => height(point[axis]!) === bed)) continue;
    const normal = face.normal.map(Number);
    const down = -sign * normal[axis]! / Math.hypot(...normal);
    const angle = Math.asin(Math.min(1, Math.max(-1, down))) * 180 / Math.PI;
    if (angle <= threshold) continue;
    findings.push({
      kind: "overhang", basis: "estimate", severity: "notice", faces: [face.face],
      value: angle, unit: "deg", threshold, suggestion: "Review support or rotate the part.",
    });
  }
}

function walls(face: Triangle, opposite: number, mm: number, nozzle: number, findings: Finding[]) {
  const region = { faces: [face.face, opposite], value: mm, unit: "mm" as const };
  if (mm + roundingMm < nozzle) findings.push({
    ...region, kind: "thin-wall", threshold: nozzle, basis: "estimate", severity: "warning",
    suggestion: "Increase the wall thickness or check a smaller nozzle.",
  });
  const span = Math.max(...face.edges.map(e => Math.sqrt(Number(dot(e.direction, e.direction))) / scale));
  const threshold = Math.min(2 * nozzle, span / 6);
  if (mm + roundingMm < threshold) findings.push({
    ...region, kind: "fragile", threshold, basis: "estimate", severity: "notice",
    suggestion: "Review this slender region and consider a rib or thicker section.",
  });
}

function details(faces: Triangle[], { nozzleMm, minimumGapMm }: Process, findings: Finding[],
  samples?: readonly ReturnType<typeof probe>[]) {
  for (const face of faces) {
    const { thickness, gap } = samples ? samples[face.face]! : probe(face, faces);
    if (nozzleMm && thickness) walls(face, thickness.face, thickness.mm, nozzleMm, findings);
    if (minimumGapMm && gap && gap.mm + roundingMm < minimumGapMm) findings.push({
      kind: "small-gap", basis: "estimate", severity: "warning", faces: [face.face, gap.face],
      value: gap.mm, unit: "mm", threshold: minimumGapMm, suggestion: "Review clearance between these surfaces.",
    });
  }
}

function outward(faces: Triangle[], components: number[][], defects: Defect[]) {
  return defects.every(d => d.kind === "disconnected") && components.every(group =>
    group.reduce((sum, id) => sum + dot(faces[id]!.normal, faces[id]!.corners[0]!), 0n) > 0n);
}

const context = {
  "disconnected": [], "build-volume": ["envelopeMm"], "overhang": ["up", "maxOverhangDeg"],
  "thin-wall": ["nozzleMm"], "fragile": ["nozzleMm"], "small-gap": ["minimumGapMm"],
} as const satisfies Record<Kind, readonly (keyof Process)[]>;

function skipped(assumptions: Process, sound: boolean) {
  const checks: Unavailable[] = [];
  for (const kind of Object.keys(context) as Kind[]) {
    const needs = context[kind].filter(key => assumptions[key] === undefined);
    if (!sound && kind !== "build-volume" && kind !== "disconnected") {
      checks.push({ kind, reason: "invalid-surface", needs });
    } else if (needs.length) checks.push({ kind, reason: "missing-context", needs });
  }
  return checks;
}

function disconnected(components: number[][]): Finding[] {
  if (components.length <= 1) return [];
  return components.map(faces => ({
    kind: "disconnected", basis: "measurement", severity: "notice", faces,
    value: components.length, unit: "components", threshold: 1, suggestion: "Confirm this is an intentional separate part.",
  }));
}

export function checkProcess(assumptions: Process) {
  validate(assumptions);
  checkOrientation(assumptions);
}

export function advice(revision: string, mesh: Mesh, assumptions: Process, faces: Triangle[],
  { components, defects }: ReturnType<typeof inspectFaces>, samples?: readonly ReturnType<typeof probe>[]) {
  const findings = disconnected(components);
  const unavailable = skipped(assumptions, outward(faces, components, defects));
  const available = (kind: Kind) => !unavailable.some(check => check.kind === kind);
  if (available("build-volume")) envelope(mesh, faces, assumptions.envelopeMm!, findings);
  if (available("overhang")) overhangs(faces, assumptions.up!, assumptions.maxOverhangDeg!, findings);
  if (available("thin-wall") || available("small-gap")) details(faces, assumptions, findings, samples);
  return {
    revision, assumptions: structuredClone(assumptions), unavailable, defects, sourceErrorMm: mesh.errorMm,
    findings: findings.map(f => ({ ...f, requires: [...context[f.kind]] })),
  };
}

/** Advisory only, on the supplied triangulation, not a manufacturing approval. */
export function printability(revision: string, mesh: Mesh, assumptions: Process = {}) {
  if (!revision || typeof revision !== "string") throw new RangeError("Expected revision");
  checkProcess(assumptions);
  const faces = triangles(mesh);
  return advice(revision, mesh, assumptions, faces, inspectFaces(faces, mesh.errorMm));
}
