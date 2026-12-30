import {
  fields, identifier, output, ports, positive, positiveInteger, record, sha256, type Port,
} from "../evaluation/protocol";

/** Lengths in mm, angles in degrees. Count bounds are nonnegative safe integers. */
export type Parameter =
  | { readonly id: string; readonly kind: "toggle"; readonly default: boolean }
  | { readonly id: string; readonly kind: "length" | "angle" | "count" | "real";
      readonly min: number; readonly max: number; readonly default: number };

export type Values = Readonly<Record<string, number | boolean>>;

/** Each independent step produces one named output. Its ID is also the edit key. */
export interface Dependency {
  readonly output: Port;
  readonly operation: string;
  readonly version: number;
  readonly inputs: readonly Port[];
  readonly toleranceMm: number;
}

export interface Step<T = number> {
  readonly outputId: string;
  readonly parameters: Readonly<Record<string, T>>;
}

export interface Declaration {
  readonly protocol: 1;
  readonly command: string;
  readonly version: number;
  readonly parameters: readonly Parameter[];
  readonly dependencies: readonly Dependency[];
  readonly expansion: "executor" | readonly Step<number | { readonly parameter: string }>[];
}

export type Discovery =
  | { ok: true; declaration: Declaration; declarationSha256: string }
  | { ok: false; reason: "unsupported" | "invalid-declaration" | "limit" };

export const overBudget = Symbol();

export function decode(text: string, budget: number): unknown {
  if (typeof text !== "string") return;
  if (text.length > budget || new TextEncoder().encode(text).length > budget) return overBudget;
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}

function numeric(kind: unknown, n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n)
    && (kind !== "count" || (Number.isSafeInteger(n) && n >= 0));
}

function numericParameter({ kind, min, max, default: initial }: Record<string, unknown>): boolean {
  return typeof kind === "string" && ["length", "angle", "count", "real"].includes(kind)
    && numeric(kind, min) && numeric(kind, max) && numeric(kind, initial) && min <= initial && initial <= max;
}

function parameter(value: unknown): value is Parameter {
  if (fields(value, ["id", "kind", "default"])) {
    return identifier(value["id"]) && value["kind"] === "toggle" && typeof value["default"] === "boolean";
  }
  if (!fields(value, ["id", "kind", "min", "max", "default"])) return false;
  return identifier(value["id"]) && numericParameter(value);
}

export function validValue(field: Parameter, value: unknown): value is number | boolean {
  if (field.kind === "toggle") return typeof value === "boolean";
  return numeric(field.kind, value) && field.min <= value && value <= field.max;
}

function dependency(value: unknown): value is Dependency {
  return fields(value, ["operation", "version", "inputs", "output", "toleranceMm"])
    && identifier(value["operation"]) && positiveInteger(value["version"]) && positive(value["toleranceMm"])
    && ports(value["inputs"], output, 0) && output(value["output"]);
}

function consistentInputs(plan: Dependency[]): boolean {
  const inputs = new Map<string, string>();
  for (const step of plan) {
    for (const { id, representation } of step.inputs) {
      if (inputs.has(id) && inputs.get(id) !== representation) return false;
      inputs.set(id, representation);
    }
  }
  return inputs.size <= 64;
}

function dependencies(value: unknown): value is Dependency[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 64 && value.every(dependency)
    && consistentInputs(value) && new Set(value.map(step => step.output.id)).size === value.length;
}

function validMap(value: unknown, controls?: readonly Parameter[]): boolean {
  if (!record(value)) return false;
  return Object.entries(value).every(([key, binding]) => identifier(key) && (
    Number.isFinite(binding) || (controls && fields(binding, ["parameter"])
      && controls.some(p => p.id === binding["parameter"]))
  ));
}

/** Every output exactly once. The executor may not supply templates or change the plan. */
export function steps(value: unknown, plan: readonly Dependency[]): value is Step[];
export function steps(value: unknown, plan: readonly Dependency[], controls: readonly Parameter[]): boolean;
export function steps(value: unknown, plan: readonly Dependency[], controls?: readonly Parameter[]): boolean {
  if (!Array.isArray(value) || value.length !== plan.length) return false;
  const remaining = new Set(plan.map(step => step.output.id));
  return value.every(step => fields(step, ["outputId", "parameters"]) && identifier(step["outputId"])
    && remaining.delete(step["outputId"]) && validMap(step["parameters"], controls));
}

function declaration(value: unknown): value is Declaration {
  if (!fields(value, ["protocol", "command", "version", "parameters", "dependencies", "expansion"])) return false;
  const { command, version, parameters, dependencies: plan, expansion } = value;
  if (!identifier(command) || !positiveInteger(version) || !ports(parameters, parameter, 0) || !dependencies(plan)) return false;
  return expansion === "executor" || steps(expansion, plan, parameters);
}

export function parse(json: string): Declaration | Extract<Discovery, { ok: false }> {
  const value = decode(json, 65536);
  if (value === overBudget) return { ok: false, reason: "limit" };
  if (!declaration(value)) return { ok: false, reason: "invalid-declaration" };
  if (value.protocol !== 1) return { ok: false, reason: "unsupported" };
  return value;
}

/** Discover data, not permission. Hash the original bytes, not a reserialization. */
export async function discover(json: string): Promise<Discovery> {
  const value = parse(json);
  if ("ok" in value) return value;
  return { ok: true, declaration: value, declarationSha256: await sha256(new TextEncoder().encode(json)) };
}
