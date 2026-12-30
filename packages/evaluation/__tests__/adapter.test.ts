import { expect, test } from "bun:test";
import { placePointMm, type Job, type Recipe, type Reply } from "@prism3d/cad";
import { bindAdapter, type Adapter, type Session } from "@prism3d/cad/adapter";
import { centredOpeningMm } from "@prism3d/cad/qualification";

const limits = { maxInputBytes: 16, maxOutputBytes: 32, maxWorkingBytes: 256, timeoutMs: 1000 };
const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
const point = "fixture.xyz-json";
const source = new Blob(["[1,2,3]"]);
const placement: Recipe = {
  protocol: 1, pins, operation: "fixture.place", version: 1, parameters: {}, toleranceMm: 0.01,
  inputs: [{
    id: "foot", representation: point, space: "local", units: "cm", references: [], bytes: 7,
    sha256: "a615eeaee21de5179de080de8c3052c8da901138406ba71c38c032845f7d54f4",
    transform: [0, -1, 0, 12, 1, 0, 0, 8, 0, 0, 1, 1],
  }],
  outputs: [{ id: "mount", representation: point }],
};
const opening: Recipe = {
  protocol: 1, pins: { ...pins, engine: "d".repeat(64) }, operation: "fixture.opening", version: 2,
  inputs: [], outputs: [{ id: "diameter", representation: "fixture.mm" }],
  parameters: { sides: 4, diameterMm: 10 }, toleranceMm: 0.01,
};
const need = { errorMm: 0.01, workingBytes: 256, outputBytes: 32 };

function reply(job: Job, data: Blob): Reply {
  return { id: job.id, recipeSha256: job.recipeSha256, ok: true, outputs: [{ ...job.recipe.outputs[0]!, data }] };
}

const place: Adapter = {
  description: { pins, operations: [{ operation: placement.operation, version: 1, inputs: [point], outputs: [point] }] },
  requirements: recipe => Object.keys(recipe.parameters).length === 0 ? need : null,
  open: () => ({
    async run(job) {
      const [input] = job.recipe.inputs;
      const [bytes] = job.sources;
      if (!input || !bytes) throw new Error("Missing point input");
      const world = placePointMm(input, JSON.parse(await bytes.text()));
      return reply(job, new Blob([JSON.stringify(world)]));
    },
    dispose() {},
  }),
};

const measure: Adapter = {
  description: {
    pins: opening.pins,
    operations: [{ operation: opening.operation, version: 2, inputs: [], outputs: ["fixture.mm"] }],
  },
  requirements: ({ parameters: p }) => p["diameterMm"]! > 0 && p["sides"]! >= 3 && Number.isSafeInteger(p["sides"])
    ? { errorMm: 0.001, workingBytes: 64, outputBytes: 32 } : null,
  open: () => ({
    async run(job) {
      const p = job.recipe.parameters;
      return reply(job, new Blob([String(centredOpeningMm(p["diameterMm"]!, p["sides"]!))]));
    },
    dispose() {},
  }),
};

