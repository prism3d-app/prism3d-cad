import type { Recipe } from "@prism3d/cad";
import type { ExtensionPin, ExtensionPolicy } from "../../src/manifest";

const MiB = 1024 ** 2;
export const engine = "78d98b2353f9ca3a642185c73cacbec45a8c4167fcf3e9afa3b2210e379d79c0";
export const limits = { maxInputBytes: 256 * 1024, maxOutputBytes: 256 * 1024, maxWorkingBytes: 1024 * MiB, timeoutMs: 15000 };
// The disposable 2 GiB target keeps the existing SDK requirement, charges
// compiler/delivery separately, and permits no implicit retirement refund.
export const envelope = {
  ceilingBytes: 2048 * MiB, residentBytes: 192 * MiB, verificationBytes: 384 * MiB,
  invocationBytes: limits.maxWorkingBytes + 384 * MiB, packageBytes: 128 * MiB,
};
export const maximumPages = 1024;
export const body = "solid.solidcore.binary.v1";
export const policy = {
  kind: "cad-solid", runtime: "trial-solidcore", protocol: 1, permissions: ["input", "output"],
} as const satisfies ExtensionPolicy;
export const operations = ["solid.bracket", "solid.holes"] as const;
export type Operation = typeof operations[number];
export type Build = { readonly adapter: string; readonly worker: string; readonly target: string; readonly operation: Operation };
export type Selection = ExtensionPin & Build & { readonly inventorySha256: string };

export function compatibility({ adapter, worker, target, operation }: Build) {
  const signature = { operation, version: 1, inputs: operation === "solid.holes" ? [body] : [], outputs: [body] };
  return JSON.stringify({ schema: 1, abi: "solidcore-bridge-v1", engine, adapter, worker, target, signature,
    limits, maximumPages, toleranceMm: 0.001, envelope });
}

export function checkRecipe(recipe: Recipe, selected: Selection) {
  return recipe.protocol === 1 && recipe.version === 1 && recipe.operation === selected.operation
    && recipe.pins.engine === engine && recipe.pins.adapter === selected.adapter && recipe.pins.extension === selected.sha256
    && Number.isFinite(recipe.toleranceMm) && recipe.toleranceMm >= 0.001;
}
