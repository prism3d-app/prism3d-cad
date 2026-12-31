import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Operate on complete validated workflows, never combine independent
// phase percentiles or divide a batch time by its alternative count.
function range(values) {
  assert.equal(values.length, 5);
  for (const value of values) assert.ok(Number.isFinite(value) && value >= 0);
  const ordered = [...values].sort((a, b) => a - b);
  return { median: ordered[2], p95: ordered[4] };
}

const phases = ["elapsedMs", "copyMs", "transferMs", "inspectionMs", "sourceMs", "indexMs", "editMs", "recheckMs"];

function operation(samples) {
  const { work, sentBytes } = samples[0];
  for (const sample of samples) {
    assert.deepEqual(sample.work, work);
    assert.equal(sample.sentBytes, sentBytes);
    assert.ok(sample.replyBytes <= work.reportBytes);
  }
  const times = Object.fromEntries(phases.map(key => [key, range(samples.map(s => s[key]))]));
  return { ...times, work, sentBytes, maxReplyBytes: Math.max(...samples.map(s => s.replyBytes)) };
}

function operations(fixture, runs) {
  if (fixture === "pocket") return { protected: operation(runs) };
  if (fixture === "detail") {
    const labels = ["fanPair", "adaptiveCold", "simplify", "simplifyCold"];
    return Object.fromEntries(labels.map((label, i) => [label, operation(runs.map(r => r.runs[i]))]));
  }
  return { preview: operation(runs.map(r => r.evidence)), cold: operation(runs.map(r => r.cold)) };
}

function summarize(fixture, runs) {
  const first = runs[0];
  const keys = ["browser", "source", "mask", "undoBytes", "sha256", "refined", "refinedMask", "candidate", "candidateMask", "plan"];
  const identity = Object.fromEntries(keys.map(key => [key, first[key]]));
  for (const run of runs) {
    for (const key of keys) assert.equal(run[key], first[key]);
    assert.ok(run.undoBytes > 0 && run.peakBytes >= run.baselineBytes);
  }
  const workflowMs = range(runs.map(r => r.workflowMs));
  const cancel = fixture === "detail" ? {} : {
    cancelMs: range(runs.map(r => r.cancelMs)), recoveryMs: range(runs.map(r => r.recoveryMs)),
  };
  return {
    fixture, ...identity, ...cancel, workflowMs, peaks: runs.map(r => r.peakBytes),
    baseline: runs.map(r => r.baselineBytes), jobs: operations(fixture, runs),
  };
}

const runs = readFileSync(process.argv[2], "utf8").trim().split("\n").map(line => JSON.parse(line));
assert.equal(runs.length, 20);
for (const fixture of ["draw", "brushes", "detail", "pocket"]) {
  const trials = runs.filter(r => r.fixture === fixture);
  console.log(JSON.stringify({ ...summarize(fixture, trials), trials }));
}