// Exercise each fixture through the same caller; no direct calls to engine internals.
for (const fixture of [
  { adapter: place, recipe: placement, sources: [source], expected: "[-8,18,31]" },
  { adapter: measure, recipe: opening, sources: [], expected: String(Math.sqrt(50)) },
]) {
  const { adapter, recipe, sources, expected } = fixture;
  const text = JSON.stringify(recipe);
  const bind = (run?: Session["run"]) => {
    const grant = new AbortController();
    const events: string[] = [];
    const client = bindAdapter({
      ...adapter,
      open(budget) {
        events.push("open");
        const session = adapter.open(budget);
        return {
          run(job) {
            events.push("run");
            return run ? run(job) : session.run(job);
          },
          dispose() {
            events.push("dispose");
            session.dispose();
          },
        };
      },
    }, limits, grant.signal);
    return { grant, events, client, evaluate: () => client.evaluate(text, sources) };
  };

  test(`${recipe.operation}: probe, refuse incompatible calls and recover`, async () => {
    const { events, client, evaluate } = bind();
    expect(client.describe()).toEqual(adapter.description);
    for (const change of [{ version: 3 }, { parameters: { wrong: 1 } }, { toleranceMm: 0.0001 }]) {
      expect(await client.evaluate(JSON.stringify({ ...recipe, ...change }), sources))
        .toEqual({ ok: false, reason: "unsupported" });
    }
    expect(events).toEqual([]);
    const result = await evaluate();
    expect(events).toEqual(["open", "run", "dispose"]);
    if (!result.ok) throw new Error(result.reason);
    const output = result.outputs.find(port => port.id === recipe.outputs[0]!.id);
    const bytes = await output?.data.text();
    if (recipe === opening) expect(Number(bytes)).toBeCloseTo(Math.sqrt(50), 12);
    else expect(bytes).toBe(expected);
  });

  test(`${recipe.operation}: dispose on wrong identity, invalid output, exception and success`, async () => {
    let attempt = 0;
    const { events, evaluate } = bind(async job => {
      switch (++attempt) {
        case 1: return { ...reply(job, source), id: "wrong" };
        case 2: return reply(job, new Blob([]));
        case 3: throw new Error("trap");
        default: return reply(job, new Blob([expected]));
      }
    });
    for (const reason of ["stale", "invalid-result", "failed"] as const) {
      expect(await evaluate()).toEqual({ ok: false, reason });
    }
    expect((await evaluate()).ok).toBe(true);
    expect(events).toEqual(Array(4).fill(["open", "run", "dispose"]).flat());
  });

  for (const reason of ["withdrawn", "cancelled"] as const) {
    test(`${recipe.operation}: ${reason} during execution disposes exactly once, even with late bytes`, async () => {
      const started = Promise.withResolvers<Job>();
      const late = Promise.withResolvers<Reply>();
      const { grant, client, events, evaluate } = bind(job => {
        started.resolve(job);
        return late.promise;
      });
      const pending = evaluate();
      const job = await started.promise;
      if (reason === "withdrawn") grant.abort();
      else client.cancel();
      expect(await pending).toEqual({ ok: false, reason });
      expect(job.signal.aborted).toBe(true);
      expect(events).toEqual(["open", "run", "dispose"]);
      late.resolve(reply(job, source));
      if (reason === "withdrawn") expect(await evaluate()).toEqual({ ok: false, reason });
      expect((await bind().evaluate()).ok).toBe(true);
      expect(events).toEqual(["open", "run", "dispose"]);
    });
  }
}

test("accuracy and capacity refusal precede source access and session creation", async () => {
  const unopened = { ...place, open(): never { throw new Error("must not open"); } };
  const grant = new AbortController();
  expect(() => bindAdapter(place, { ...limits, maxWorkingBytes: -1 }, grant.signal)).toThrow(RangeError);
  for (const [change, reason] of [
    [{ errorMm: 0.02 }, "unsupported"], [{ errorMm: NaN }, "failed"],
    [{ workingBytes: 257 }, "limit"], [{ outputBytes: 33 }, "limit"], [{ outputBytes: -1 }, "failed"],
  ] as const) {
    const adapter = { ...unopened, requirements: () => ({ ...need, ...change }) };
    const client = bindAdapter(adapter, limits, grant.signal);
    // A missing binary would otherwise give invalid-request.
    expect(await client.evaluate(JSON.stringify(placement), [])).toEqual({ ok: false, reason });
  }
});

test("withdrawal while opening immediately releases the session without running", async () => {
  const grant = new AbortController();
  const events: string[] = [];
  const client = bindAdapter({
    ...place,
    open() {
      grant.abort();
      return {
        async run() { events.push("run"); throw new Error(); },
        dispose() { events.push("dispose"); },
      };
    },
  }, limits, grant.signal);
  expect(await client.evaluate(JSON.stringify(placement), [source])).toEqual({ ok: false, reason: "withdrawn" });
  expect(events).toEqual(["dispose"]);
});

test("timeout disposes a hung session without waiting for the engine", async () => {
  let disposed = 0;
  const client = bindAdapter({
    ...place,
    open: () => ({
      run: () => new Promise<Reply>(() => {}),
      dispose() { disposed++; },
    }),
  }, { ...limits, timeoutMs: 100 }, new AbortController().signal);
  expect(await client.evaluate(JSON.stringify(placement), [source])).toEqual({ ok: false, reason: "timeout" });
  expect(disposed).toBe(1);
});
