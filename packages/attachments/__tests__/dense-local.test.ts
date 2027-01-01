import { expect, test } from "bun:test";
import { denseLocalKey, readLocal, retainLocal, snapshotLocal } from "../dense-local.ts";
import { denseLimits, type DenseSources } from "../dense-source.ts";

const hash = (digit: string) => digit.repeat(64);
const binding = { builderSha256: hash("1"), selectionSha256: hash("2"), protectionSha256: hash("3") };
const sources: DenseSources = {
  version: 1, invocation: "first", figure: { id: "figure", revision: "rev/1", sha256: hash("4") },
  mount: { id: "mount", revision: "rev/1", conversionId: "fresh", recipeJson: "fixed",
    sha256: hash("5"), surfaceErrorMm: 0.01, pose: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] },
  seam: { name: "collar", origin: [0, 0, 0], direction: [0, 0, 1], ring: [[0, 0, 0], [1, 0, 0], [0, 1, 0]] },
  requiredProtection: [],
};
const edited = { ...sources, invocation: "edited", figure: { ...sources.figure, revision: "rev/2", sha256: hash("6") } };
const operands = [hash("5"), hash("7")] as const;

test("a local key ignores the outer revision but binds the exact ordered seam and local operands", async () => {
  const key = (plan: DenseSources, ordered: typeof operands | [string, string] = operands, controls = [0.125]) =>
    denseLocalKey(plan, { binding }, ordered, "fit", controls);
  const baseline = await key(sources);
  expect(await key(edited)).toBe(baseline);
  expect(await key(sources, [operands[1], operands[0]])).not.toBe(baseline);
  expect(await key(sources, operands, [0.25])).not.toBe(baseline);
  expect(await key({ ...sources, seam: { ...sources.seam, ring: [...sources.seam.ring].reverse() } })).not.toBe(baseline);
  expect(await key({ ...sources, mount: { ...sources.mount, conversionId: "new" } })).not.toBe(baseline);
});

async function retained() {
  const key = await denseLocalKey(sources, { binding }, operands, "fit", []);
  const pair = await retainLocal(sources, key, [
    { id: "mount", bytes: new Uint8Array(16).fill(5) }, { id: "figure", bytes: new Uint8Array(32).fill(7) },
  ]);
  const prior = { from: sources.figure, approved: pair.record, outputs: [...pair.outputs].reverse() };
  return { key, prior };
}

test("resolve retained bytes by role; missing, reordered duplicates or substituted data cannot pass", async () => {
  const { key, prior } = await retained();
  const ids = ["mount", "figure"];
  expect((await readLocal(prior, key, ids))?.map(p => [p.id, p.bytes[0]])).toEqual([["mount", 5], ["figure", 7]]);
  const [a, b] = prior.outputs;
  for (const outputs of [[a!], [a!, a!], [{ ...a!, data: new Blob([new Uint8Array(a!.data.size)]) }, b!]]) {
    expect(await readLocal({ ...prior, outputs }, key, ids)).toBeUndefined();
  }
  expect(await readLocal(prior, key, ids, 31)).toBeUndefined();
});

test("snapshot trusted lineage and bound retained bytes without accepting a same-byte revision", async () => {
  const { prior } = await retained();
  const options = { binding: { ...binding }, prior };
  const budgets = { ...denseLimits, inputBytes: 48, outputBytes: 48 };
  const admitted = snapshotLocal(options, edited, budgets, 48);
  expect(admitted).toMatchObject({ ok: true, retainedBytes: 48, retentionBytes: 48, budget: { inputBytes: 0, outputBytes: 0 } });
  options.binding.builderSha256 = hash("a");
  expect(admitted.ok && admitted.options?.binding.builderSha256).toBe(binding.builderSha256);
  expect(snapshotLocal(options, edited, { ...budgets, inputBytes: 47 }, 48)).toEqual({ ok: false, reason: "limit", limit: "inputBytes" });
  expect(snapshotLocal(options, edited, { ...budgets, outputBytes: 47 }, 48)).toEqual({ ok: false, reason: "limit", limit: "outputBytes" });
  const sameBytes = { ...edited, figure: { ...edited.figure, sha256: sources.figure.sha256 } };
  expect(snapshotLocal(options, sameBytes, budgets, 48)).toEqual({ ok: false, reason: "local-mismatch" });
});
