import { expect, test } from "bun:test";
import { report, summarize, times } from "./dense-summary.mjs";

test("nearest-rank p95 includes a slow fifth trial without changing sample order", () => {
  const runs = [303, 0, 1, 2, 3].map(ms => ({ ms }));
  expect(times(runs, "ms")).toEqual({ median: 2, p95: 303 });
  expect(runs[0].ms).toBe(303);
  expect(times(Array.from({ length: 20 }, (_, ms) => ({ ms })), "ms")).toEqual({ median: 9, p95: 18 });
  for (const ms of [-1, NaN, Infinity, undefined]) expect(() => times([{ ms }], "ms")).toThrow();
});

function trial() {
  const operation = {
    elapsedMs: 100, copyMs: 1, transferMs: 2, inspectionMs: 95, sourceMs: 80, indexMs: 10, editMs: 1,
    recheckMs: 0, sentBytes: 256, replyBytes: 100, work: { reportBytes: 101, alternatives: 8 },
  };
  return {
    browser: "test", source: "a".repeat(64), mask: "b".repeat(64), sha256: "c".repeat(64),
    undoBytes: 256, peakBytes: 900, baselineBytes: 400, workflowMs: 250, cancelMs: 54, recoveryMs: 101,
    evidence: operation, cold: { ...operation, recheckMs: 80, elapsedMs: 181 },
  };
}

test("measure observed wall times, not sums or per-alternative estimates", () => {
  const runs = Array.from({ length: 5 }, trial);
  runs[1].evidence.replyBytes = 101;
  runs[4].evidence.elapsedMs = 110;
  const summary = summarize("brushes", runs);
  expect(summary.workflowMs.p95).toBe(250);
  expect(summary.jobs.preview.elapsedMs.p95).toBe(110);
  expect(summary.jobs.preview.editMs.median).toBe(1);
  expect(summary.jobs.preview.maxReplyBytes).toBe(101);
  expect(summary.jobs.cold.recheckMs.p95).toBe(80);
});

test("incomplete, mismatched, over-budget or non-reproducible trials cannot yield a summary", () => {
  const four = Array.from({ length: 4 }, trial);
  expect(() => summarize("brushes", four)).toThrow();
  for (const change of [
    { source: "d".repeat(64) }, { sha256: undefined }, { mask: "c".repeat(64) }, { undoBytes: 0 },
    { evidence: { ...trial().evidence, replyBytes: 102 } }, { cold: { ...trial().cold, work: {} } },
  ]) expect(() => summarize("brushes", [...four, { ...trial(), ...change }])).toThrow();
});

test("the full report checks all four workflows and preserves their raw trials", () => {
  const t = trial();
  const fixtures = [
    { ...t, fixture: "draw" }, { ...t, fixture: "brushes" },
    { ...t, fixture: "detail", refined: t.sha256, refinedMask: t.mask, runs: [t.evidence, t.cold, t.evidence, t.cold] },
    { ...t, ...t.cold, fixture: "pocket", candidate: t.sha256, candidateMask: t.mask, plan: "e".repeat(64) },
  ];
  const lines = () => Array.from({ length: 5 }, () => fixtures).flat().map(f => JSON.stringify(f)).join("\n");
  const rows = report(lines()).split("\n").map(line => JSON.parse(line));
  expect(rows.map(row => row.fixture)).toEqual(["draw", "brushes", "detail", "pocket"]);
  expect(rows[2].jobs.simplifyCold.recheckMs.median).toBe(80);
  expect(rows[3].trials).toEqual(Array(5).fill(fixtures[3]));
  fixtures[0].sha256 = "f".repeat(64);
  expect(() => report(lines())).toThrow();
  expect(() => report(JSON.stringify(t))).toThrow();
});
