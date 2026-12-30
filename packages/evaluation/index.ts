import {
  failures, identifier, negotiate, sha256, type ConstraintConflict, type Description, type Evaluated, type Failure,
  type Job, type Output, type Recipe, type Reply, type Result,
} from "./protocol";
import { Retained } from "./retained";

export { placePointMm } from "./protocol";
export type { ConstraintConflict, Description, Evaluated, Invocation, Job, Output, Pins, Placement, Port, Recipe,
  Refusal, Repair, Reply, Result, Signature, Source } from "./protocol";

export interface Limits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly timeoutMs: number;
  /** Binary output retention for rebuild(), disabled by default. */
  readonly maxRetainedBytes?: number;
}

export interface Admission {
  readonly grant: AbortSignal;
  readonly check: (recipe: Recipe) => Failure | undefined;
}

type Inputs = readonly (Blob | undefined)[];

function snapshotSources(sources: Inputs, count: number, budget: number) {
  if (!Array.isArray(sources) || sources.length !== count) return "invalid-request";
  const snapshot: Blob[] = [];
  for (const source of sources) {
    if (source === undefined) return "missing-input";
    if (!(source instanceof Blob)) return "invalid-request";
    const data = Blob.prototype.slice.call(source);
    budget -= data.size;
    if (budget < 0) return "limit";
    snapshot.push(data);
  }
  return snapshot;
}

async function verifySources(recipe: Recipe, sources: readonly Blob[], signal: AbortSignal): Promise<boolean> {
  for (const [index, input] of recipe.inputs.entries()) {
    signal.throwIfAborted();
    const source = sources[index];
    if (!source || source.size !== input.bytes || await sha256(await source.arrayBuffer()) !== input.sha256) return false;
  }
  return true;
}

function conflictIds(references: unknown, requested: readonly string[]) {
  if (!Array.isArray(references)) return;
  const count = references.length;
  if (!count || count > 64) return;
  const checked = new Set<string>();
  for (let i = 0; i < count; i++) {
    const id = references[i];
    if (!requested.includes(id) || checked.has(id)) return;
    checked.add(id);
  }
  return [...checked];
}

function conflict(recipe: Recipe, reply: ConstraintConflict): Result {
  const invalid = { ok: false, reason: "invalid-result" } as const;
  if (recipe.operation !== "sketch.solve" || recipe.version !== 1) return invalid;
  const { inputId } = reply;
  const source = recipe.inputs.find(input => input.id === inputId);
  const references = source && conflictIds(reply.references, source.references);
  if (!references) return invalid;
  return { ok: false, reason: "constraint-conflict", inputId, references };
}

function refusal(recipe: Recipe, reply: Extract<Reply, { ok: false }>): Result {
  const { reason } = reply;
  switch (reason) {
    case "constraint-conflict":
      return conflict(recipe, reply);
    case "missing-reference":
    case "ambiguous-reference":
    case "invalid-feature":
    case "split-reference": {
      const { inputId, reference } = reply;
      const source = recipe.inputs.find(input => input.id === inputId);
      if (!source?.references.includes(reference)) return { ok: false, reason: "invalid-result" };
      return { ok: false, reason, inputId, reference };
    }
    default:
      return { ok: false, reason: failures.includes(reason) ? reason : "invalid-result" };
  }
}

function outputBlob(recipe: Recipe, output: Output): Blob | undefined {
  const port = recipe.outputs.find(p => p.id === output?.id);
  if (!port || port.representation !== output.representation || !(output.data instanceof Blob)) return;
  const data = Blob.prototype.slice.call(output.data);
  return data.size ? data : undefined;
}

function collect(recipe: Recipe, reply: Extract<Reply, { ok: true }>, budget: number) {
  // Capture the complete set before yielding. An executor's order is not body identity.
  if (!Array.isArray(reply.outputs) || reply.outputs.length !== recipe.outputs.length) {
    return "invalid-result";
  }
  const blobs = new Map<string, Blob>();
  for (const output of reply.outputs) {
    const data = outputBlob(recipe, output);
    if (!data || blobs.has(output.id)) return "invalid-result";
    budget -= data.size;
    if (budget < 0) return "limit";
    blobs.set(output.id, data);
  }
  return blobs;
}

async function receipt(job: Job, blobs: Map<string, Blob>, retain: boolean): Promise<Result> {
  const { id, recipeSha256, recipe, signal } = job;
  const outputs: Evaluated[] = [];
  for (const port of recipe.outputs) {
    signal.throwIfAborted();
    // A tiny result slice can point into a huge parent. Keep only the exact
    // verified range, not the adapter's backing store.
    const blob = blobs.get(port.id)!;
    const bytes = await blob.arrayBuffer();
    const digest = await sha256(bytes);
    const data = retain ? new Blob([bytes]) : blob;
    outputs.push({ ...port, data, space: "design", units: "mm", bytes: data.size, sha256: digest });
  }
  return { ok: true, provenance: { id, recipeSha256, recipe }, outputs };
}

