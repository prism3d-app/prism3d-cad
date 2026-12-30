import type { Evaluated, Job, Result } from "./protocol";

type Entry = {
  readonly recipeSha256: string;
  readonly invocation: string;
  readonly outputs: readonly Evaluated[];
  readonly bytes: number;
};

// Never share mutable port records with the caller. Blob slices share
// immutable bytes without exposing the retained Blob instance.
function copy(outputs: readonly Evaluated[]) {
  return outputs.map(output => ({ ...output, data: output.data.slice() }));
}

/** Private to one evaluator and one grant; never owns workers or source history. */
export class Retained {
  readonly #entries = new Map<string, Entry>();
  readonly #budget: number;
  readonly #grant: AbortSignal | undefined;
  #bytes = 0;

  constructor(budget: number, grant?: AbortSignal) {
    if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError("Invalid retained byte budget");
    this.#budget = budget;
    this.#grant = grant;
  }

  get bytes() { return this.#bytes; }
  get enabled() { return this.#budget > 0; }

  #clear = () => this.release();

  release(step?: string) {
    if (step === undefined) {
      this.#entries.clear();
      this.#bytes = 0;
    } else {
      const entry = this.#entries.get(step);
      if (!entry) return;
      this.#entries.delete(step);
      this.#bytes -= entry.bytes;
    }
    if (!this.#entries.size) this.#grant?.removeEventListener("abort", this.#clear);
  }

  lookup(step: string, job: Job): Result | undefined {
    const entry = this.#entries.get(step);
    if (!entry || entry.recipeSha256 !== job.recipeSha256) return;
    this.#entries.delete(step);
    this.#entries.set(step, entry);
    const { id, recipeSha256, recipe } = job;
    return {
      ok: true,
      provenance: { id, recipeSha256, recipe, reusedFrom: entry.invocation },
      outputs: copy(entry.outputs),
    };
  }

  commit(step: string, result: Result) {
    if (result.ok && !result.provenance.reusedFrom && this.enabled) this.#replace(step, result);
  }

  #replace(step: string, result: Extract<Result, { ok: true }>) {
    const { provenance, outputs } = result;
    this.release(step);
    const bytes = outputs.reduce((size, output) => size + output.bytes, 0);
    if (bytes > this.#budget || this.#grant?.aborted) return;
    // Bound metadata even for one-byte outputs. A step is always evicted whole.
    for (const oldest of this.#entries.keys()) {
      if (this.#entries.size < 256 && bytes <= this.#budget - this.#bytes) break;
      this.release(oldest);
    }
    if (!this.#entries.size) this.#grant?.addEventListener("abort", this.#clear, { once: true });
    this.#entries.set(step, {
      recipeSha256: provenance.recipeSha256, invocation: provenance.id, outputs: copy(outputs), bytes,
    });
    this.#bytes += bytes;
  }
}
