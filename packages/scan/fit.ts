import { identifier } from "../evaluation/protocol.ts";
import { finite } from "./registration";
import { design, type Point } from "../analysis/geometry.ts";

/** A selected, registered observation, never a vertex inferred by reconstruction. */
export interface Witness {
  readonly observation: string;
  readonly index: number;
  readonly point: Point;
}

interface Region {
  readonly name: string;
  readonly near: readonly Witness[];
  readonly far: readonly Witness[];
  readonly confirmedDiameterMm?: number;
}

export interface MountSelection {
  readonly space: "design";
  readonly units: "mm";
  readonly toleranceMm: number;
  readonly plane: readonly Witness[];
  readonly holes: readonly [Region, Region];
  /** The named fixed centre stays put. Move the other along the measured baseline. */
  readonly spacing?: { readonly fixed: string; readonly confirmedMm: number };
}

type Reason = "invalid-input" | "insufficient" | "ambiguous" | "residual" | "interference";
class Refusal {
  constructor(readonly reason: Reason, readonly region: string) {}
}

function validPoint(point: Point) {
  return Array.isArray(point) && point.length === 3 && Array.from(point).every(n => Number.isFinite(n) && Math.abs(n) <= 1e6);
}

export function validWitness({ observation, index, point }: Witness) {
  return identifier(observation) && Number.isSafeInteger(index) && index >= 0 && validPoint(point);
}

function checkGroup(samples: readonly Witness[], seen: Set<string>, region: string) {
  if (!Array.isArray(samples) || samples.length > 512) throw new Refusal("invalid-input", region);
  for (const sample of samples) {
    if (!validWitness(sample)) throw new Refusal("invalid-input", region);
    const key = `${sample.observation}#${sample.index}`;
    if (seen.has(key)) throw new Refusal("ambiguous", region);
    seen.add(key);
  }
}

function checkFrame({ space, units, toleranceMm, holes }: MountSelection) {
  if (space !== "design" || units !== "mm" || !finite(toleranceMm)) throw new Refusal("invalid-input", "mount");
  if (holes.length !== 2 || holes[0].name === holes[1].name) throw new Refusal("ambiguous", "mount");
}

function validate(selection: MountSelection) {
  checkFrame(selection);
  const { plane, holes, spacing } = selection;
  if (spacing && (!finite(spacing.confirmedMm) || !holes.some(h => h.name === spacing.fixed))) {
    throw new Refusal("invalid-input", "spacing");
  }
  const seen = new Set<string>();
  checkGroup(plane, seen, "plane");
  for (const hole of holes) {
    if (!identifier(hole.name)) throw new Refusal("invalid-input", "mount");
    if (hole.confirmedDiameterMm !== undefined && !finite(hole.confirmedDiameterMm)) {
      throw new Refusal("invalid-input", hole.name);
    }
    checkGroup(hole.near, seen, hole.name);
    checkGroup(hole.far, seen, hole.name);
  }
}

function average(data: readonly Witness[], axis: number) {
  return data.reduce((sum, s) => sum + s.point[axis]!, 0) / data.length;
}

// Centred normal equations for x² + y² = 2cx*x + 2cy*y + c.
// A single straight patch cannot constrain a circle or a mounting plane.
function moments(data: readonly Witness[], tolerance: number, name: string) {
  if (data.length < 3) throw new Refusal("insufficient", name);
  const x = average(data, 0), y = average(data, 1);
  let xx = 0, xy = 0, yy = 0, xr = 0, yr = 0;
  for (const { point } of data) {
    const a = point[0] - x, b = point[1] - y;
    xx += a * a;
    xy += a * b;
    yy += b * b;
    xr += a * (a * a + b * b);
    yr += b * (a * a + b * b);
  }
  const det = xx * yy - xy * xy;
  if (det <= (xx + yy) * Math.max(tolerance ** 2 * data.length, (xx + yy) * 1e-12)) {
    throw new Refusal("insufficient", name);
  }
  return { x, y, xx, xy, yy, xr, yr, det };
}

function fitPlane(data: readonly Witness[], tolerance: number) {
  moments(data, tolerance, "plane");
  const z = average(data, 2);
  const residualMm = data.map(s => s.point[2] - z);
  if (residualMm.some(r => Math.abs(r) > tolerance)) throw new Refusal("residual", "plane");
  return { z, normal: [0, 0, 1] as const, residualMm, samples: data, maxResidualMm: Math.max(...residualMm.map(Math.abs)) };
}