async function accept(job: Job, reply: Reply, budget: number, retain: boolean): Promise<Result> {
  if (!reply || typeof reply !== "object") return { ok: false, reason: "invalid-result" };
  if (reply.id !== job.id || reply.recipeSha256 !== job.recipeSha256) return { ok: false, reason: "stale" };
  if (reply.ok === false) return refusal(job.recipe, reply);
  if (reply.ok !== true) return { ok: false, reason: "invalid-result" };
  const blobs = collect(job.recipe, reply, budget);
  if (typeof blobs === "string") return { ok: false, reason: blobs };
  return receipt(job, blobs, retain);
}

/** One replaceable invocation per instance. Use a separate instance for comparison. */
export class Evaluator {
  readonly #description: Description;
  readonly #limits: Limits;
  readonly #execute: (job: Job) => Promise<Reply>;
  readonly #admission: Admission | undefined;
  readonly #retained: Retained;
  #active: { controller: AbortController; step: string | undefined } | undefined;

  constructor(description: Description, limits: Limits, execute: (job: Job) => Promise<Reply>, admission?: Admission) {
    const { maxInputBytes, maxOutputBytes, timeoutMs } = limits;
    if (![maxInputBytes, maxOutputBytes, timeoutMs].every(n => Number.isSafeInteger(n) && n > 0)
      || timeoutMs > 2_147_483_647) throw new RangeError("Invalid CAD evaluation limits");
    this.#description = structuredClone(description);
    this.#limits = { maxInputBytes, maxOutputBytes, timeoutMs };
    this.#execute = execute;
    this.#admission = admission && { grant: admission.grant, check: admission.check.bind(admission) };
    this.#retained = new Retained(limits.maxRetainedBytes ?? 0, admission?.grant);
  }

  describe(): Description {
    return structuredClone(this.#description);
  }

  cancel(): void {
    this.#active?.controller.abort("cancelled");
  }

  get retainedBytes() { return this.#retained.bytes; }

  /** Drop a removed step or all retained outputs. A late reply cannot restore them. */
  release(step?: string): void {
    this.#retained.release(step);
    if (this.#active?.step !== undefined && (step === undefined || this.#active.step === step)) this.cancel();
  }

  /** Always execute cold, even if a rebuild of the same recipe was retained. */
  evaluate(json: string, sources: readonly Blob[]): Promise<Result> {
    return this.#start(undefined, json, sources);
  }

  /** Reuse only after matching the whole recipe and verifying every dependency. */
  rebuild(step: string, json: string, sources: Inputs): Promise<Result> {
    if (!identifier(step)) {
      this.cancel();
      return Promise.resolve({ ok: false, reason: "invalid-request" });
    }
    return this.#start(step, json, sources);
  }

  async #start(step: string | undefined, json: string, sources: Inputs): Promise<Result> {
    const previous = this.#active?.controller;
    const current = new AbortController();
    const { signal } = current;
    this.#active = { controller: current, step };
    const stopped = new Promise<Result>(resolve => {
      signal.addEventListener("abort", () => resolve({ ok: false, reason: signal.reason }), { once: true });
    });
    const timer = setTimeout(() => current.abort("timeout"), this.#limits.timeoutMs);
    const grant = this.#admission?.grant;
    const withdraw = () => current.abort("withdrawn");
    grant?.addEventListener("abort", withdraw, { once: true });
    try {
      previous?.abort("cancelled");
      if (grant?.aborted) return { ok: false, reason: "withdrawn" };
      // Stop waiting even if a host executor ignores cancellation or never replies.
      const work = this.#run(step, json, sources, signal);
      const result = await Promise.race([stopped, work]);
      if (signal.aborted) return { ok: false, reason: signal.reason };
      if (step) this.#retained.commit(step, result);
      return result;
    } catch {
      return { ok: false, reason: signal.aborted ? signal.reason : "failed" };
    } finally {
      grant?.removeEventListener("abort", withdraw);
      clearTimeout(timer);
      if (this.#active?.controller === current) this.#active = undefined;
    }
  }

  async #run(step: string | undefined, json: string, sources: Inputs, signal: AbortSignal): Promise<Result> {
    signal.throwIfAborted();
    const recipe = negotiate(json, this.#description);
    if (typeof recipe === "string") return { ok: false, reason: recipe };
    const refusal = this.#admission?.check(structuredClone(recipe));
    if (refusal) return { ok: false, reason: refusal };
    signal.throwIfAborted();
    const snapshot = snapshotSources(sources, recipe.inputs.length, this.#limits.maxInputBytes);
    if (typeof snapshot === "string") return { ok: false, reason: snapshot };
    if (!await verifySources(recipe, snapshot, signal)) return { ok: false, reason: "source-mismatch" };
    const recipeSha256 = await sha256(new TextEncoder().encode(json));
    signal.throwIfAborted();
    const job = { id: crypto.randomUUID(), recipeSha256, recipe, sources: snapshot, signal };
    return this.#dispatch(job, step);
  }

  async #dispatch(job: Job, step: string | undefined): Promise<Result> {
    const retain = step !== undefined && this.#retained.enabled;
    if (retain) {
      const hit = this.#retained.lookup(step, job);
      if (hit) return hit;
    }
    const { recipe, signal } = job;
    const reply = await this.#execute({ ...job, recipe: structuredClone(recipe) });
    signal.throwIfAborted();
    return accept(job, reply, this.#limits.maxOutputBytes, retain);
  }
}
