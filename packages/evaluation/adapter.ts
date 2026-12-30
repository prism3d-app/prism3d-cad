import { Evaluator, type Limits } from "./index";
import type { Description, Job, Recipe, Reply } from "./protocol";

/** Conservative bounds for this operation, before opening a worker or reading inputs. */
export interface Requirements {
  readonly errorMm: number;
  readonly workingBytes: number;
  readonly outputBytes: number;
}

export interface AdapterLimits extends Limits {
  readonly maxWorkingBytes: number;
}

export interface Session {
  run(job: Job): Promise<Reply>;
  /** Stop outstanding work and release all invocation-local resources synchronously. */
  dispose(): void;
}

/** Trusted host bindings, never code supplied by a document or downloaded package. */
export interface Adapter {
  readonly description: Description;
  /** Return null for unsupported parameters, "limit" for oversized inputs. No binary reads. */
  requirements(recipe: Recipe): Requirements | null | "limit";
  /** Acquire a disposable session. Perform asynchronous startup inside run(). */
  open(limits: AdapterLimits): Session;
}

function validSize(n: number): boolean {
  return Number.isSafeInteger(n) && n > 0;
}

function validBounds(need: Requirements): boolean {
  return Number.isFinite(need.errorMm) && need.errorMm >= 0
    && validSize(need.workingBytes) && validSize(need.outputBytes);
}

function check(toleranceMm: number, need: ReturnType<Adapter["requirements"]>, limits: AdapterLimits) {
  if (need === null) return "unsupported";
  if (need === "limit") return "limit";
  if (!validBounds(need)) return "failed";
  if (need.errorMm > toleranceMm) return "unsupported";
  if (need.workingBytes > limits.maxWorkingBytes || need.outputBytes > limits.maxOutputBytes) return "limit";
  return undefined;
}

async function runSession(session: Session, job: Job): Promise<Reply> {
  const { signal } = job;
  // Do not wait for a stopped worker to reply before releasing its session.
  const stopped = Promise.withResolvers<never>();
  const stop = () => stopped.reject(signal.reason);
  try {
    // open() may itself have caused withdrawal or replacement.
    signal.throwIfAborted();
    signal.addEventListener("abort", stop, { once: true });
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return session.run(job);
    });
    return await Promise.race([stopped.promise, work]);
  } finally {
    signal.removeEventListener("abort", stop);
    session.dispose();
  }
}

/** Bind one verified provider to one host-owned grant. A new grant requires a new binding. */
export function bindAdapter(adapter: Adapter, limits: AdapterLimits, grant: AbortSignal): Evaluator {
  if (!validSize(limits.maxWorkingBytes)) {
    throw new RangeError("Invalid CAD working memory limit");
  }
  const { maxInputBytes, maxOutputBytes, maxWorkingBytes, timeoutMs } = limits;
  const budget = Object.freeze({ maxInputBytes, maxOutputBytes, maxWorkingBytes, timeoutMs });
  const open = adapter.open.bind(adapter);
  const requirements = adapter.requirements.bind(adapter);
  return new Evaluator(adapter.description, limits, job => runSession(open(budget), job), {
    grant,
    check: recipe => check(recipe.toleranceMm, requirements(recipe), budget),
  });
}
