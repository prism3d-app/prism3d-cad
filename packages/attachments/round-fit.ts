import { roundingMm, validSurfaceError, type Mesh } from "../analysis/geometry.ts";
import { measureOpening } from "../manufacturing/opening.ts";
import { constructRound, opposite, positive } from "./feature.ts";
import { clearanceLower, readStoredFeature, socketReserveMm, storeFeature } from "./feature-storage.ts";
import type { LocalPart } from "./dense-local.ts";
import type { Attachment } from "./index.ts";
import { boundary, frame, type Axis } from "./seat.ts";

type Stored = ReturnType<typeof storeFeature>;

// A polygon circumscribing an insert has a larger corner diameter. Allow
// for that only at the corners, never as a discount on the minimum opening.
function recess(part: Stored, axis: Axis, plan: Attachment, depthMm: number) {
  const diameterMm = plan.diameterMm + 2 * plan.clearanceMm;
  const cornerMm = (diameterMm + 2 * socketReserveMm) / Math.cos(Math.PI / plan.sides);
  const toleranceMm = cornerMm - diameterMm + 3 * socketReserveMm;
  const opening = measureOpening({ ...part.mesh, errorMm: socketReserveMm }, {
    name: axis.name, mouth: axis.origin, inward: axis.direction, depthMm, diameterMm, toleranceMm,
  });
  if (!opening || Math.abs(opening.measuredDiameterMm - diameterMm) > 3 * socketReserveMm) {
    throw new RangeError("Invalid stored opening");
  }
  const depths = part.skin.points.map(frame(axis).height);
  return { diameterMm: opening.measuredDiameterMm, depthMm: Math.max(...depths) };
}

function pinFit(first: Stored, second: Stored, plan: Attachment, socket: ReturnType<typeof recess>) {
  const local = first.skin.points.map(frame(plan.axis).local);
  const depths = local.map(p => p[2]);
  const depthMm = Math.max(...depths);
  const diameterMm = 2 * Math.max(...local.map(([x, y]) => Math.hypot(x, y)));
  if (Math.min(...depths) !== 0 || Math.abs(depthMm - plan.depthMm) > socketReserveMm
    || Math.abs(diameterMm - plan.diameterMm) > socketReserveMm) throw new RangeError("Invalid stored pin");
  // Unsigned distance alone would also accept a pin surrounding a socket.
  // The entire pin must fit the measured full-depth inscribed cylinder.
  const clearanceLowerMm = Math.min(
    socket.depthMm - depthMm - roundingMm, (socket.diameterMm - diameterMm) / 2 - roundingMm,
    clearanceLower(first.skin, second.skin), clearanceLower(first.skin, second.stock),
  );
  return { first: { diameterMm, depthMm }, clearanceLowerMm };
}

function magnetFit(first: Stored, plan: Attachment, socket: ReturnType<typeof recess>) {
  const pocket = recess(first, opposite(plan.axis), plan, plan.depthMm);
  const clearanceLowerMm = (Math.min(pocket.diameterMm, socket.diameterMm) - plan.diameterMm) / 2 - roundingMm;
  return { first: pocket, clearanceLowerMm };
}

// The seat builder already confines the stocks to opposite half-spaces.
// Only the single boundary it opened may still touch the common plane.
function checkSeat(stock: Mesh, axis: Axis) {
  const rim = new Set(boundary(stock));
  const { height } = frame(axis);
  if (stock.points.some((p, i) => (height(p) === 0) !== rim.has(i))) {
    throw new RangeError("Contact outside the seat");
  }
}

function seamDepth(foot: Mesh, axis: Axis, seam: Axis) {
  const { height } = frame(axis);
  const depth = height(seam.origin);
  if (seam.direction.some((v, i) => v !== axis.direction[i]) || depth !== Math.max(...foot.points.map(height))) {
    throw new RangeError("Invalid construction frame");
  }
  return depth;
}

/** Only for a measured mount and the exact closed operand from separateFoot.
 * The seat is shared intentionally. New profiles reference the exact datum;
 * conversion uncertainty applies to the retained mount skin, not the insert. */
export function fitFoot(
  mount: Mesh, foot: Mesh, seam: Axis, plan: Attachment, conversionErrorMm: number,
  retained?: readonly [LocalPart, LocalPart],
) {
  positive(plan.clearanceMm);
  if (!validSurfaceError(conversionErrorMm)) throw new RangeError("Invalid conversion allowance");
  for (const stock of [mount, foot]) {
    if (stock.points.some(p => p.some(v => Math.abs(v) > 1024))) throw new RangeError("Local fit outside storage range");
  }
  const depth = seamDepth(foot, plan.axis, seam);
  const reserve = plan.clearanceMm + socketReserveMm;
  const [first, second] = retained ? reuseFit(retained, plan) : constructFit(mount, foot, plan, reserve);
  return checkStoredFit(first, second, plan, depth, reserve, conversionErrorMm);
}

function constructFit(mount: Mesh, foot: Mesh, plan: Attachment, reserve: number) {
  const { a, b } = constructRound(mount, foot, { ...plan, clearanceMm: reserve });
  return [storeFeature(a), storeFeature(b)] as const;
}

function reuseFit(parts: readonly [LocalPart, LocalPart], plan: Attachment) {
  return parts.map(({ bytes, stock }) => {
    if (!stock) throw new RangeError("Missing retained fit layout");
    // Two wall triangles per side and sides minus two for the end cap.
    return readStoredFeature(bytes, stock, 3 * plan.sides - 2, plan.maxFaces);
  }) as [Stored, Stored];
}

function checkStoredFit(
  first: Stored, second: Stored, plan: Attachment, depth: number, reserve: number, conversionErrorMm: number,
) {
  checkSeat(first.stock, plan.axis);
  checkSeat(second.stock, plan.axis);
  const socketDepth = plan.depthMm + (plan.kind === "pin" ? reserve + 4 * roundingMm : 0);
  const socket = recess(second, plan.axis, plan, socketDepth);
  const fit = plan.kind === "pin" ? pinFit(first, second, plan, socket) : magnetFit(first, plan, socket);
  // Every retained detail triangle lies beyond the seam. Its distance
  // to the entire socket is at least the axial separation from the floor.
  // Never count the temporary lid as a measured exterior wall.
  const footWall = Math.min(second.wallLowerMm, depth - socket.depthMm - roundingMm);
  const mountWall = first.wallLowerMm - conversionErrorMm;
  if (Math.min(footWall, mountWall) < plan.minWallMm || fit.clearanceLowerMm < plan.clearanceMm) {
    throw new RangeError("Insufficient stored fit");
  }
  return {
    mount: { bytes: first.bytes, volumeMm3: first.volumeMm3, wallLowerMm: mountWall, ...fit.first },
    foot: { bytes: second.bytes, wallLowerMm: footWall, ...socket },
    layouts: [first.layout, second.layout] as const,
    clearanceLowerMm: fit.clearanceLowerMm,
  };
}
