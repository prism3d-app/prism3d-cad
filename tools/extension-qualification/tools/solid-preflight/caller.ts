import type { Pins, Recipe } from "@prism3d/cad";
import type { Adapter } from "@prism3d/cad/adapter";
import { brepFormat as occtBody, occtAdapter } from "@prism3d/cad/occt";
import { brepFormat as solidcoreBody, solidcoreAdapter } from "@prism3d/cad/solidcore";
import { withCadReservation } from "../../src/cad-admission";
import { provisionTrialLedger } from "../manifold/admission-case";
import { envelope } from "../manifold/admission-limits";

const bore = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };
const bracket = { ...bore, lengthMm: 40, widthMm: 24, heightMm: 20, thicknessMm: 4 };
// Exact metadata from the native stock control. The body itself is not staged.
const stock = {
  id: "stock", representation: solidcoreBody, references: ["stock/top"],
  bytes: 13374, sha256: "0d7e5c737d3aa21e96909a5f2a684713647601cb145234a7ebb70fbf659e663b",
  space: "design", units: "mm",
} as const;

function requirements(adapter: Adapter, recipe: Recipe) {
  const need = adapter.requirements(recipe);
  if (!need || need === "limit") throw Error(`Expected valid metadata for ${recipe.operation}`);
  return need;
}

function bracketRecipe(pins: Pins, representation: string): Recipe {
  return {
    protocol: 1, version: 1, operation: "solid.bracket", toleranceMm: 0.001, pins,
    parameters: bracket, inputs: [], outputs: [{ id: "bracket", representation }],
  };
}

function holesRecipe(pins: Pins): Recipe {
  return {
    protocol: 1, version: 1, operation: "solid.holes", toleranceMm: 0.001, pins,
    parameters: { ...bore, count: 1, pitchMm: 0 },
    inputs: [stock], outputs: [{ id: stock.id, representation: stock.representation }],
  };
}

export async function preflight({ solidcore, occt }: { solidcore: Pins; occt: Pins }) {
  await provisionTrialLedger();
  let admitted = 0, workers = 0;
  const neverStart = (): Worker => { workers++; throw Error("Preflight must not start a worker"); };
  const bridge = solidcoreAdapter(solidcore, neverStart);
  const vendor = occtAdapter(occt, neverStart);
  // Prove the real IndexedDB/Web Locks ledger is usable, then release only
  // this empty control charge. A missing ledger would not prove a size refusal.
  const control = await withCadReservation(envelope.invocationBytes, async () => ({ value: true, retainedBytes: 0 }));
  async function check(recipe: Recipe) {
    const need = requirements(bridge, recipe);
    // Reserve just the SDK floor as a lower bound, before package fetch,
    // source reads or compiling a worker. Any additional charge only makes it larger.
    const result = await withCadReservation(need.workingBytes, async () => {
      admitted++;
      return { value: false, retainedBytes: 0 };
    });
    return { operation: recipe.operation, need, status: result.status };
  }
  const create = await check(bracketRecipe(solidcore, solidcoreBody));
  const cut = await check(holesRecipe(solidcore));
  return { control: control.status, create, cut, occt: requirements(vendor, bracketRecipe(occt, occtBody)),
    admitted, workers, ceilingBytes: envelope.ceilingBytes, residentBytes: envelope.residentBytes };
}
