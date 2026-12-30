import {
  negotiate, type Description, type Evaluated, type Failure, type Job, type Output, type Recipe, type Reply, type Result,
} from "./protocol";

export { placePointMm } from "./protocol";
export type { Description, Evaluated, Invocation, Job, Output, Pins, Placement, Port, Recipe,
  Refusal, Repair, Reply, Result, Signature, Source } from "./protocol";

export interface Limits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly timeoutMs: number;
}

export interface Admission {
  readonly grant: AbortSignal;
  readonly check: (recipe: Recipe) => Failure | undefined;
}

async function sha256(bytes: BufferSource): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function snapshotSources(sources: readonly Blob[], count: number, budget: number) {
  if (!Array.isArray(sources) || sources.length !== count) return "invalid-request";
  const snapshot: Blob[] = [];
  for (const source of sources) {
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

function refusal(recipe: Recipe, reply: Extract<Reply, { ok: false }>): Result {
  const { reason } = reply;
  switch (reason) {
    case "missing-reference":
    case "ambiguous-reference":
    case "split-reference": {
      const { inputId, reference } = reply;
      const source = recipe.inputs.find(input => input.id === inputId);
      if (!source?.references.includes(reference)) return { ok: false, reason: "invalid-result" };
      return { ok: false, reason, inputId, reference };
    }
    case "unsupported":
    case "unavailable":
    case "withdrawn":
    case "failed":
    case "limit":
      return { ok: false, reason };
    default:
      return { ok: false, reason: "invalid-result" };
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

async function receipt(job: Job, blobs: Map<string, Blob>): Promise<Result> {
  const { id, recipeSha256, recipe, signal } = job;
  const outputs: Evaluated[] = [];
  for (const port of recipe.outputs) {
    signal.throwIfAborted();
    const data = blobs.get(port.id)!;
    const digest = await sha256(await data.arrayBuffer());
    outputs.push({ ...port, data, space: "design", units: "mm", bytes: data.size, sha256: digest });
  }
  return { ok: true, provenance: { id, recipeSha256, recipe }, outputs };
}

async function accept(job: Job, reply: Reply, budget: number): Promise<Result> {
  if (!reply || typeof reply !== "object") return { ok: false, reason: "invalid-result" };
  if (reply.id !== job.id || reply.recipeSha256 !== job.recipeSha256) return { ok: false, reason: "stale" };
  if (reply.ok === false) return refusal(job.recipe, reply);
  if (reply.ok !== true) return { ok: false, reason: "invalid-result" };
  const blobs = collect(job.recipe, reply, budget);
  if (typeof blobs === "string") return { ok: false, reason: blobs };
  return receipt(job, blobs);
}

/** One replaceable invocation per instance. Use a separate instance for comparison. */
export class Evaluator {
  readonly #description: Description;
  readonly #limits: Limits;
  readonly #execute: (job: Job) => Promise<Reply>;
  readonly #admission: Admission | undefined;
  #active: AbortController | undefined;

  constructor(description: Description, limits: Limits, execute: (job: Job) => Promise<Reply>, admission?: Admission) {
    const { maxInputBytes, maxOutputBytes, timeoutMs } = limits;
    if (![maxInputBytes, maxOutputBytes, timeoutMs].every(n => Number.isSafeInteger(n) && n > 0)
      || timeoutMs > 2_147_483_647) throw new RangeError("Invalid CAD evaluation limits");
    this.#description = structuredClone(description);
    this.#limits = { maxInputBytes, maxOutputBytes, timeoutMs };
    this.#execute = execute;
    this.#admission = admission && { grant: admission.grant, check: admission.check.bind(admission) };
  }

  describe(): Description {
    return structuredClone(this.#description);
  }

  cancel(): void {
    this.#active?.abort("cancelled");
  }

  async evaluate(json: string, sources: readonly Blob[]): Promise<Result> {
    const previous = this.#active;
    const current = new AbortController();
    const { signal } = current;
    this.#active = current;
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
      const work = this.#run(json, sources, signal);
      const result = await Promise.race([stopped, work]);
      return signal.aborted ? { ok: false, reason: signal.reason } : result;
    } catch {
      return { ok: false, reason: signal.aborted ? signal.reason : "failed" };
    } finally {
      grant?.removeEventListener("abort", withdraw);
      clearTimeout(timer);
      if (this.#active === current) this.#active = undefined;
    }
  }

  async #run(json: string, sources: readonly Blob[], signal: AbortSignal): Promise<Result> {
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
    const reply = await this.#execute({ ...job, recipe: structuredClone(recipe) });
    signal.throwIfAborted();
    return accept(job, reply, this.#limits.maxOutputBytes);
  }
}
