import { clearance, inspectMesh, type Mesh } from "../analysis/index.ts";
import type { Triangle } from "../analysis/geometry.ts";
import { measureOpening } from "../manufacturing/opening.ts";
import { validFrame, validOpening } from "../manufacturing/plan.ts";
import type { Opening, OpeningCheck } from "../manufacturing/contract.ts";
import { displacement, patch } from "./patch.ts";
import { frame, resolve, type Seat } from "./seat.ts";

export interface InterfacePlan {
  readonly anchor: ({ kind: "seat" } & Seat) | ({ kind: "pocket" } & Opening);
  readonly gauge: Mesh;
  readonly minClearanceMm: number;
  readonly maxDeviationMm: number;
}

interface Evidence {
  opening: OpeningCheck | null;
  clearance: ReturnType<typeof clearance>;
  faces: number[];
  mask: number[];
}

export type InterfaceResult =
  | { ok: false; reason: "plan" | "surface" | "anchor" | "opening" | "clearance" | "deviation" }
  | {
    ok: true;
    name: string;
    reference: Evidence;
    candidate: Evidence;
    deviation: ReturnType<typeof displacement>;
  };

function solid(mesh: Mesh) {
  try {
    return mesh.errorMm === 0 && inspectMesh(mesh).volumeMm3 !== null;
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return false;
    throw error;
  }
}

function anchor(plan: InterfacePlan): Seat | undefined {
  const { anchor, minClearanceMm, maxDeviationMm } = plan;
  if (![minClearanceMm, maxDeviationMm].every(x => Number.isFinite(x) && x >= 0 && x <= 1e6)) return;
  if (anchor.kind === "pocket" && validOpening(anchor)) {
    const axis = anchor.inward.findIndex(x => x !== 0);
    const floor = anchor.mouth[axis]! + anchor.inward[axis]! * anchor.depthMm;
    if (Math.abs(floor) > 1e6) return;
    return { name: anchor.name, origin: anchor.mouth, inward: anchor.inward };
  }
  if (anchor.kind === "seat" && validFrame(anchor.name, anchor.origin, anchor.inward)) return anchor;
  return;
}

function gaugeClearance(mesh: Mesh, seat: Seat, plan: InterfacePlan) {
  // A positive boundary gap alone also admits nested solids. Each shell
  // must have a witness strictly beyond the other one's axial extent.
  const { depth } = frame(seat);
  const gauge = plan.gauge.points.map(depth);
  if (Math.min(...gauge) >= 0 || Math.max(...gauge) >= Math.max(...mesh.points.map(depth))) return;
  const gap = clearance(mesh, plan.gauge);
  if (gap.distanceMm - gap.errorMm >= plan.minClearanceMm) return gap;
  return;
}

function evidence(mesh: Mesh, faces: Triangle[], bore: OpeningCheck | null, gap: Evidence["clearance"]): Evidence {
  const mask = mesh.points.map<number>(() => 0);
  for (const face of faces) for (const id of face.ids) mask[id] = 1;
  return {
    opening: bore && { ...bore, mouth: [...bore.mouth], inward: [...bore.inward] },
    clearance: gap, faces: faces.map(f => f.face), mask,
  };
}

function measure(mesh: Mesh, seat: Seat, plan: InterfacePlan) {
  if (!solid(mesh)) return "surface";
  const pocket = plan.anchor.kind === "pocket";
  const faces = resolve(mesh, seat, pocket ? plan.anchor.depthMm : null);
  if (!faces) return "anchor";
  const bore = pocket ? measureOpening(mesh, plan.anchor) : null;
  if (pocket && !bore) return "opening";
  const gap = gaugeClearance(mesh, seat, plan);
  if (!gap) return "clearance";
  return { evidence: evidence(mesh, faces, bore, gap), region: patch(mesh, faces) };
}

function checkedPlan(plan: InterfacePlan) {
  try {
    const seat = anchor(plan);
    return seat && solid(plan.gauge) ? seat : undefined;
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return;
    throw error;
  }
}

/** Check the trusted original and the complete proposed result, never a mask or edit log. */
export function checkInterface(plan: InterfacePlan, reference: Mesh, candidate: Mesh): InterfaceResult {
  const seat = checkedPlan(plan);
  if (!seat) return { ok: false, reason: "plan" };
  const before = measure(reference, seat, plan);
  if (typeof before === "string") return { ok: false, reason: before };
  const after = measure(candidate, seat, plan);
  if (typeof after === "string") return { ok: false, reason: after };
  const deviation = displacement(before.region, after.region);
  if (deviation.upperMm > plan.maxDeviationMm) return { ok: false, reason: "deviation" };
  return { ok: true, name: seat.name, reference: before.evidence, candidate: after.evidence, deviation };
}
