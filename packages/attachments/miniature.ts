import { design, maxFaces, maxMeshBytes, triangles } from "../analysis/geometry.ts";
import { inspectFaces } from "../analysis/inspect.ts";
import {
  counts, invalidBudget, snapshotLimits, unchanged, validDigest, verifiedCopy,
} from "../analysis/packed.ts";
import type { PackedSurface } from "../analysis/query.ts";
import { sha256 } from "../evaluation/protocol.ts";
import { readMesh } from "../qualification/mesh.ts";
import { positive } from "./feature.ts";
import { frame, type Axis } from "./seat.ts";
import { buildShell, type WallBounds } from "./miniature-shell.ts";

export interface MiniatureRecipe {
  readonly version: 1;
  readonly sourceSha256: string;
  readonly axis: Axis;
  readonly openingFace: number;
  readonly thicknessMm: number;
  readonly toleranceMm: number;
}

export const miniatureLimits = Object.freeze({
  inputBytes: maxMeshBytes, outputBytes: maxMeshBytes, faces: maxFaces, pairs: 1_000_000,
});
export type MiniatureLimits = { readonly [K in keyof typeof miniatureLimits]: number };

type Refusal =
  | { ok: false; reason: "unsupported-version" | "invalid-recipe" | "invalid-mesh" | "source-mismatch" }
  | { ok: false; reason: "limit"; limit: keyof MiniatureLimits }
  | { ok: false; reason: "unsupported-opening" | "collapse" | "contact"; sourceSha256: string; faces: readonly number[] }
  | { ok: false; reason: "wall"; sourceSha256: string; faces: readonly number[]; wall: WallBounds };

export type MiniatureResult = Refusal | {
  ok: true;
  recipe: MiniatureRecipe;
  reserved: MiniatureLimits;
  output: PackedSurface;
  wall: WallBounds;
  exteriorDeviationMm: number;
  lineage: { cap: number[]; retained: number[]; lip: number[] };
};

function snapshot(request: MiniatureRecipe): MiniatureRecipe | Refusal {
  if (request?.version !== 1) return { ok: false, reason: "unsupported-version" };
  const { sourceSha256, axis, openingFace, thicknessMm, toleranceMm } = request;
  if (!Number.isSafeInteger(openingFace) || openingFace < 0 || !axis || toleranceMm >= thicknessMm) {
    return { ok: false, reason: "invalid-recipe" };
  }
  try {
    frame(axis);
    positive(thicknessMm, toleranceMm);
  } catch {
    return { ok: false, reason: "invalid-recipe" };
  }
  return {
    version: 1, sourceSha256, openingFace, thicknessMm, toleranceMm,
    axis: { name: axis.name, origin: [...axis.origin], direction: [...axis.direction] },
  };
}

function reserve(source: PackedSurface, limits: MiniatureLimits): MiniatureLimits | Refusal {
  const invalid = invalidBudget(limits, miniatureLimits);
  if (invalid) return { ok: false, reason: "limit", limit: invalid };
  const inputBytes = source?.bytes?.byteLength;
  const header = counts(source?.bytes, inputBytes);
  if (!header || source.errorMm !== 0) return { ok: false, reason: "invalid-mesh" };
  // A triangulated disk with R rim vertices removes at least R-2 faces.
  // Duplicate retained faces and bridge with 2R triangles. Reserve both
  // complete inspection sweeps and every possible cross-skin comparison.
  const { faces: n, vertices } = header;
  const faces = 2 * n + 4;
  const outputBytes = 8 + 12 * (2 * vertices + faces);
  const pairs = n * (n - 1) / 2 + faces * (faces - 1) / 2 + n * n;
  const reserved = { inputBytes, outputBytes, faces, pairs };
  const limit = invalidBudget(reserved, limits);
  return limit ? { ok: false, reason: "limit", limit } : reserved;
}

function generate(bytes: Uint8Array, recipe: MiniatureRecipe) {
  try {
    const mesh = { ...design, errorMm: 0, ...readMesh(bytes, maxMeshBytes) };
    const faces = triangles(mesh);
    const report = inspectFaces(faces, 0);
    if (report.volumeMm3 === null) {
      const hit = report.defects.find(d => d.kind === "self-intersection");
      if (hit) return { ok: false, reason: "contact", faces: hit.faces } as const;
      return { ok: false, reason: "invalid-mesh" } as const;
    }
    return buildShell(mesh, faces, recipe);
  } catch (error) {
    if (error instanceof RangeError) return { ok: false, reason: "invalid-mesh" } as const;
    throw error;
  }
}

async function verifiedSource(source: PackedSurface, expected: string) {
  const { bytes } = source;
  if (!validDigest(expected) || source.sha256 !== expected) return;
  const copy = await verifiedCopy(bytes, expected);
  if (!copy) return;
  const current = () => source.bytes === bytes && source.sha256 === expected
    && source.errorMm === 0 && unchanged(bytes, copy);
  return { copy, current };
}

/** Worker-side, over the exact placed float32 source, never an approximate proxy. */
export async function hollowMiniature(
  source: PackedSurface, request: MiniatureRecipe, limits: MiniatureLimits,
): Promise<MiniatureResult> {
  const recipe = snapshot(request);
  if ("reason" in recipe) return recipe;
  const reserved = reserve(source, snapshotLimits(limits, miniatureLimits));
  if ("reason" in reserved) return reserved;
  const mismatch = { ok: false, reason: "source-mismatch" } as const;
  const verified = await verifiedSource(source, recipe.sourceSha256);
  if (!verified || !verified.current()) return mismatch;
  const shell = generate(verified.copy, recipe);
  if (!shell.ok) return shell.reason === "invalid-mesh" ? shell : { ...shell, sourceSha256: recipe.sourceSha256 };
  const output = { bytes: shell.bytes, errorMm: 0, sha256: await sha256(shell.bytes) };
  if (!verified.current()) return mismatch;
  const { wall, lineage, exteriorDeviationMm } = shell;
  return { ok: true, output, recipe, reserved, wall, lineage, exteriorDeviationMm };
}
