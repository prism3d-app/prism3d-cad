import { inRange } from "./guide";
import type { CapPick } from "./prism-cap";
import { leftDistance, type Point } from "./profile-wire";
import { fields, type Failure, type Recipe } from "./protocol";
import type { SolidKernel } from "./solid";

const required = ["centerXMm", "centerYMm", "axisZ", "diameterMm", "fitMm", "depthMm"];
const tolerance = 1e-5;
const clearance = 0.001 + tolerance;
const length = (n: number) => n >= 0.01 && n <= 1000;

export function isHole(operation: string) {
  return operation === "solid.hole-profile" || operation === "solid.tap-profile";
}

export function capFeature(operation: string) {
  return operation === "solid.shell-profile" || isHole(operation);
}

function validLayout({ operation, parameters: p }: Recipe) {
  if (operation === "solid.tap-profile") {
    return fields(p, [...required, "pitchMm"]) && p["pitchMm"]! >= 0.25 && p["pitchMm"]! <= 1000;
  }
  if (fields(p, required)) return true;
  return fields(p, [...required, "counterDiameterMm", "counterDepthMm"])
    && length(p["counterDiameterMm"]!) && length(p["counterDepthMm"]!);
}

export function validHole(recipe: Recipe) {
  const p = recipe.parameters;
  if (!validLayout(recipe) || Math.abs(p["axisZ"]!) !== 1) return false;
  if (!inRange(p["centerXMm"]) || !inRange(p["centerYMm"])) return false;
  return p["fitMm"]! >= 0 && [p["depthMm"]!, p["diameterMm"]!, p["diameterMm"]! + p["fitMm"]!].every(length);
}

type Bore = {
  origin: Point; sign: number; radius: number; depth: number;
  outer: number; shoulder: number; pitch: number;
};

function wholeTurns({ depth, pitch }: Bore) {
  const turns = Math.round(depth / pitch);
  return turns >= 2 && turns <= 4 && Math.abs(depth - turns * pitch) <= 1e-9;
}

function validExtent(b: Bore) {
  if (b.pitch) return b.pitch < b.radius && wholeTurns(b);
  return !b.shoulder || (b.outer - b.radius >= clearance && b.depth - b.shoulder >= clearance);
}

function layout(pick: CapPick, p: Recipe["parameters"]) {
  const sign = p["axisZ"]!, depth = p["depthMm"]!;
  if (sign !== (pick.cap === "start" ? 1 : -1) || pick.depth - depth < clearance) return;
  const origin = { x: p["centerXMm"]!, y: p["centerYMm"]!, z: sign === 1 ? 0 : pick.depth };
  const radius = (p["diameterMm"]! + p["fitMm"]!) / 2;
  const pitch = p["pitchMm"] ?? 0, shoulder = p["counterDepthMm"] ?? 0;
  const outer = shoulder ? p["counterDiameterMm"]! / 2 : radius + pitch / 2;
  const bore = { origin, radius, depth, outer, shoulder, pitch, sign };
  if (!validExtent(bore)) return;
  if (!pick.profile.edges.every(e => leftDistance(e, origin) - outer >= clearance)) return;
  return bore;
}

// Start the cutter outside the selected cap, with its other end exactly
// on the requested floor. Cylinders in this binding always extend +Z.
function cutter(k: SolidKernel, { origin, sign }: Bore, radius: number, depth: number) {
  const z = origin.z - (sign === 1 ? 1 : depth);
  return k.translate(k.makeCylinder(radius, depth + 1), origin.x, origin.y, z);
}

function groove(k: SolidKernel, { origin, sign, radius, outer, pitch, depth }: Bore) {
  // OCCT's local X direction for a −Z axis is world −X. Anchor the
  // groove at design +X for both signs without reversing handedness.
  const params = {
    pitch, length: depth, coverRadius: radius, rootRadius: outer, tolerance,
    coverHalfWidth: 0.35 * pitch, rootHalfWidth: 0.1 * pitch, phase: sign === 1 ? 0 : pitch / 2,
  };
  const tool = k.threadGroove(origin, { x: 0, y: 0, z: sign }, params);
  const bounds = k.getBoundingBox(tool);
  const low = origin.z + Math.min(0, sign * depth);
  if (Math.abs(bounds.zmin - low) <= tolerance && Math.abs(bounds.zmax - low - depth) <= tolerance) return tool;
  return "failed";
}

function removed({ radius, outer, depth, shoulder, pitch }: Bore) {
  const pilot = Math.PI * radius ** 2 * depth;
  if (!pitch) return pilot + Math.PI * (outer ** 2 - radius ** 2) * shoulder;
  // Each annulus loses a fraction varying linearly from 0.7 to 0.2.
  const d = outer - radius;
  return pilot + 2 * Math.PI * depth * d * (0.45 * radius + 11 * d / 60);
}

interface Probe {
  classifyPoint(solid: number, point: Point, precision: number): string;
}

function canProbe(k: SolidKernel): k is SolidKernel & Probe {
  return "classifyPoint" in k && typeof k.classifyPoint === "function";
}

function phases(k: Probe, solid: number, { origin, sign, pitch, radius, depth }: Bore) {
  const turns = Math.round(depth / pitch);
  for (let i = 0; i < 4 * turns; i++) {
    const angle = sign * i * Math.PI / 2;
    const at = (offset: number) => {
      const x = origin.x + (radius + pitch / 4) * Math.cos(angle);
      const y = origin.y + (radius + pitch / 4) * Math.sin(angle);
      return k.classifyPoint(solid, { x, y, z: origin.z + sign * pitch * (i / 4 + offset) }, tolerance);
    };
    if (at(0.05) !== "out" || at(0.24) !== "in") return false;
  }
  return true;
}

type Single = (result: number) => number | Failure;

function drill(k: SolidKernel, stock: number, b: Bore, single: Single) {
  const cut = k.cut(stock, cutter(k, b, b.radius, b.depth));
  if (!b.pitch && !b.shoulder) return cut;
  const pilot = single(cut);
  if (typeof pilot !== "number") return pilot;
  if (b.shoulder) {
    const result = k.cut(pilot, cutter(k, b, b.outer, b.shoulder));
    return k.getVolume(result) < k.getVolume(pilot) ? result : "failed";
  }
  const tool = groove(k, b);
  return typeof tool === "number" ? k.cut(pilot, tool) : tool;
}

function verify(k: SolidKernel, stock: number, result: number, bore: Bore) {
  const delta = k.getVolume(stock) - k.getVolume(result);
  if (!(delta > 0 && Math.abs(delta - removed(bore)) <= 0.001)) return "failed";
  if (!bore.pitch) return result;
  if (!canProbe(k)) return "unsupported";
  if (!phases(k, result, bore)) return "failed";
  return result;
}

export function drillPrism(k: SolidKernel, stock: number, pick: CapPick, p: Recipe["parameters"], single: Single) {
  const bore = layout(pick, p);
  if (!bore) return { inputId: pick.inputId, reference: pick.reference, reason: "invalid-feature" } as const;
  const result = drill(k, stock, bore, single);
  return typeof result === "number" ? verify(k, stock, result, bore) : result;
}
