/** A result is specific to one operation, input, build pair and browser. */
export interface Target {
  sourceCommit: string;
  license: string;
  capability: string;
  fixtureSha256: string;
  nativeSha256: string;
  wasmSha256: string;
  platform: string;
  browser: string;
}

export interface Criteria {
  target: Target;
  /** Exact external geometry payload size. A compiled-in fixture has no external inputs. */
  inputBytes: number;
  maxOutputBytes: number;
  maxElapsedMs: number;
  maxResidentBytes: number;
  measurements: Record<string, { expected: number; tolerance: number }>;
}

export interface Observation {
  target: Target;
  inputBytes: number;
  outputBytes: number;
  elapsedMs: number;
  /** Include the caller and all workers and copies, not just WASM linear memory. */
  memory: {
    method: "resident-peak" | "isolated-no-swap-cgroup-peak";
    bytes: number;
  } | null;
  measurements: Record<string, number>;
  nativeAgreement: boolean;
  topologyValid: boolean;
  unchangedRegions: boolean;
  recovery: {
    cancelled: boolean;
    refusedOverBudget: boolean;
    retried: boolean;
  } | null;
}

const commit = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const name = /\S/;
const fields: Record<keyof Target, RegExp> = {
  sourceCommit: commit, license: name, capability: name, fixtureSha256: digest,
  nativeSha256: digest, wasmSha256: digest, platform: name, browser: name,
};

function compareTargets(expected: Target, actual: Target, failures: string[]) {
  for (const key of Object.keys(fields) as (keyof Target)[]) {
    const value = expected[key];
    if (typeof value !== "string" || !fields[key].test(value) || actual?.[key] !== value) {
      failures.push(`target.${key}`);
    }
  }
}

function withinTolerance(actual: number | undefined, expected: number, tolerance: number) {
  return actual !== undefined && Number.isFinite(actual) && Number.isFinite(expected)
    && Number.isFinite(tolerance) && tolerance >= 0 && Math.abs(actual - expected) <= tolerance;
}

function compareMeasurements(criteria: Criteria, run: Observation, failures: string[]) {
  const metrics = Object.entries(criteria.measurements);
  if (!metrics.length) failures.push("missing-criteria");
  for (const [key, { expected, tolerance }] of metrics) {
    if (!withinTolerance(run.measurements?.[key], expected, tolerance)) {
      failures.push(`measurements.${key}`);
    }
  }
}

function withinBytes(actual: number, maximum: number) {
  return Number.isSafeInteger(actual) && actual > 0 && Number.isSafeInteger(maximum) && actual <= maximum;
}

function withinTime(actual: number, maximum: number) {
  return Number.isFinite(actual) && actual >= 0 && Number.isFinite(maximum) && maximum > 0 && actual <= maximum;
}

function withinMemory(peak: Observation["memory"], maximum: number) {
  return peak !== null && peak !== undefined
    && (peak.method === "resident-peak" || peak.method === "isolated-no-swap-cgroup-peak")
    && withinBytes(peak.bytes, maximum);
}

function compareResources(criteria: Criteria, run: Observation, failures: string[]) {
  if (!Number.isSafeInteger(run.inputBytes) || run.inputBytes < 0 || run.inputBytes !== criteria.inputBytes) {
    failures.push("inputBytes");
  }
  if (!withinBytes(run.outputBytes, criteria.maxOutputBytes)) failures.push("outputBytes");
  if (!withinTime(run.elapsedMs, criteria.maxElapsedMs)) failures.push("elapsedMs");
  if (!withinMemory(run.memory, criteria.maxResidentBytes)) failures.push("memory");
}

/** Compare measured evidence with independently selected limits. Never grants execution. */
export function evidenceFailures(criteria: Criteria, run: Observation): string[] {
  const failures: string[] = [];
  compareTargets(criteria.target, run.target, failures);
  compareMeasurements(criteria, run, failures);
  compareResources(criteria, run, failures);
  for (const key of ["nativeAgreement", "topologyValid", "unchangedRegions"] as const) {
    if (run[key] !== true) failures.push(key);
  }
  for (const key of ["cancelled", "refusedOverBudget", "retried"] as const) {
    if (run.recovery?.[key] !== true) failures.push(`recovery.${key}`);
  }
  return failures;
}
