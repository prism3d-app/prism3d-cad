import { fields, identifier, negotiate, ports, record, source, type Description, type Recipe, type Source } from "../evaluation/protocol";
import { decode, overBudget, steps, validValue, type Declaration, type Step, type Values } from "./declaration";

export type InvalidFields = { ok: false; reason: "invalid-parameter" | "invalid-combination"; fields: string[] };

export function checkValues(command: Declaration, values: Values) {
  const bad = { ok: false, reason: "invalid-input" } as const;
  if (!record(values)) return bad;
  const copy: [string, number | boolean][] = [];
  const invalid: string[] = [];
  for (const field of command.parameters) {
    const value = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
    if (!validValue(field, value)) invalid.push(field.id);
    else copy.push([field.id, value]);
  }
  if (invalid.length) return { ok: false, reason: "invalid-parameter", fields: invalid } as const;
  if (Object.keys(values).length !== copy.length) return bad;
  return { ok: true, values: Object.fromEntries(copy) } as const;
}

/** No blobs or design handles go to the generator. Resolve source occurrences by stable ID. */
export function resolveInputs(command: Declaration, json: string) {
  const sources = decode(json, 65536);
  if (sources === overBudget) return "limit";
  if (!ports(sources, source, 0)) return "invalid-input";
  const available = new Map(sources.map(s => [s.id, s]));
  const required = new Map(command.dependencies.flatMap(step => step.inputs.map(p => [p.id, p.representation] as const)));
  if (required.size !== available.size) return "invalid-input";
  for (const [id, representation] of required) {
    if (available.get(id)?.representation !== representation) return "invalid-input";
  }
  return available;
}

export function prepare(command: Declaration, available: Map<string, Source>, provider: Description, budget: number) {
  const recipes: Recipe[] = [];
  for (const step of command.dependencies) {
    const inputs = step.inputs.map(port => available.get(port.id)!);
    const json = JSON.stringify({
      protocol: 1, pins: provider.pins, operation: step.operation, version: step.version,
      inputs, outputs: [step.output], toleranceMm: step.toleranceMm, parameters: {},
    });
    budget -= new TextEncoder().encode(json).length;
    if (budget < 0) return "limit";
    const recipe = negotiate(json, provider);
    if (typeof recipe === "string") return recipe === "limit" ? "limit" : "unsupported";
    recipes.push(recipe);
  }
  return recipes;
}

export function substitute(templates: Exclude<Declaration["expansion"], "executor">, values: Values): Step[] {
  return templates.map(({ outputId, parameters }) => ({
    outputId,
    parameters: Object.fromEntries(Object.entries(parameters).map(([key, binding]) =>
      [key, typeof binding === "number" ? binding : Number(values[binding.parameter])])),
  }));
}

export function readReply(json: string, command: Declaration, budget: number): Step[] | InvalidFields | "limit" | "invalid-result" {
  const result = decode(json, budget);
  if (result === overBudget) return "limit";
  if (steps(result, command.dependencies)) return result;
  if (!fields(result, ["invalidCombination"])) return "invalid-result";
  const ids = result["invalidCombination"];
  const known = new Set(command.parameters.map(p => p.id));
  if (!Array.isArray(ids) || !ids.length || ids.length > known.size
    || !ids.every(id => identifier(id) && known.delete(id))) return "invalid-result";
  return { ok: false, reason: "invalid-combination", fields: ids };
}

export function complete(plan: Recipe[], result: Step[], budget: number) {
  const byOutput = new Map(result.map(step => [step.outputId, step.parameters]));
  const recipes: Recipe[] = [];
  for (const recipe of plan) {
    const parameters = byOutput.get(recipe.outputs[0]!.id)!;
    const step = { ...recipe, parameters };
    const bytes = new TextEncoder().encode(JSON.stringify(step)).length;
    budget -= bytes;
    if (bytes > 65536 || budget < 0) return "limit";
    recipes.push(step);
  }
  return recipes;
}
