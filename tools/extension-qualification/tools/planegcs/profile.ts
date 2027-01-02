import type { Recipe } from "@prism3d/cad";
import type { ExtensionPin, ExtensionPolicy } from "../../src/manifest";

export const engine = "53fe03e6b8d60b2236aa9ee0db17870f207a18a43fa000a16fd48b55d868e5a5";
export const moduleBytes = 397486;
export const policy = {
  kind: "cad-sketch", runtime: "trial-planegcs", protocol: 1, permissions: ["input", "output"],
} as const satisfies ExtensionPolicy;
export const signature = {
  operation: "sketch.solve", version: 1, inputs: ["sketch.constraints.v1"], outputs: ["sketch.solution.v1"],
} as const;
export const limits = { maxInputBytes: 32768, maxOutputBytes: 8192, maxWorkingBytes: 33554432, timeoutMs: 10000 };
export const toleranceMm = 1e-7;
export const tableEntries = 408;

export interface Build {
  readonly adapter: string;
  readonly worker: string;
  readonly target: string;
  readonly inventorySha256: string;
}
export type Selection = ExtensionPin & Build;
export type Identity = { readonly id: string; readonly recipeSha256: string };

export function compatibility({ adapter, worker, target }: Omit<Build, "inventorySha256">) {
  return JSON.stringify({ schema: 1, engine, adapter, worker, target, signature, limits, toleranceMm, tableEntries,
    abi: "planegcs-sketch-v1" });
}

function matchesOperation(recipe: Recipe) {
  return recipe.protocol === 1 && recipe.operation === signature.operation && recipe.version === signature.version
    && Number.isFinite(recipe.toleranceMm) && recipe.toleranceMm >= toleranceMm;
}

function matchesPins({ pins }: Recipe, selected: Selection) {
  return pins.engine === engine && pins.adapter === selected.adapter && pins.extension === selected.sha256;
}

function placedInput(recipe: Recipe) {
  const [input] = recipe.inputs;
  return recipe.inputs.length === 1 && input?.space === "design" && input.units === "mm"
    && input.representation === signature.inputs[0] ? input : undefined;
}

export function review(recipe: Recipe, selected: Selection) {
  if (!matchesOperation(recipe) || !matchesPins(recipe, selected)) return "unsupported";
  const input = placedInput(recipe);
  if (!input || recipe.outputs.length !== 1 || recipe.outputs[0]?.representation !== signature.outputs[0]) return "unsupported";
  if (input.bytes > limits.maxInputBytes || input.references.length > 121) return "limit";
  return null;
}
