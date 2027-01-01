import type { Pins } from "@prism3d/cad";
import { denseFitLimits, denseJoinLimits, type DenseJoinPlan, type DenseLocalOptions } from "@prism3d/cad/attachments";
import { fit, fitPlan, miniature, raiseTip } from "./hybrid-dense.ts";
import { encode } from "./hybrid-fixture.ts";
import { invokeJoin, joinSources, signedVolume, type Mounted } from "./hybrid-join.ts";
import { assembled } from "./hybrid-rotated-fit.ts";

type Retained = NonNullable<Extract<Awaited<ReturnType<typeof fit>>, { ok: true }>["retained"]>;
type Figure = Retained["record"]["figure"];
const hash = async (bytes: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  b => b.toString(16).padStart(2, "0")).join("");
const textHash = (text: string) => hash(new TextEncoder().encode(text).buffer);
type JoinReply = Awaited<ReturnType<typeof invokeJoin>>;
type JoinSuccess = Extract<JoinReply["result"], { ok: true }>;

function reuse(cold: DenseLocalOptions, { record, outputs }: Retained, from: Figure): DenseLocalOptions {
  return { binding: cold.binding, prior: { from, approved: record, outputs: [...outputs].reverse() } };
}

function carried(result: { retained?: Retained }, expected: string) {
  if (result.retained?.reusedFrom !== expected) throw Error("Expected exact local reuse");
  return result.retained;
}

function part<T extends { bytes: Uint8Array<ArrayBuffer> }>({ bytes, ...evidence }: T) {
  return { ...evidence, bytes: bytes.toBase64() };
}

function refused(result: "cancelled" | { ok: boolean }) {
  if (result === "cancelled") return result;
  if (result.ok || "retained" in result || "part" in result || "parts" in result) throw Error("Exposed a refused output");
  return result;
}

function loadJoin(result: JoinReply, expectedDispatches: number) {
  if (!result.result.ok || result.dispatches !== expectedDispatches) throw Error(`Wrong joined execution: ${JSON.stringify(result)}`);
  return result.result;
}

function measuredJoin(reply: JoinReply, dispatches: number) {
  const result = loadJoin(reply, dispatches);
  if (!reply.timing) throw Error("Missing join measurement");
  return { result, timing: reply.timing, dispatches };
}

async function changedFoot(figure: Blob, byMm: number) {
  const bytes = await figure.arrayBuffer(), view = new DataView(bytes);
  // The #158 fixture's first sixteen vertices are the bottom of its foot.
  for (let i = 0; i < 16; i++) {
    const z = 8 + 12 * i + 8;
    view.setFloat32(z, view.getFloat32(z, true) + byMm, true);
  }
  return { figure: new Blob([bytes]), sha256: await hash(bytes) };
}

async function joinMisses(
  call: (options: DenseLocalOptions, patch?: Partial<Awaited<ReturnType<typeof joinSources>>["plan"]>) =>
    ReturnType<typeof invokeJoin>,
  options: DenseLocalOptions, edit: Awaited<ReturnType<typeof joinSources>>, base: Awaited<ReturnType<typeof joinSources>>,
  module: Blob,
) {
  const prior = options.prior!;
  const changed = await changedFoot(edit.inputs.figure, -0.125);
  const localEdit = { inputs: { ...edit.inputs, figure: changed.figure },
    plan: { ...edit.plan, figure: { ...edit.plan.figure, sha256: changed.sha256 } } };
  const wrong = { ...prior.outputs[0]!, data: new Blob([new Uint8Array(prior.outputs[0]!.data.size)]) };
  const alteredPlan = async (patch: Partial<typeof edit.plan>) => {
    const response = await call(options, patch);
    if (response.dispatches !== 0) throw Error("Unexpected cold dispatch during a reuse refusal");
    return refused(response.result);
  };
  return {
    lineage: refused((await call({ ...options, prior: { ...prior, from: { ...prior.from, revision: "unrelated" } } })).result),
    selection: refused((await call({ ...options, binding: { ...options.binding, selectionSha256: "0".repeat(64) } })).result),
    gauge: refused((await call({ ...options, binding: { ...options.binding, protectionSha256: "0".repeat(64) } })).result),
    build: await alteredPlan({ union: { ...edit.plan.union, pins: { ...edit.plan.union.pins, adapter: "0".repeat(64) } } }),
    tolerance: await alteredPlan({ union: { ...edit.plan.union, toleranceMm: 0.002 } }),
    collar: await alteredPlan({ seam: { ...edit.plan.seam, name: "renamed-collar" } }),
    protect: await alteredPlan({ requiredProtection: ["mount/seat"] }),
    staleBlob: refused((await call({ ...options, prior: { ...prior, outputs: [wrong] } })).result),
    changedFoot: refused((await invokeJoin(module, localEdit, "run", denseJoinLimits, options)).result),
    remoteInvalid: await alteredPlan({
      output: { ...edit.plan.output, pose: base.plan.output.pose },
    }),
  };
}

