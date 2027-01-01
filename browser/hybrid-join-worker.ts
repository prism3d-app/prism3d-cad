import { joinDense } from "@prism3d/cad/attachments";
import { decodeMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import { Evaluator, type Job, type Result } from "@prism3d/cad";
import { meshFormat, runManifold } from "@prism3d/cad/manifold";
import { createPrimitive } from "@prism3d/cad/polygon";
import { encode } from "./hybrid-fixture.ts";

type Join = Parameters<typeof joinDense>;
type Mode = "run" | "cancel" | "stale" | "extra-shell";
type Request = { args: [Join[0], Join[1], Join[2]]; mode: Mode; module: Blob; options?: Join[5] };

async function separateShell(result: Extract<Result, { ok: true }>) {
  const port = result.outputs[0]!;
  const joined = decodeMesh(new Uint8Array(await port.data.arrayBuffer()), 0);
  const extra = createPrimitive({ kind: "box", sizeMm: [1, 1, 1] });
  const points: Mesh["points"] = [...joined.points, ...extra.points.map(([x, y, z]): Point => [x + 1, y + 1, z + 1])];
  const indices = [...joined.indices, ...extra.indices.map(i => i + joined.points.length)];
  const data = encode({ ...joined, points, indices });
  const hash = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
  return { ...result, outputs: [{ ...port, data, bytes: data.size,
    sha256: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("") }] };
}

function localUnion({ args, module }: Request, signal: AbortSignal) {
  const [, { union }, limits] = args;
  const operations = [{ operation: "mesh.union", version: 1, inputs: [meshFormat, meshFormat], outputs: [meshFormat] }];
  // The packed fixture already runs in a disposable worker. Instantiate
  // the locked bridge here rather than loading code in a nested worker.
  const run = (job: Job) => {
    self.postMessage("union-started");
    return runManifold(job, module);
  };
  return new Evaluator({ pins: union.pins, operations }, {
    maxInputBytes: 2 * limits.operandBytes, maxOutputBytes: limits.resultBytes, timeoutMs: 15_000,
  }, run, { grant: signal, check: recipe => recipe.toleranceMm < 0.001 ? "unsupported" : undefined });
}

async function exercise(request: Request) {
  const { args, mode } = request;
  const { signal } = new AbortController();
  let dispatches = 0;
  const result = await joinDense(...args, async (recipe, sources) => {
    dispatches++;
    const client = localUnion(request, signal);
    const reply = await client.evaluate(recipe, sources);
    if (!reply.ok) return reply;
    if (mode === "stale") return { ...reply, provenance: { ...reply.provenance, recipeSha256: "0".repeat(64) } };
    if (mode === "extra-shell") return separateShell(reply);
    return reply;
  }, signal, request.options);
  return { result, dispatches };
}

self.onmessage = async ({ data }: MessageEvent<Request>) => self.postMessage(await exercise(data));
