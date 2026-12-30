import { meshFormat } from "../evaluation/manifold";
import { sha256, type Description, type Job, type Pins, type Reply } from "../evaluation/protocol";
import type { Declaration, Job as Expansion, Reply as Expanded } from "../generator";
import { build, type Bin } from "./bin";

const operation = "fixture.organizer";
const output = { id: "bin", representation: meshFormat };
const command = {
  protocol: 1, command: "organizer", version: 1,
  parameters: [
    { id: "columns", kind: "count", min: 1, max: 3, default: 3 },
    { id: "rows", kind: "count", min: 1, max: 2, default: 2 },
    { id: "heightUnits", kind: "count", min: 2, max: 8, default: 4 },
    { id: "wallMm", kind: "length", min: 2.5, max: 5, default: 3 },
    { id: "dividers", kind: "toggle", default: false },
    { id: "lip", kind: "toggle", default: false },
    { id: "magnets", kind: "toggle", default: false },
  ],
  dependencies: [{ operation, version: 1, inputs: [], output, toleranceMm: 0.001 }],
  expansion: "executor",
} satisfies Declaration;

export const organizerJson = JSON.stringify(command);

export function organizerDescription(pins: Pins): Description {
  return { pins, operations: [{ operation, version: 1, inputs: [], outputs: [meshFormat] }] };
}

function invalidCombination({ columns, dividers, rows, wallMm, lip }: Bin) {
  if (dividers && columns === 1) return ["columns", "dividers"];
  const lost = 2 * (wallMm + Number(lip));
  if (rows * 42 - 0.5 - lost < 32) return ["rows", "wallMm", "lip"];
  if (columns * 42 - 0.5 - lost < 32) return ["columns", "wallMm", "lip"];
  return undefined;
}

/** Values are already checked by Generator. No host code comes from the declaration. */
export async function expandOrganizer({ id, requestSha256, pin, values }: Expansion): Promise<Expanded> {
  const digest = await sha256(new TextEncoder().encode(organizerJson));
  if (pin.declarationSha256 !== digest) throw new RangeError("Wrong organizer declaration");
  const parameters = Object.fromEntries(command.parameters.map(p => [p.id, Number(values[p.id])]));
  const bin = readBin(parameters);
  if (!bin) throw new RangeError("Invalid organizer parameters");
  const invalid = invalidCombination(bin);
  const result = invalid ? { invalidCombination: invalid } : [{ outputId: output.id, parameters }];
  return { id, requestSha256, json: JSON.stringify(result) };
}

/** Saved recipes are independently editable; validate all controls again at evaluation. */
function readBin(parameters: Job["recipe"]["parameters"]): Bin | undefined {
  if (Object.keys(parameters).length !== command.parameters.length) return;
  if (!command.parameters.every(field => valid(field, parameters[field.id]))) return;
  return {
    columns: parameters["columns"]!, rows: parameters["rows"]!, heightUnits: parameters["heightUnits"]!,
    wallMm: parameters["wallMm"]!, dividers: Boolean(parameters["dividers"]),
    lip: Boolean(parameters["lip"]), magnets: Boolean(parameters["magnets"]),
  };
}

function valid(field: typeof command.parameters[number], value: number | undefined) {
  if (field.kind === "toggle") return value === 0 || value === 1;
  if (value === undefined || value < field.min || value > field.max) return false;
  return field.kind === "length" || Number.isInteger(value);
}

/** Protocol-1 executor for a host-supplied Evaluator with organizerDescription. */
export async function evaluateOrganizer({ id, recipeSha256, recipe }: Job): Promise<Reply> {
  const refused = { id, recipeSha256, ok: false, reason: "unsupported" } as const;
  if (recipe.operation !== operation || recipe.version !== 1 || recipe.outputs[0]?.id !== output.id
    || recipe.toleranceMm < 0.001) return refused;
  const bin = readBin(recipe.parameters);
  if (!bin || invalidCombination(bin)) return refused;
  return { id, recipeSha256, ok: true, outputs: [{ ...output, data: build(bin) }] };
}