function payload(
  inputs: Awaited<ReturnType<typeof joinSources>>["inputs"], module: Blob, first: JoinSuccess, hit: JoinSuccess,
  cold: JoinSuccess, collarVertices: number,
) {
  const retained = first.retained?.outputs[0]?.data.size;
  const replacement = hit.retained?.outputs[0]?.data.size;
  if (!inputs.conversion.ok || retained === undefined || replacement === undefined) throw Error("Missing payload evidence");
  const capFaces = collarVertices - 2;
  return {
    sourceBytes: { brep: inputs.solid.size, converted: inputs.conversion.result.outputs[0]!.data.size, figure: inputs.figure.size },
    engineBytes: module.size, retainedBytes: retained, replacementBytes: replacement,
    collarVertices, capFaces, capIndexBytes: 12 * capFaces,
    operands: cold.work.operandBytes, localOutputBytes: cold.union.bytes, fullOutputBytes: cold.part.bytes.byteLength,
    reservations: { cold: cold.reservation, affected: hit.reservation },
  };
}

async function reuseJoin(module: Blob, mount: Mounted, coldMount: Mounted, pins: Pins, options: DenseLocalOptions) {
  const base = await joinSources(mount, pins);
  const first = loadJoin(await invokeJoin(module, base, "run", denseJoinLimits, options), 1);
  if (!first.retained) throw Error("Missing retained union");
  const tip = await raiseTip(miniature(), await base.inputs.figure.arrayBuffer(), base.plan.figure.sha256);
  const delta = await signedVolume(tip.figure) - await signedVolume(base.inputs.figure);
  const pose = [base.plan.output.pose[0], base.plan.output.pose[1], [24, 17.5, 22.125]] as const;
  const plan: DenseJoinPlan = { ...base.plan, invocation: "join-tip", figure: { ...base.plan.figure, sha256: tip.sha256, revision: "tip" },
    output: { ...base.plan.output, pose, volumeMm3: base.plan.output.volumeMm3 + delta } };
  const edit = { inputs: { ...base.inputs, figure: tip.figure }, plan };
  const previous = reuse(options, first.retained, base.plan.figure);
  const call = (options: DenseLocalOptions, patch?: Partial<typeof plan>) =>
    invokeJoin(module, { ...edit, plan: { ...plan, ...patch } }, "run", denseJoinLimits, options);
  const affected = measuredJoin(await invokeJoin(module, edit, "run", denseJoinLimits, previous, true), 0);
  const { result: hit } = affected;
  if (carried(hit, base.plan.invocation)?.record.key !== first.retained.record.key) throw Error("Changed join local key");
  const measuredCold = measuredJoin(await invokeJoin(module, { inputs: { figure: tip.figure, solid: coldMount.solid,
    conversion: coldMount.conversion }, plan: { ...plan, mount: coldMount.part } }, "run", denseJoinLimits, undefined, true), 1);
  const { result: cold } = measuredCold;
  const misses = await joinMisses(call, previous, edit, base, module);
  // A new conversion of the exact same B-rep still has a different checked
  // invocation. The old local approval cannot silently bind to it.
  const rebound = await invokeJoin(module, { inputs: { figure: tip.figure, solid: coldMount.solid, conversion: coldMount.conversion },
    plan: { ...plan, mount: coldMount.part } }, "run", denseJoinLimits, previous);
  const retry = loadJoin(await call(previous), 0);
  return { source: { bytes: new Uint8Array(await tip.figure.arrayBuffer()).toBase64(), sha256: tip.sha256, rotated: false },
    hit: part(hit.part), cold: part(cold.part), retry: part(retry.part), work: hit.work, coldWork: cold.work,
    misses: { ...misses, rebound: refused(rebound.result) },
    timing: { affected: affected.timing, cold: measuredCold.timing,
      coldDispatches: measuredCold.dispatches, affectedDispatches: affected.dispatches },
    payload: payload(edit.inputs, module, first, hit, cold, plan.seam.ring.length) };
}

