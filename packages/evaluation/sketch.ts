import { identifier, type Recipe, type Repair } from "./protocol";
import { indexLines, Kind, lineRow, type Line, type Relation, type Row, type Segment } from "./line";

type Point = readonly [id: string, x: number, y: number];
type Constraint =
  | Relation
  | readonly [id: string, kind: "horizontal" | "vertical", from: string, to: string]
  | readonly [id: string, kind: "dx" | "dy", from: string, to: string, parameter: string]
  | readonly [id: string, kind: "fixX" | "fixY", point: string, parameter: string];

export interface Sketch {
  readonly points: readonly Point[];
  readonly lines?: readonly Line[];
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

const arity: Record<Constraint[1], number> = {
  horizontal: 4, vertical: 4, fixX: 4, fixY: 4, dx: 5, dy: 5,
  length: 4, direction: 4, parallel: 4, perpendicular: 4, equal: 4, angle: 5, gap: 5,
};

function constraint(value: unknown): value is Constraint {
  if (!Array.isArray(value) || !value.every(identifier)) return false;
  const kind = value[1] as Constraint[1];
  return Object.hasOwn(arity, kind) && value.length === arity[kind];
}

function line(value: unknown): value is Line {
  return Array.isArray(value) && value.length === 3 && value.every(identifier);
}

function translation(value: unknown) {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const [id, mode, x, y] = value;
  return identifier(id) && (mode === "exact" || mode === "project") && inRange(x) && inRange(y);
}

function boundedList(value: unknown, limit: number, valid: (entry: unknown) => boolean) {
  return Array.isArray(value) && value.length > 0 && value.length <= limit && value.every(valid);
}

function optionalFields(data: Record<string, unknown>) {
  if (Object.hasOwn(data, "lines") && !boundedList(data["lines"], 16, line)) return false;
  if (Object.hasOwn(data, "translation") && !translation(data["translation"])) return false;
  return Object.keys(data).every(key => ["points", "lines", "constraints", "translation"].includes(key));
}

function validSketch(value: unknown): value is Sketch {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return boundedList(data["points"], 16, point) && boundedList(data["constraints"], 64, constraint)
    && optionalFields(data);
}

// Scalar row: coordinate[to] - coordinate[from] = value. -1 is the fixed datum.
function scalar(rule: Constraint, slots: Map<string, number>, value: number): Row | undefined {
  const [, kind, first, second] = rule;
  const start = slots.get(first);
  if (start === undefined) return;
  if (kind === "fixX" || kind === "fixY") {
    return [Kind.Scalar, start + Number(kind === "fixY"), -1, 0, 0, value];
  }
  const end = slots.get(second);
  if (end === undefined || start === end) return;
  const axis = Number(kind === "horizontal" || kind === "dy");
  return [Kind.Scalar, end + axis, start + axis, 0, 0, value];
}

function parameter(rule: Constraint) {
  return ["fixX", "fixY", "length", "direction"].includes(rule[1]) ? rule[3] : rule[4];
}

interface Geometry {
  slots: Map<string, number>;
  lines: Map<string, Segment>;
  xy: number[];
}

function row(rule: Constraint, geometry: Geometry, value: number) {
  if (["horizontal", "vertical", "fixX", "fixY", "dx", "dy"].includes(rule[1])) {
    return scalar(rule, geometry.slots, value);
  }
  return lineRow(rule as Relation, geometry.lines, geometry.xy, value);
}

function bindParameter(rule: Constraint, recipe: Recipe, used: Map<string, string>) {
  const name = parameter(rule);
  if (!name) return 0;
  if (!Object.hasOwn(recipe.parameters, name)) return;
  const unit = rule[1] === "direction" || rule[1] === "angle" ? "degrees" : "mm";
  if (used.has(name) && used.get(name) !== unit) return;
  used.set(name, unit);
  return recipe.parameters[name];
}

function resolve(sketch: Sketch, recipe: Recipe, geometry: Geometry): Row[] | undefined {
  const used = new Map<string, string>();
  const rows: Row[] = [];
  for (const rule of sketch.constraints) {
    const value = bindParameter(rule, recipe, used);
    if (value === undefined) return;
    const equation = row(rule, geometry, value);
    if (!equation) return;
    rows.push(equation);
  }
  if (used.size !== Object.keys(recipe.parameters).length) return;
  return rows;
}

function references(sketch: Sketch, recipe: Recipe): Repair | "unsupported" | undefined {
  const { id: inputId, references } = recipe.inputs[0]!;
  const ids = [...sketch.points, ...sketch.lines ?? [], ...sketch.constraints].map(([id]) => id);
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

export interface Problem { sketch: Sketch; rows: Row[]; xy: number[]; lines: Map<string, Segment> }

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
  const slots = new Map(sketch.points.map(([id], i) => [id, i * 2]));
  const xy = sketch.points.flatMap(([, x, y]) => [x, y]);
  const lines = indexLines(sketch.lines ?? [], slots, xy);
  if (!lines) return "unsupported";
  const rows = resolve(sketch, recipe, { slots, lines, xy });
  return rows ? { sketch, rows, xy, lines } : "unsupported";
}
