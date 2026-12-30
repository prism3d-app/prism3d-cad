import { expect, test } from "bun:test";
import { bindAdapter, type Adapter } from "@prism3d/cad/adapter";
import type { Recipe, Reply } from "@prism3d/cad";
import { evidenceFailures, type Criteria, type Observation } from "@prism3d/cad/qualification";

const target = {
  sourceCommit: "1".repeat(40), license: "Apache-2.0", capability: "fixture.point/1",
  fixtureSha256: "2".repeat(64), nativeSha256: "3".repeat(64), wasmSha256: "4".repeat(64),
  platform: "linux-arm64:wasm32-serial", browser: "fixture-chromium",
};
const criteria: Criteria = {
  target, inputBytes: 0, maxOutputBytes: 16, maxResidentBytes: 1024, maxElapsedMs: 20,
  measurements: { offsetMm: { expected: 5, tolerance: 0.125 } },
};
const run: Observation = {
  target: { ...target }, inputBytes: 0, outputBytes: 16, elapsedMs: 20,
  memory: { method: "resident-peak", bytes: 1024 },
  nativeAgreement: true, topologyValid: true, unchangedRegions: true,
  measurements: { offsetMm: 5.125 },
  recovery: { cancelled: true, refusedOverBudget: true, retried: true },
};

test("accept the boundary but not a different build, source, operation, license or environment", () => {
  expect(evidenceFailures(criteria, run)).toEqual([]);
  for (const key of Object.keys(target)) {
    const changed = { ...run, target: { ...target, [key]: "other" } };
    expect(evidenceFailures(criteria, changed)).toEqual([`target.${key}`]);
  }
  const invalid = { ...target, sourceCommit: "main", wasmSha256: "latest", browser: "" };
  expect(evidenceFailures({ ...criteria, target: invalid }, { ...run, target: invalid }))
    .toEqual(["target.sourceCommit", "target.wasmSha256", "target.browser"]);
});

test("unknown measurements, wrong dimensions, invalid criteria and missing controls fail closed", () => {
  for (const offsetMm of [NaN, Infinity, 5.126, 4.874]) {
    expect(evidenceFailures(criteria, { ...run, measurements: { offsetMm } })).toEqual(["measurements.offsetMm"]);
  }
  expect(evidenceFailures({ ...criteria, measurements: {} }, run)).toEqual(["missing-criteria"]);
  for (const tolerance of [NaN, -1, Infinity]) {
    const measurements = { offsetMm: { expected: 5, tolerance } };
    expect(evidenceFailures({ ...criteria, measurements }, run)).toEqual(["measurements.offsetMm"]);
  }
  const incomplete = {
    ...run, measurements: {}, nativeAgreement: false, topologyValid: false, unchangedRegions: false, recovery: null,
  };
  expect(evidenceFailures(criteria, incomplete)).toEqual([
    "measurements.offsetMm", "nativeAgreement", "topologyValid", "unchangedRegions",
    "recovery.cancelled", "recovery.refusedOverBudget", "recovery.retried",
  ]);
});

test("do not substitute WASM allocation for measured peak memory including copies", () => {
  const invalid = { ...run, inputBytes: 1, outputBytes: 17, elapsedMs: 21, memory: null };
  expect(evidenceFailures(criteria, invalid)).toEqual(["inputBytes", "outputBytes", "elapsedMs", "memory"]);
  expect(evidenceFailures({ ...criteria, maxElapsedMs: Infinity }, run)).toEqual(["elapsedMs"]);
  expect(evidenceFailures(criteria, { ...run, elapsedMs: NaN })).toEqual(["elapsedMs"]);
  for (const bytes of [0, -1, 1025, NaN]) {
    expect(evidenceFailures(criteria, { ...run, memory: { method: "resident-peak", bytes } })).toEqual(["memory"]);
  }
  const memory = { method: "isolated-no-swap-cgroup-peak", bytes: 1000 } as const;
  expect(evidenceFailures(criteria, { ...run, memory })).toEqual([]);
  expect(evidenceFailures(criteria, { ...run, memory: { ...memory, method: "wasm" } as unknown as Observation["memory"] }))
    .toEqual(["memory"]);
});

test("a controlled adapter must recover after resource refusal and mid-job cancellation", async () => {
  const pins = { engine: target.wasmSha256, adapter: "5".repeat(64), extension: "6".repeat(64) };
  const recipe: Recipe = {
    pins, protocol: 1, operation: "fixture.point", version: 1, parameters: { size: 16 }, toleranceMm: 0.125,
    inputs: [], outputs: [{ id: "point", representation: "fixture.xyz" }],
  };
  const started = Promise.withResolvers<void>();
  let opened = 0, disposed = 0;
  const adapter: Adapter = {
    description: { pins, operations: [{ operation: recipe.operation, version: 1, inputs: [], outputs: ["fixture.xyz"] }] },
    requirements: ({ parameters }) => ({ errorMm: 0, workingBytes: 128, outputBytes: parameters["size"]! }),
    open() {
      opened++;
      return {
        async run({ id, recipeSha256 }) {
          if (opened === 1) {
            started.resolve();
            return new Promise<Reply>(() => {});
          }
          const data = new Blob(["[5,0,0]"]);
          return { id, recipeSha256, ok: true, outputs: [{ id: "point", representation: "fixture.xyz", data }] };
        },
        dispose() { disposed++; },
      };
    },
  };
  const client = bindAdapter(adapter, {
    maxInputBytes: 16, maxOutputBytes: 16, maxWorkingBytes: 128, timeoutMs: 1000,
  }, new AbortController().signal);
  const excess = await client.evaluate(JSON.stringify({ ...recipe, parameters: { size: 17 } }), []);
  expect(opened).toBe(0);
  const pending = client.evaluate(JSON.stringify(recipe), []);
  await started.promise;
  client.cancel();
  const interrupted = await pending;
  const retry = await client.evaluate(JSON.stringify(recipe), []);
  expect(disposed).toBe(2);
  const recovery = {
    refusedOverBudget: !excess.ok && excess.reason === "limit",
    cancelled: !interrupted.ok && interrupted.reason === "cancelled",
    retried: retry.ok && await retry.outputs.at(0)?.data.text() === "[5,0,0]",
  };
  expect(evidenceFailures(criteria, { ...run, recovery })).toEqual([]);
});
