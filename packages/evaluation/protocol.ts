/** Lowercase SHA-256 digests of the exact builds selected by the caller. */
export interface Pins {
  readonly engine: string;
  readonly adapter: string;
  readonly extension: string;
}

export interface Signature {
  readonly operation: string;
  readonly version: number;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
}

/** Resolved by the host; discovery does not load or authorize an engine. */
export interface Description {
  readonly pins: Pins;
  readonly operations: readonly Signature[];
}

export interface Port {
  readonly id: string;
  readonly representation: string;
}

type Transform = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export type Placement =
  | { readonly space: "design"; readonly units: "mm" }
  | { readonly space: "local"; readonly units: "mm" | "cm" | "in"; readonly transform: Transform };

export type Source = Port & Placement & {
  readonly sha256: string;
  readonly bytes: number;
  readonly references: readonly string[];
};

export interface Recipe {
  readonly protocol: 1;
  readonly pins: Pins;
  readonly operation: string;
  readonly version: number;
  readonly parameters: Readonly<Record<string, number>>;
  readonly toleranceMm: number;
  readonly inputs: readonly Source[];
  readonly outputs: readonly Port[];
}

export interface Invocation {
  readonly id: string;
  readonly recipeSha256: string;
}

export interface Job extends Invocation {
  readonly recipe: Recipe;
  readonly sources: readonly Blob[];
  readonly signal: AbortSignal;
}

export interface Output extends Port {
  readonly data: Blob;
}

export const failures = [
  "unsupported", "unavailable", "limit", "withdrawn", "failed",
  "invalid-mesh", "disjoint", "contact-only", "empty-result", "disconnected-result",
] as const;
export type Failure = typeof failures[number];
export type Repair = {
  readonly reason: "missing-reference" | "ambiguous-reference" | "split-reference" | "invalid-feature";
  readonly inputId: string;
  readonly reference: string;
};
export type ConstraintConflict = {
  readonly reason: "constraint-conflict";
  readonly inputId: string;
  readonly references: readonly string[];
};

export type Reply = Invocation & (
  | { ok: true; outputs: readonly Output[] }
  | { ok: false; reason: Failure }
  | ({ ok: false } & (Repair | ConstraintConflict))
);

export type Refusal = Failure | "invalid-request" | "missing-input" | "source-mismatch" | "cancelled" | "timeout" | "stale" | "invalid-result";
export type Evaluated = Output & {
  readonly space: "design";
  readonly units: "mm";
  readonly bytes: number;
  readonly sha256: string;
};
export type Result =
  | { ok: false; reason: Refusal }
  | ({ ok: false } & (Repair | ConstraintConflict))
  | { ok: true; provenance: Invocation & { recipe: Recipe; reusedFrom?: string }; outputs: readonly Evaluated[] };

const name = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const digest = /^[a-f0-9]{64}$/;

export async function sha256(bytes: BufferSource): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function identifier(value: unknown): value is string {
  return typeof value === "string" && name.test(value);
}

export function hash(value: unknown): boolean {
  return typeof value === "string" && digest.test(value);
}

// Decode only JSON values. No class instances, getters or inherited fields on the wire.
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function validPins(value: unknown): boolean {
  return fields(value, ["engine", "adapter", "extension"]) && Object.values(value).every(hash);
}

// Rows must be orthonormal and right-handed. Scaling is a modeling operation.
function rigid(m: Transform): boolean {
  const [a, b, c, , d, e, f, , g, h, i] = m;
  const close = (x: number, y: number) => Math.abs(x - y) <= 1e-9;
  return close(Math.hypot(a, b, c), 1) && close(Math.hypot(d, e, f), 1) && close(a * d + b * e + c * f, 0)
    && close(b * f - c * e, g) && close(c * d - a * f, h) && close(a * e - b * d, i);
}

/** Apply a negotiated placement once, producing right-handed design coordinates. */
export function placePointMm(placement: Placement, point: readonly [number, number, number]): [number, number, number] {
  if (placement.space === "design") return [...point];
  const scale = { mm: 1, cm: 10, in: 25.4 }[placement.units];
  const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = placement.transform;
  const [x, y, z] = point;
  return [
    scale * (a * x + b * y + c * z) + tx,
    scale * (d * x + e * y + f * z) + ty,
    scale * (g * x + h * y + i * z) + tz,
  ];
}

