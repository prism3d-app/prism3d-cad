import { Evaluator, type Recipe } from "@prism3d/cad";
import { meshFormat } from "@prism3d/cad/manifold";
import type { ManufacturingPlan, Opening, Part } from "@prism3d/cad/manufacturing";

// Original 10 mm polygonal stock, a flat seat at z=0 and a blind recess.
export function stock(sign: number, radius = 3.1, sides = 32) {
  const xyz: number[] = [0, 0, sign * 4, 0, 0, sign * 2];
  const indices: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => indices.push(a, b, c, a, c, d);
  for (let i = 0; i < sides; i++) {
    const t = 2 * Math.PI * i / sides, x = Math.cos(t), y = Math.sin(t);
    xyz.push(x * 5, y * 5, 0, x * 5, y * 5, sign * 4, x * radius, y * radius, 0, x * radius, y * radius, sign * 2);
    const a = 2 + 4 * i, b = 2 + 4 * ((i + 1) % sides);
    quad(a, b, b + 1, a + 1);
    quad(a, a + 2, b + 2, b);
    quad(a + 2, a + 3, b + 3, b + 2);
    indices.push(0, a + 1, b + 1, 1, b + 3, a + 3);
  }
  if (sign === -1) indices.reverse();
  return { xyz, indices };
}

export function encode({ xyz, indices }: ReturnType<typeof stock>) {
  const bytes = new ArrayBuffer(8 + 4 * (xyz.length + indices.length));
  const view = new DataView(bytes);
  view.setUint32(0, xyz.length / 3, true);
  view.setUint32(4, indices.length / 3, true);
  xyz.forEach((x, i) => view.setFloat32(8 + 4 * i, x, true));
  indices.forEach((x, i) => view.setUint32(8 + 4 * (xyz.length + i), x, true));
  return new Blob([bytes]);
}

export async function evaluate(data: Record<string, Blob>, toleranceMm = 0.01) {
  const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
  const outputs = Object.entries(data).map(([id, data]) => ({ id, data, representation: meshFormat }));
  const recipe: Recipe = {
    protocol: 1, operation: "fixture.mount", version: 1, pins, toleranceMm,
    inputs: [], parameters: { height: 4 }, outputs: outputs.map(({ id, representation }) => ({ id, representation })),
  };
  const operations = [{ operation: recipe.operation, version: 1, inputs: [], outputs: outputs.map(() => meshFormat) }];
  const limits = { maxInputBytes: 16, maxOutputBytes: 100000, timeoutMs: 1000 };
  const client = new Evaluator({ pins, operations }, limits, async ({ id, recipeSha256 }) =>
    ({ id, recipeSha256, ok: true, outputs: outputs.reverse() }));
  const recipeJson = JSON.stringify(recipe);
  const result = await client.evaluate(recipeJson, []);
  if (!result.ok) throw new Error(result.reason);
  function part(id: string, sign: number): Part {
    const sha256 = result.ok && result.outputs.find(o => o.id === id)?.sha256;
    if (!sha256) throw new Error("Missing output");
    return { id, recipeJson, sha256, surfaceErrorMm: 0.001, pose: [[0, 0, 4 * sign], [5, 0, 0], [5, 0, 4 * sign]] };
  }
  return { result, part };
}

export function opening(sign: number): Opening {
  return {
    name: sign === 1 ? "figure/pocket" : "base/pocket", mouth: [0, 0, 0], inward: [0, 0, sign],
    depthMm: 2, diameterMm: 6.2, toleranceMm: 0.04,
  };
}

export async function pair(figure = stock(1), base = stock(-1)) {
  const { result, part } = await evaluate({ base: encode(base), figure: encode(figure) });
  const plan = {
    mode: "detachable", surfaceToleranceMm: 0.01,
    parts: [{ ...part("figure", 1), opening: opening(1) }, { ...part("base", -1), opening: opening(-1) }],
  } satisfies ManufacturingPlan;
  return { plan, result };
}

export async function joined(body = stock(1), toleranceMm = 0.01) {
  const { result, part } = await evaluate({ joined: encode(body) }, toleranceMm);
  const plan = { mode: "joined", surfaceToleranceMm: 0.01, parts: [part("joined", 1)] } satisfies ManufacturingPlan;
  return { plan, result };
}
