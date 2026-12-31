import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Nearest rank, including the slowest trial in a five-run rehearsal.
export function times(runs, key) {
  const values = runs.map(run => run[key]);
  assert.ok(values.length > 0);
  for (const value of values) assert.ok(Number.isFinite(value) && value >= 0);
  values.sort((a, b) => a - b);
  const percentile = p => values[Math.ceil(values.length * p) - 1];
  return { median: percentile(0.5), p95: percentile(0.95) };
}

const phases = ["elapsedMs", "copyMs", "transferMs", "inspectionMs", "sourceMs", "indexMs", "editMs", "recheckMs"];

function operation(samples) {
  const { work, sentBytes } = samples[0];
  for (const sample of samples) {
    assert.deepEqual(sample.work, work);
    assert.equal(sample.sentBytes, sentBytes);
    assert.ok(sample.replyBytes <= work.reportBytes);
  }
  const timings = Object.fromEntries(phases.map(key => [key, times(samples, key)]));
  return { ...timings, work, sentBytes, maxReplyBytes: Math.max(...samples.map(s => s.replyBytes)) };
}

function operations(fixture, runs) {
  if (fixture === "pocket") return { protected: operation(runs) };
  if (fixture === "detail") {
    const labels = ["fanPair", "adaptiveCold", "simplify", "simplifyCold"];
    return Object.fromEntries(labels.map((label, i) => [label, operation(runs.map(r => r.runs[i]))]));
  }
  return { preview: operation(runs.map(r => r.evidence)), cold: operation(runs.map(r => r.cold)) };
}

// Keep each workflow intact: do not sum independent phase percentiles
// or divide the local time by the number of alternatives.
export function summarize(fixture, runs) {
  assert.equal(runs.length, 5);
  const first = runs[0];
  const outputs = fixture === "detail" ? ["refined", "refinedMask"] :
    fixture === "pocket" ? ["candidate", "candidateMask", "plan"] : ["sha256"];
  const keys = ["browser", "source", "mask", "undoBytes", ...outputs];
  for (const key of ["source", "mask", ...outputs]) assert.match(first[key], /^[0-9a-f]{64}$/);
  const identity = Object.fromEntries(keys.map(key => [key, first[key]]));
  for (const run of runs) {
    for (const key of keys) assert.equal(run[key], first[key]);
    assert.ok(run.undoBytes > 0 && run.peakBytes >= run.baselineBytes);
  }
  const workflowMs = times(runs, "workflowMs");
  const cancel = fixture === "detail" ? {} : {
    cancelMs: times(runs, "cancelMs"), recoveryMs: times(runs, "recoveryMs"),
  };
  return {
    fixture, ...identity, ...cancel, workflowMs, peaks: runs.map(r => r.peakBytes),
    baseline: runs.map(r => r.baselineBytes), jobs: operations(fixture, runs),
  };
}

export function report(text) {
  const runs = text.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(runs.length, 20);
  const summaries = ["draw", "brushes", "detail", "pocket"].map(fixture => {
    const trials = runs.filter(r => r.fixture === fixture);
    return { ...summarize(fixture, trials), trials };
  });
  const [draw, brushes] = summaries;
  for (const key of ["source", "mask", "sha256"]) assert.equal(draw[key], brushes[key]);
  return summaries.map(summary => JSON.stringify(summary)).join("\n");
}

if (import.meta.main) console.log(report(readFileSync(process.argv[2], "utf8")));
