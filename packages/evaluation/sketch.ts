import { identifier, type Recipe, type Repair } from "./protocol";

type Point = readonly [id: string, x: number, y: number];
type Constraint =
  | readonly [id: string, kind: "horizontal" | "vertical", from: string, to: string]
  | readonly [id: string, kind: "dx" | "dy", from: string, to: string, parameter: string]
  | readonly [id: string, kind: "fixX" | "fixY", point: string, parameter: string];

export interface Sketch {
  readonly points: readonly Point[];
  readonly constraints: readonly Constraint[];
  readonly translation?: readonly [id: string, mode: "exact" | "project", across: number, up: number];
}

export interface SolvedSketch {
  readonly points: readonly Point[];
  readonly freedom: { readonly across: boolean; readonly up: boolean; readonly internal: number };
  readonly displacement: readonly [across: number, up: number];
  readonly maxResidualMm: number;
}

export const errorMm = 1e-7;
export const inRange = (x: unknown): x is number => typeof x === "number" && Math.abs(x) <= 10000;

function point(value: unknown): value is Point {
  return Array.isArray(value) && value.length === 3 && identifier(value[0]) && inRange(value[1]) && inRange(value[2]);
}

function constraint(value: unknown): value is Constraint {
  if (!Array.isArray(value) || !value.every(identifier)) return false;
  switch (value[1]) {
    case "dx":
    case "dy":
      return value.length === 5;
    case "horizontal":
    case "vertical":
    case "fixX":
    case "fixY":
      return value.length === 4;
    default:
      return false;
  }
}

function translation(value: unknown) {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const [id, mode, x, y] = value;
  return identifier(id) && (mode === "exact" || mode === "project") && inRange(x) && inRange(y);
}

function validSketch(value: unknown): value is Sketch {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  const points = data["points"], constraints = data["constraints"];
  if (!Array.isArray(points) || !points.length || points.length > 16 || !points.every(point)) return false;
  if (!Array.isArray(constraints) || !constraints.length || constraints.length > 64) return false;
  if (Object.hasOwn(data, "translation") && !translation(data["translation"])) return false;
  return constraints.every(constraint)
    && Object.keys(data).every(key => ["points", "constraints", "translation"].includes(key));
}

// Scalar row: coordinate[to] - coordinate[from] = value. -1 is the fixed datum.
export type Row = readonly [to: number, from: number, value: number];
function row(rule: Constraint, slots: Map<string, number>, parameters: Recipe["parameters"]): Row | undefined {
  const [, kind, first, second, name] = rule;
  const start = slots.get(first);
  if (start === undefined) return;
  if (kind === "fixX" || kind === "fixY") {
    if (!Object.hasOwn(parameters, second)) return;
    return [start + Number(kind === "fixY"), -1, parameters[second]!];
  }
  const end = slots.get(second);
  if (end === undefined || start === end) return;
  const axis = Number(kind === "horizontal" || kind === "dy");
  if (name && !Object.hasOwn(parameters, name)) return;
  return [end + axis, start + axis, name ? parameters[name]! : 0];
}

function resolve(sketch: Sketch, recipe: Recipe): Row[] | undefined {
  const slots = new Map(sketch.points.map(([id], i) => [id, i * 2]));
  const used = new Set<string>();
  const rows: Row[] = [];
  for (const rule of sketch.constraints) {
    const equation = row(rule, slots, recipe.parameters);
    if (!equation) return;
    rows.push(equation);
    if (equation[1] === -1) used.add(rule[3]);
    if (rule[4]) used.add(rule[4]);
  }
  if (used.size !== Object.keys(recipe.parameters).length) return;
  return rows;
}

function references(sketch: Sketch, recipe: Recipe): Repair | "unsupported" | undefined {
  const { id: inputId, references } = recipe.inputs[0]!;
  const ids = [...sketch.points, ...sketch.constraints].map(([id]) => id);
  if (sketch.translation) ids.push(sketch.translation[0]);
  const seen = new Set<string>();
  for (const reference of ids) {
    if (!references.includes(reference)) return "unsupported";
    if (seen.has(reference)) return { reason: "ambiguous-reference", inputId, reference };
    seen.add(reference);
  }
  const reference = references.find(id => !seen.has(id));
  return reference ? { reason: "missing-reference", inputId, reference } : undefined;
}

export interface Problem { sketch: Sketch; rows: Row[] }

export function decode(bytes: ArrayBuffer, recipe: Recipe): Problem | Repair | "unsupported" {
  let sketch: unknown;
  try {
    sketch = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return "unsupported";
  }
  if (!validSketch(sketch)) return "unsupported";
  const error = references(sketch, recipe);
  if (error) return error;
  const rows = resolve(sketch, recipe);
  return rows ? { sketch, rows } : "unsupported";
}
