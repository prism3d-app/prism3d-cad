import { locateEdge } from "./prism-edge";
import { draftSections, matchesSections, shellSections, type SectionReader } from "./prism-sections";
import type { PrismPick } from "./prism-selection";
import type { Point, Profile } from "./profile-wire";
import type { SolidKernel } from "./solid";

interface WallKernel extends SectionReader {
  draft(shape: number, faces: number[], radians: number, direction: Point, plane: { normal: Point; origin: Point }): number;
  shell(shape: number, faces: number[], thickness: number, tolerance: number, join: number): number;
}

function canRead(k: SolidKernel): k is SolidKernel & SectionReader {
  return "surfaceType" in k && typeof k.surfaceType === "function"
    && "vertexPosition" in k && typeof k.vertexPosition === "function";
}

function canDraft(k: SolidKernel): k is SolidKernel & WallKernel {
  return canRead(k) && "draft" in k && typeof k.draft === "function";
}

type Cap = { cap: string; inputId: string; reference: string; profile: Profile; depth: number };

function invalid({ inputId, reference }: Cap) {
  return { inputId, reference, reason: "invalid-feature" } as const;
}

/** Explicit final argument is JoinType.Intersection in the pinned binding.
 * Positive thickness moves the retained faces inward. */
export function shellPrism(k: SolidKernel, stock: number, cap: number, pick: Cap, thickness: number) {
  if (!canRead(k)) return "unsupported";
  const expected = shellSections(pick.profile, pick.depth, pick.cap === "start", thickness);
  if (!expected) return invalid(pick);
  const result = (k as SolidKernel & WallKernel).shell(stock, [cap], thickness, 1e-6, 2);
  return matchesSections(k, result, expected) ? result : "failed";
}

export function draftPrism(k: SolidKernel, stock: number, pick: PrismPick, degrees: number) {
  if (!canDraft(k)) return "unsupported";
  const handles = locateEdge(k, stock, pick);
  if (typeof handles === "string" || "reason" in handles) return handles;
  const { profile, depth, edge } = pick;
  const start = pick.cap === "start", radians = degrees * Math.PI / 180;
  const expected = draftSections(profile, depth, start, edge, radians);
  if (!expected) return invalid(pick);
  const origin = { x: 0, y: 0, z: start ? 0 : depth };
  const normal = { x: 0, y: 0, z: start ? 1 : -1 };
  const result = k.draft(stock, [handles.selectedWall], radians, normal, { origin, normal });
  return matchesSections(k, result, expected) ? result : "failed";
}
