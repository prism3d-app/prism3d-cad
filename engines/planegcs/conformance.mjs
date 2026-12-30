// Run after build.sh; ordinary unit tests need no downloaded dependencies.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bindAdapter } from "@prism3d/cad/adapter";
import { planeGcsAdapter, runPlaneGcs, sketchFormat, solutionFormat } from "@prism3d/cad/planegcs";
import { cases, nativeRequests } from "./cases.mjs";

const hash = bytes => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const wasm = readFileSync("target/planegcs/solver.wasm");
const pins = { engine: hash(wasm), adapter: "1".repeat(64), extension: "2".repeat(64) };
const lock = readFileSync("engines/planegcs/artifacts.sha256", "utf8").split("\n");
expect(lock.filter(line => line.endsWith("  solver.wasm"))).toEqual([`${pins.engine}  solver.wasm`]);
const approved = new Blob([wasm]);
const limits = { maxInputBytes: 32768, maxOutputBytes: 8192, maxWorkingBytes: 33554432, timeoutMs: 5000 };

test("native comparison and browser matrix use the reviewed request stream", () => {
  const inputs = readFileSync("engines/planegcs/inputs.sha256", "utf8").split("\n");
  expect(inputs).toContain(`${hash(nativeRequests())}  requests.bin`);
});

function evaluate(client, { points, lines, constraints, parameters }, translation) {
  const source = JSON.stringify({ points, lines, constraints, translation });
  const references = [...points, ...lines ?? [], ...constraints].map(([id]) => id);
  if (translation) references.push(translation[0]);
  const recipe = {
    protocol: 1, operation: "sketch.solve", version: 1, pins, parameters, toleranceMm: 1e-7,
    inputs: [{
      id: "profile", representation: sketchFormat, space: "design", units: "mm", references,
      bytes: Buffer.byteLength(source), sha256: hash(source),
    }],
    outputs: [{ id: "solved", representation: solutionFormat }],
  };
  return client.evaluate(JSON.stringify(recipe), [new Blob([source])]);
}

function createClient(grant, dispose) {
  const adapter = planeGcsAdapter(pins, () => ({
    async postMessage(request) {
      const data = await runPlaneGcs(structuredClone(request), approved);
      this.onmessage({ data });
    },
    terminate: dispose,
  }));
  return bindAdapter(adapter, limits, grant.signal);
}

test("the pinned worker refuses conflicts, retries from the same source and disposes each session", async () => {
  let disposed = 0;
  const grant = new AbortController();
  const client = createClient(grant, () => { disposed++; });
  for (const example of cases) {
    const result = await evaluate(client, example);
    if (example.conflict) {
      expect(result).toEqual({ ok: false, reason: "constraint-conflict", inputId: "profile", references: example.conflict });
    } else {
      expect(result.ok).toBe(true);
      expect(JSON.parse(await result.outputs[0].data.text()).freedom).toEqual(example.freedom);
    }
  }
  const [free, vertical] = cases;
  expect(await evaluate(client, vertical, ["goal", "exact", 7, 2])).toEqual({
    ok: false, reason: "constraint-conflict", inputId: "profile", references: ["goal", "anchor-x"],
  });
  expect(await evaluate(client, cases[2], ["goal", "exact", 0, 2])).toEqual({
    ok: false, reason: "constraint-conflict", inputId: "profile", references: ["goal", "anchor-y"],
  });
  expect(await evaluate(client, vertical, ["goal", "project", 7, 0])).toEqual({
    ok: false, reason: "constraint-conflict", inputId: "profile", references: ["goal", "anchor-x"],
  });
  expect(await evaluate(client, free, ["goal", "project", 10000, 0])).toEqual({ ok: false, reason: "failed" });
  const retry = await evaluate(client, vertical, ["goal", "project", 7, 2]);
  expect(JSON.parse(await retry.outputs[0].data.text()).displacement).toEqual([0, 2]);
  grant.abort();
  expect(await evaluate(client, free)).toEqual({ ok: false, reason: "withdrawn" });
  expect(disposed).toBe(cases.length + 5);
});

test("a single horizontal constraint preserves three freedoms and a free line translates", async () => {
  const client = createClient(new AbortController(), () => {});
  const result = await evaluate(client, {
    points: [["p", 1, 3], ["q", 7, 3]], constraints: [["axis", "horizontal", "p", "q"]], parameters: {},
  }, ["drag", "exact", 2, -1]);
  expect(result.ok).toBe(true);
  expect(JSON.parse(await result.outputs[0].data.text())).toEqual({
    points: [["p", 3, 2], ["q", 9, 2]], freedom: { across: true, up: true, internal: 1 },
    maxResidualMm: 0, displacement: [2, -1],
  });
});

test("opposite traversal, redundant parallel gaps and a free component keep the same motion", async () => {
  const client = createClient(new AbortController(), () => {});
  const sketch = {
    points: [["a", 1, 1], ["b", 4, 1], ["c", 5, 3], ["d", 2, 3]],
    lines: [["lower", "a", "b"], ["upper", "c", "d"]],
    constraints: [["space", "gap", "lower", "upper", "offset"]],
    parameters: { offset: 2 },
  };
  for (const extra of [[], [["redundant", "gap", "upper", "lower", "offset"]]]) {
    const request = { ...sketch, constraints: [...sketch.constraints, ...extra] };
    const result = await evaluate(client, request, ["move", "exact", -1, 5]);
    expect(result.ok).toBe(true);
    expect(JSON.parse(await result.outputs[0].data.text())).toEqual({
      points: [["a", 0, 6], ["b", 3, 6], ["c", 4, 8], ["d", 1, 8]],
      freedom: { across: true, up: true, internal: 4 }, maxResidualMm: 0, displacement: [-1, 5],
    });
  }
});

test("a collapsed authored line is not a solution even when all its scalar equations hold", async () => {
  const client = createClient(new AbortController(), () => {});
  const sketch = {
    points: [["a", 0, 0], ["b", 5, 0]], lines: [["segment", "a", "b"]],
    constraints: [["axis", "horizontal", "a", "b"], ["span", "dx", "a", "b", "w"]],
    parameters: { w: 0 },
  };
  expect(await evaluate(client, sketch)).toEqual({ ok: false, reason: "failed" });
  expect((await evaluate(client, { ...sketch, parameters: { w: 5 } })).ok).toBe(true);
});

test("the gap and parallel equations remain independent across segment scales and pair orders", async () => {
  const client = createClient(new AbortController(), () => {});
  for (const length of [0.000002, 1]) {
    for (const pair of [["short", "long"], ["long", "short"]]) {
      const points = [["a", 0, 0], ["b", length, 0], ["c", 10000, 1], ["d", -10000, 1]];
      const result = await evaluate(client, {
        points, lines: [["short", "a", "b"], ["long", "c", "d"]],
        constraints: [["spacing", "gap", ...pair, "offset"]], parameters: { offset: 1 },
      });
      expect(result.ok).toBe(true);
      expect(JSON.parse(await result.outputs[0].data.text())).toEqual({
        points, freedom: { across: true, up: true, internal: 4 }, maxResidualMm: 0, displacement: [0, 0],
      });
    }
  }
});