function loadFit(result: Awaited<ReturnType<typeof fit>>) {
  if (result === "cancelled" || !result.ok) throw Error(`Reusable fit: ${JSON.stringify(result)}`);
  return result;
}

async function fitMisses(
  run: (options: DenseLocalOptions, patch?: Partial<ReturnType<typeof fitPlan>["attachment"]>) => ReturnType<typeof fit>,
  previous: DenseLocalOptions, inputs: Parameters<typeof fit>[0], plan: ReturnType<typeof fitPlan>, coldMount: Mounted,
) {
  return {
    fit: refused(await run(previous, { clearanceMm: 0.25 })),
    insert: refused(await run(previous, { diameterMm: 4.5 })),
    pose: refused(await fit(inputs, { ...plan, assemblyAxes: [1, 2, 3] }, denseFitLimits, false, false, previous)),
    rebound: refused(await fit({ ...inputs, solid: coldMount.solid, conversion: coldMount.conversion },
      { ...plan, mount: coldMount.part }, denseFitLimits, false, false, previous)),
    cancelled: refused(await fit(inputs, plan, denseFitLimits, true, false, previous)),
  };
}

async function reuseFit(
  mount: Mounted, coldMount: Mounted, options: DenseLocalOptions, kind: "magnets" | "pin", controls: boolean,
) {
  const mesh = miniature(), figure = encode(mesh), bytes = await figure.arrayBuffer(), sha256 = await hash(bytes);
  const inputs = { figure, solid: mount.solid, conversion: mount.conversion };
  const start = assembled(fitPlan(mount.part, sha256));
  const base = { ...start, invocation: `first-${kind}`, attachment: { ...start.attachment, kind } };
  const first = loadFit(await fit(inputs, base, denseFitLimits, false, false, options));
  if (!first.retained) throw Error("Missing retained fit");
  const tip = await raiseTip(mesh, bytes, sha256);
  const plan = { ...base, invocation: `tip-${kind}`, figure: { ...base.figure, sha256: tip.sha256, revision: "tip" } };
  const edit = { ...inputs, figure: tip.figure };
  const previous = reuse(options, first.retained, base.figure);
  const run = (options: DenseLocalOptions, patch?: Partial<typeof plan.attachment>) =>
    fit(edit, { ...plan, attachment: { ...plan.attachment, ...patch } }, denseFitLimits, false, false, options);
  const hit = loadFit(await run(previous));
  if (carried(hit, base.invocation)?.record.key !== first.retained.record.key) throw Error("Changed fit local key");
  const cold = loadFit(await fit({ ...edit, solid: coldMount.solid, conversion: coldMount.conversion }, { ...plan, mount: coldMount.part }));
  const misses = controls ? await fitMisses(run, previous, edit, plan, coldMount) : null;
  const retry = controls ? loadFit(await run(previous)) : hit;
  return { source: { bytes: new Uint8Array(await tip.figure.arrayBuffer()).toBase64(), sha256: tip.sha256, rotated: true },
    hit: hit.parts.map(part), cold: cold.parts.map(part), retry: retry.parts.map(part), work: hit.work, coldWork: cold.work,
    clearance: hit.clearanceLowerMm, coldClearance: cold.clearanceLowerMm, misses };
}

export async function denseReuse(mount: Mounted, coldMount: Mounted, pins: Pins, builderSha256: string) {
  if (mount.part.conversionId === coldMount.part.conversionId || mount.part.sha256 !== coldMount.part.sha256
    || mount.part.recipeJson !== coldMount.part.recipeJson) throw Error("Expected an independent cold conversion of identical sources");
  const options = { binding: { builderSha256, selectionSha256: await textHash("figure/collar"),
    protectionSha256: await textHash("no-required-interfaces") } };
  const start = performance.now();
  const module = await (await fetch("/boolean.wasm")).blob();
  const moduleMs = performance.now() - start;
  return {
    moduleMs, join: await reuseJoin(module, mount, coldMount, pins, options),
    magnets: await reuseFit(mount, coldMount, options, "magnets", true),
    pin: await reuseFit(mount, coldMount, options, "pin", false),
  };
}
