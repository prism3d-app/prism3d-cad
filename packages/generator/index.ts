import {
  hash, sameBuild, sha256, signature, supports, validPins, type Description, type Pins, type Recipe,
} from "../evaluation/protocol";
import { parse, type Declaration, type Values } from "./declaration";
import { checkValues, complete, prepare, readReply, resolveInputs, substitute, type InvalidFields } from "./expansion";

export { discover } from "./declaration";
export type { Declaration, Dependency, Discovery, Parameter, Step, Values } from "./declaration";

export interface Pin {
  readonly command: string;
  readonly version: number;
  readonly declarationSha256: string;
  readonly packageSha256: string;
  readonly buildSha256: string;
}

export interface Selection {
  readonly pin: Pin;
  readonly provider: Description;
}

export interface Limits {
  readonly maxSteps: number;
  readonly maxOutputBytes: number;
  readonly timeoutMs: number;
}

export interface Invocation {
  readonly id: string;
  readonly requestSha256: string;
}

export interface Job extends Invocation {
  readonly pin: Pin;
  readonly pins: Pins;
  readonly values: Values;
  readonly signal: AbortSignal;
}

/** The trusted host forwards only bounded JSON from its isolated runner. */
export interface Reply extends Invocation {
  readonly json: string;
}

export type Preview =
  | { ok: true; provenance: Omit<Job, "signal">; recipes: readonly Recipe[] }
  | InvalidFields
  | { ok: false; reason: "invalid-declaration" | "invalid-input" | "unsupported" | "unavailable"
      | "cancelled" | "timeout" | "failed" | "stale" | "limit" | "invalid-result" };

type Current = () => Selection | undefined;
type Executor = (job: Job) => Promise<Reply>;

function available({ pin, pins }: Pick<Job, "pin" | "pins">, current: Selection): boolean {
  if (!sameBuild(pins, current.provider.pins)) return false;
  return pin.command === current.pin.command && pin.version === current.pin.version
    && pin.declarationSha256 === current.pin.declarationSha256
    && pin.packageSha256 === current.pin.packageSha256 && pin.buildSha256 === current.pin.buildSha256;
}

function checkSelection(result: Preview, current: Current): Preview {
  if (!result.ok) return result;
  const latest = current();
  if (!latest || !available(result.provenance, latest)) return { ok: false, reason: "unavailable" };
  if (!result.recipes.every(r => supports(latest.provider.operations, signature(r)))) {
    return { ok: false, reason: "unsupported" };
  }
  return result;
}

function validate(json: string, edits: Values, sources: string, maxSteps: number, current: Current) {
  const command = parse(json);
  if ("ok" in command) return command;
  if (command.dependencies.length > maxSteps) return { ok: false, reason: "limit" } as const;
  const checked = checkValues(command, edits);
  if (!checked.ok) return checked;
  const inputs = resolveInputs(command, sources);
  if (typeof inputs === "string") return { ok: false, reason: inputs } as const;
  const selected = current();
  if (!selected) return { ok: false, reason: "unavailable" } as const;
  if (selected.pin.command !== command.command || selected.pin.version !== command.version) {
    return { ok: false, reason: "unsupported" } as const;
  }
  return { ok: true, command, inputs, values: checked.values, selected } as const;
}

async function identify(selected: Selection, json: string, values: Values, sources: string) {
  // Snapshot only public identity fields. A host binding may carry private state.
  const { command, version, declarationSha256, packageSha256, buildSha256 } = selected.pin;
  const pin = { command, version, declarationSha256, packageSha256, buildSha256 };
  const pins = { ...selected.provider.pins };
  if (!hash(packageSha256) || !hash(buildSha256) || !validPins(pins)) return;
  const encoder = new TextEncoder();
  if (declarationSha256 !== await sha256(encoder.encode(json))) return;
  const request = { pin, pins, values };
  const requestSha256 = await sha256(encoder.encode(JSON.stringify([request, sources])));
  return { ...request, requestSha256, id: crypto.randomUUID() };
}

/** One candidate at a time. Never stores a design or adopts a result. */
export class Generator {
  readonly #limits: Limits;
  readonly #current: Current;
  readonly #execute: Executor | undefined;
  #active: AbortController | undefined;

  constructor(current: Current, limits: Limits, execute?: Executor) {
    const { maxSteps, maxOutputBytes, timeoutMs } = limits;
    if (![maxSteps, maxOutputBytes, timeoutMs].every(n => Number.isSafeInteger(n) && n > 0)
      || maxSteps > 64 || maxOutputBytes > 64 * 65536 || timeoutMs > 2_147_483_647) {
      throw new RangeError("Invalid generator limits");
    }
    this.#limits = { maxSteps, maxOutputBytes, timeoutMs };
    this.#current = current;
    this.#execute = execute;
  }

  cancel(): void {
    this.#active?.abort("cancelled");
  }

  async preview(json: string, values: Values, sourcesJson = "[]"): Promise<Preview> {
    const previous = this.#active;
    const active = this.#active = new AbortController();
    const { signal } = active;
    const stopped = new Promise<Preview>(resolve => {
      signal.addEventListener("abort", () => resolve({ ok: false, reason: signal.reason }), { once: true });
    });
    const timer = setTimeout(() => active.abort("timeout"), this.#limits.timeoutMs);
    try {
      previous?.abort("cancelled");
      const work = this.#run(json, values, sourcesJson, signal);
      const result = await Promise.race([work, stopped]);
      if (signal.aborted) return { ok: false, reason: signal.reason };
      return checkSelection(result, this.#current);
    } catch {
      return { ok: false, reason: signal.aborted ? signal.reason : "failed" };
    } finally {
      clearTimeout(timer);
      if (this.#active === active) this.#active = undefined;
    }
  }

  async #run(json: string, edits: Values, sources: string, signal: AbortSignal): Promise<Preview> {
    const checked = validate(json, edits, sources, this.#limits.maxSteps, this.#current);
    if (!checked.ok) return checked;
    const { command, inputs, values, selected } = checked;
    const provenance = await identify(selected, json, values, sources);
    signal.throwIfAborted();
    const current = this.#current();
    if (!provenance || !current || !available(provenance, current)) return { ok: false, reason: "unavailable" };
    const plan = prepare(command, inputs, current.provider, this.#limits.maxOutputBytes);
    if (typeof plan === "string") return { ok: false, reason: plan };
    return this.#expand(command, plan, provenance, signal);
  }

  async #expand(command: Declaration, plan: Recipe[], provenance: Omit<Job, "signal">, signal: AbortSignal): Promise<Preview> {
    const result = command.expansion === "executor"
      ? await this.#dispatch(command, provenance, signal)
      : substitute(command.expansion, provenance.values);
    if (typeof result === "string") return { ok: false, reason: result };
    if ("ok" in result) return result;
    const recipes = complete(plan, result, this.#limits.maxOutputBytes);
    return recipes === "limit" ? { ok: false, reason: recipes } : { ok: true, provenance, recipes };
  }

  async #dispatch(command: Declaration, provenance: Omit<Job, "signal">, signal: AbortSignal) {
    if (!this.#execute) return "unavailable" as const;
    signal.throwIfAborted();
    const reply = await this.#execute({ ...structuredClone(provenance), signal });
    signal.throwIfAborted();
    if (reply?.id !== provenance.id || reply.requestSha256 !== provenance.requestSha256) return "stale" as const;
    return readReply(reply.json, command, this.#limits.maxOutputBytes);
  }
}
