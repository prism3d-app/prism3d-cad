import type { Point } from "../analysis/geometry.ts";
import { identifier } from "../evaluation/protocol.ts";
import { fitMount, validWitness, type MountSelection, type Witness } from "./fit.ts";
import { cross, dot, finite } from "./registration.ts";

export type WitnessRef = Pick<Witness, "observation" | "index">;
export const maxMountWitnesses = 8192;
type MeasuredBore = Pick<MountSelection["holes"][number], "name" | "confirmedDiameterMm"> & {
  readonly near: readonly WitnessRef[];
  readonly far: readonly WitnessRef[];
};

/** A right-handed datum from three actual registered samples. */
export interface MeasuredMountSelection {
  readonly datum: {
    readonly name: string;
    readonly origin: WitnessRef;
    readonly along: WitnessRef;
    readonly across: WitnessRef;
  };
  readonly toleranceMm: number;
  readonly plane: readonly WitnessRef[];
  readonly holes: readonly [MeasuredBore, MeasuredBore];
  readonly spacing?: MountSelection["spacing"];
}

export interface MeasuredDatum {
  readonly name: string;
  readonly origin: Point;
  readonly u: Point;
  readonly v: Point;
  readonly normal: Point;
}

export class WitnessRefusal {
  constructor(readonly reason: "invalid-input" | "insufficient" | "unmeasured" | "ambiguous" | "budget", readonly region: string) {}
}

export const witnessKey = ({ observation, index }: WitnessRef) => `${observation}#${index}`;
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function normalized(p: Point, minimum: number): Point {
  const length = Math.hypot(...p);
  if (length <= minimum) throw new WitnessRefusal("insufficient", "datum");
  return [p[0] / length, p[1] / length, p[2] / length];
}

function copyWitnesses(accepted: readonly Witness[]) {
  if (!Array.isArray(accepted)) throw new WitnessRefusal("invalid-input", "observations");
  if (accepted.length > maxMountWitnesses) throw new WitnessRefusal("budget", "observations");
  const byId = new Map<string, Witness>();
  for (const row of accepted as readonly Witness[]) {
    if (!validWitness(row)) throw new WitnessRefusal("invalid-input", "observations");
    const id = witnessKey(row);
    if (byId.has(id)) throw new WitnessRefusal("ambiguous", "observations");
    // Copy values, not caller-controlled query references.
    byId.set(id, { observation: row.observation, index: row.index, point: [...row.point] });
  }
  return byId;
}

function registry(accepted: readonly Witness[]) {
  const byId = copyWitnesses(accepted);
  return (ref: WitnessRef, region: string) => {
    if (!identifier(ref?.observation) || !Number.isSafeInteger(ref.index) || ref.index < 0) {
      throw new WitnessRefusal("invalid-input", region);
    }
    const found = byId.get(witnessKey(ref));
    if (!found) throw new WitnessRefusal("unmeasured", region);
    return found;
  };
}

function frame(selection: MeasuredMountSelection, resolve: ReturnType<typeof registry>): MeasuredDatum {
  const { name, origin, along, across } = selection.datum;
  if (!identifier(name)) throw new WitnessRefusal("invalid-input", "datum");
  const base = resolve(origin, name).point;
  const minimum = 2 * selection.toleranceMm;
  const u = normalized(sub(resolve(along, name).point, base), minimum);
  const ab = sub(resolve(across, name).point, base);
  const normal = normalized(cross(u, ab), Math.max(minimum, 1e-6 * Math.hypot(...ab)));
  return { name, origin: base, u, v: cross(normal, u), normal };
}

export function toMountFrame(frame: MeasuredDatum, point: Point): Point {
  const d = sub(point, frame.origin);
  return [dot(d, frame.u), dot(d, frame.v), dot(d, frame.normal)];
}