function rim(data: readonly Witness[], tolerance: number, name: string) {
  if (data.length < 6) throw new Refusal("insufficient", name);
  const m = moments(data, tolerance, name);
  const x = m.x + (m.xr * m.yy - m.yr * m.xy) / (2 * m.det);
  const y = m.y + (m.yr * m.xx - m.xr * m.xy) / (2 * m.det);
  const angles = data.map(({ point: p }) => Math.atan2(p[1] - y, p[0] - x)).sort((a, b) => a - b);
  const gaps = angles.map((a, i) => (angles[i + 1] ?? angles[0]! + 2 * Math.PI) - a);
  const gap = Math.max(...gaps);
  if (gap >= Math.PI * 2 / 3) throw new Refusal("insufficient", name);
  const radius = data.reduce((v, { point: p }) => v + Math.hypot(p[0] - x, p[1] - y), 0) / data.length;
  return { x, y, z: average(data, 2), radius, gap };
}

function fitBore(region: Region, z: number, tolerance: number) {
  const { name, near, far } = region;
  const a = rim(near, tolerance, name), b = rim(far, tolerance, name);
  if (Math.hypot(a.x - b.x, a.y - b.y) > tolerance || Math.abs(a.radius - b.radius) > tolerance) {
    throw new Refusal("ambiguous", name);
  }
  const center: Point = [(a.x + b.x) / 2, (a.y + b.y) / 2, z];
  const radius = (a.radius + b.radius) / 2;
  const depthMm = Math.abs(b.z - z);
  if (Math.min(depthMm, radius) <= 2 * tolerance) throw new Refusal("insufficient", name);
  const axis: Point = [0, 0, Math.sign(b.z - z)];
  const residuals = deviation(region, center, radius, b.z);
  const maxResidualMm = Math.max(...residuals.map(s => s.distanceMm));
  if (maxResidualMm > tolerance) throw new Refusal("residual", name);
  return {
    name, center, axis, depthMm, diameterMm: radius * 2, maxResidualMm, residuals,
    confidence: { sampleCount: near.length + far.length, largestGapDeg: Math.max(a.gap, b.gap) * 180 / Math.PI },
  };
}

function deviation(region: Region, [x, y, z]: Point, radius: number, farZ: number) {
  return [region.near, region.far].flatMap((samples, i) => samples.map(sample => {
    const [px, py, pz] = sample.point;
    const radial = Math.hypot(px - x, py - y) - radius;
    return { ...sample, distanceMm: Math.hypot(radial, pz - (i === 0 ? z : farZ)) };
  }));
}

function propose(selection: MountSelection) {
  const { plane, holes, spacing, toleranceMm } = selection;
  const seat = fitPlane(plane, toleranceMm);
  const a = fitBore(holes[0], seat.z, toleranceMm), b = fitBore(holes[1], seat.z, toleranceMm);
  const dx = b.center[0] - a.center[0], dy = b.center[1] - a.center[1];
  const spacingMm = Math.hypot(dx, dy);
  if (a.axis[2] !== b.axis[2] || spacingMm <= (a.diameterMm + b.diameterMm) / 2 + 2 * toleranceMm) {
    throw new Refusal("ambiguous", "spacing");
  }
  const requested = spacing?.confirmedMm ?? spacingMm;
  const change = (requested - spacingMm) / spacingMm;
  const sketch = [
    circle(a, holes[0], spacing?.fixed === b.name ? -change : 0, dx, dy),
    circle(b, holes[1], spacing?.fixed === a.name ? change : 0, dx, dy),
  ];
  if (requested <= (sketch[0]!.diameterMm + sketch[1]!.diameterMm) / 2 + 2 * toleranceMm) {
    throw new Refusal("interference", "spacing");
  }
  return {
    ...design, toleranceMm, seat, fitted: [a, b], spacingMm, sketch,
    proposedSpacingMm: requested, spacingSource: spacing ? "confirmed" : "fitted", unmeasuredErrorMm: null,
  };
}

function circle(fit: ReturnType<typeof fitBore>, region: Region, shift: number, dx: number, dy: number) {
  const [x, y, z] = fit.center;
  const center: Point = [x + dx * shift, y + dy * shift, z];
  if (!validPoint(center)) throw new Refusal("invalid-input", region.name);
  const diameterMm = region.confirmedDiameterMm ?? fit.diameterMm;
  const farZ = z + fit.depthMm * fit.axis[2];
  return { name: fit.name, center, diameterMm, axis: fit.axis, depthMm: fit.depthMm,
    diameterSource: region.confirmedDiameterMm === undefined ? "fitted" : "confirmed",
    deviation: deviation(region, center, diameterMm / 2, farZ) };
}

/** Fit selected measured rims only. No geometry or document state is adopted. */
export function fitMount(selection: MountSelection) {
  try {
    validate(selection);
    return { ok: true as const, ...propose(structuredClone(selection)) };
  } catch (error) {
    const refusal = error instanceof Refusal ? error : new Refusal("invalid-input", "mount");
    return { ok: false as const, reason: refusal.reason, region: refusal.region };
  }
}