function placement(value: Record<string, unknown>): boolean {
  if (value["space"] === "design") return value["units"] === "mm" && !Object.hasOwn(value, "transform");
  const m = value["transform"];
  return value["space"] === "local" && typeof value["units"] === "string" && ["mm", "cm", "in"].includes(value["units"])
    && Array.isArray(m) && m.length === 12 && m.every(Number.isFinite);
}

function references(refs: unknown): boolean {
  return Array.isArray(refs) && refs.every(identifier) && new Set(refs).size === refs.length;
}

export function source(value: unknown): value is Source {
  const keys = ["id", "representation", "sha256", "bytes", "references", "space", "units"];
  if (!fields(value, keys) && !fields(value, [...keys, "transform"])) return false;
  return identifier(value["id"]) && identifier(value["representation"]) && hash(value["sha256"])
    && positiveInteger(value["bytes"])
    && references(value["references"]) && placement(value);
}

export function output(value: unknown): value is Port {
  return fields(value, ["id", "representation"]) && identifier(value["id"]) && identifier(value["representation"]);
}

export function ports<T extends { id: string }>(
  value: unknown, valid: (entry: unknown) => entry is T, minimum: number,
): value is T[] {
  return Array.isArray(value) && value.length >= minimum && value.length <= 64 && value.every(valid)
    && new Set(value.map(entry => entry.id)).size === value.length;
}

function parameters(value: unknown): boolean {
  return record(value) && Object.entries(value).every(([key, n]) => identifier(key) && Number.isFinite(n));
}

export function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function positiveInteger(value: unknown): boolean {
  return positive(value) && Number.isSafeInteger(value);
}

function validRecipe(value: unknown): value is Recipe {
  return fields(value, ["protocol", "operation", "version", "pins", "parameters", "toleranceMm", "inputs", "outputs"])
    && identifier(value["operation"]) && positiveInteger(value["version"])
    && validPins(value["pins"]) && parameters(value["parameters"]) && positive(value["toleranceMm"])
    && ports(value["inputs"], source, 0) && ports(value["outputs"], output, 1);
}

function matches(ports: readonly string[], expected: readonly string[]): boolean {
  return ports.length === expected.length && ports.every((port, index) => port === expected[index]);
}

export function signature(recipe: Recipe): Signature {
  return {
    operation: recipe.operation, version: recipe.version,
    inputs: recipe.inputs.map(p => p.representation), outputs: recipe.outputs.map(p => p.representation),
  };
}

export function supports(operations: readonly Signature[], required: Signature): boolean {
  return operations.some(op => op.operation === required.operation && op.version === required.version
    && matches(required.inputs, op.inputs) && matches(required.outputs, op.outputs));
}

export function sameBuild(a: Pins, b: Pins): boolean {
  return a.engine === b.engine && a.adapter === b.adapter && a.extension === b.extension;
}

export function parseRecipe(json: string): Recipe | Refusal {
  if (typeof json !== "string") return "invalid-request";
  if (json.length > 65536 || new TextEncoder().encode(json).length > 65536) return "limit";
  let recipe: unknown;
  try {
    recipe = JSON.parse(json);
  } catch {
    return "invalid-request";
  }
  if (!validRecipe(recipe)) return "invalid-request";
  if (recipe.protocol !== 1) return "unsupported";
  return recipe;
}

export function negotiate(json: string, provider: Description): Recipe | Refusal {
  const recipe = parseRecipe(json);
  if (typeof recipe === "string") return recipe;
  if (!sameBuild(recipe.pins, provider.pins)) return "unavailable";
  if (!supports(provider.operations, signature(recipe))) return "unsupported";
  if (!validPlacements(recipe)) return "unsupported";
  return recipe;
}

export function validPlacements(recipe: Recipe) {
  return recipe.inputs.every(s => s.space === "design" || rigid(s.transform));
}