export function fromMountFrame({ origin, u, v, normal }: MeasuredDatum, [x, y, z]: Point): Point {
  return [
    origin[0] + u[0] * x + v[0] * y + normal[0] * z,
    origin[1] + u[1] * x + v[1] * y + normal[1] * z,
    origin[2] + u[2] * x + v[2] * y + normal[2] * z,
  ];
}

function localSelection(selection: MeasuredMountSelection, datum: MeasuredDatum, resolve: ReturnType<typeof registry>): MountSelection {
  const group = (refs: readonly WitnessRef[], region: string) => {
    if (!Array.isArray(refs) || refs.length > 512) throw new WitnessRefusal("invalid-input", region);
    return refs.map(ref => {
      const row = resolve(ref, region);
      return { ...row, point: toMountFrame(datum, row.point) };
    });
  };
  const hole = ({ near, far, ...rest }: MeasuredBore) =>
    ({ ...rest, near: group(near, rest.name), far: group(far, rest.name) });
  const { plane, holes, spacing, toleranceMm } = selection;
  if (!Array.isArray(holes) || holes.length !== 2) throw new WitnessRefusal("invalid-input", "mount");
  const localPlane = group(plane, datum.name);
  const members = new Set(localPlane.map(witnessKey));
  const { origin, along, across } = selection.datum;
  if (![origin, along, across].every(ref => members.has(witnessKey(ref)))) throw new WitnessRefusal("invalid-input", datum.name);
  return { space: "design", units: "mm", toleranceMm, plane: localPlane, holes: [hole(holes[0]), hole(holes[1])],
    ...(spacing ? { spacing } : {}) };
}

function designResult(fit: Extract<ReturnType<typeof fitMount>, { ok: true }>, datum: MeasuredDatum, resolve: ReturnType<typeof registry>) {
  const { seat, fitted, sketch, ...evidence } = fit;
  const pose = (bore: { center: Point; axis: Point }) => {
    const sign = bore.axis[2];
    const axis: Point = [datum.normal[0] * sign, datum.normal[1] * sign, datum.normal[2] * sign];
    return { center: fromMountFrame(datum, bore.center), axis };
  };
  const witnesses = (rows: readonly (Witness & { distanceMm: number })[]) =>
    rows.map(row => ({ ...resolve(row, datum.name), distanceMm: row.distanceMm }));
  return {
    ...evidence, datum, seat: { name: datum.name, origin: fromMountFrame(datum, [0, 0, seat.z]), normal: datum.normal,
      samples: seat.samples.map(row => resolve(row, datum.name)), residualMm: seat.residualMm, maxResidualMm: seat.maxResidualMm },
    fitted: fitted.map(bore => ({ ...bore, ...pose(bore), residuals: witnesses(bore.residuals) })),
    sketch: sketch.map(bore => ({ ...bore, ...pose(bore), deviation: witnesses(bore.deviation) })),
  };
}

export function resolveMeasuredMount(selection: MeasuredMountSelection, accepted: readonly Witness[]) {
  try {
    if (!finite(selection.toleranceMm)) throw new WitnessRefusal("invalid-input", "mount");
    const resolve = registry(accepted);
    const datum = frame(selection, resolve);
    const fit = fitMount(localSelection(selection, datum, resolve));
    if (fit.ok) return { ...designResult(fit, datum, resolve), resolve };
    return fit.region === "plane" ? { ...fit, region: datum.name } : fit;
  } catch (error) {
    const refusal = error instanceof WitnessRefusal ? error : new WitnessRefusal("invalid-input", "mount");
    return { ok: false as const, reason: refusal.reason, region: refusal.region };
  }
}

/** Resolve only caller-retained measured witnesses; selects no inferred mesh vertices. */
export function fitMeasuredMount(selection: MeasuredMountSelection, accepted: readonly Witness[]) {
  const result = resolveMeasuredMount(selection, accepted);
  if (!result.ok) return result;
  const { resolve: _, ...fit } = result;
  return fit;
}
