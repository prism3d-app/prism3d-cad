import { createHash } from "node:crypto";
import { evidenceFailures } from "../../packages/qualification/evidence.ts";

const fixture = {
  lengthMm: 40, widthMm: 24, heightMm: 20, centerXMm: 28, centerYMm: 12,
  radiusMm: 3, depthMm: 4, thicknessMm: 4,
};
function digest(parameters) {
  const hash = createHash("sha256");
  for (const [name, value] of Object.entries(parameters).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    hash.update(`${name}=${value}\n`);
  }
  return hash.digest("hex");
}

// Independent criteria; never derive the expected build or dimensions from a reply.
const target = {
  capability: "solid.bracket/1", fixtureSha256: digest(fixture),
  sourceCommit: "e9a3596c0854df050ce5a07a8da89f3df071c081",
  nativeSha256: "0158b07c6d07a1eabebbde8b50df5cd642961813f47782d5fe6cb30fac13fb91",
  wasmSha256: "dbf13696acd636631d50b0952831a3858d8503834d7652c140d532eef5b23d61",
  license: "(MIT OR Apache-2.0) AND LGPL-2.1-only WITH OCCT-exception-1.0",
  platform: "linux-arm64/wasm32", browser: "Chromium 161.0.8219.4",
};
const mm = expected => ({ expected, tolerance: 0.00001 });
const criteria = {
  target, inputBytes: 0, maxOutputBytes: 262144, maxElapsedMs: 15000, maxResidentBytes: 1024 ** 3,
  measurements: {
    radius: mm(3), depth: mm(4), x: mm(28), y: mm(12),
    volumeMm3: { expected: 40 * 24 * 20 - 36 * 24 * 16 - Math.PI * 9 * 4, tolerance: 0.001 },
    boundsErrorMm: mm(0),
  },
};

export function qualifyBracket({ pins, brackets, browser, platform, license }, build, reference, peak) {
  const { retry, parts } = brackets;
  const shape = parts[0].bracket;
  const hole = shape.bores[0];
  const boundsErrorMm = Math.max(...reference.bounds.map((x, i) => Math.abs(shape.bounds[i] - x)));
  const observation = {
    target: {
      ...build, platform, license, browser: `Chromium ${browser}`, wasmSha256: pins.engine,
      capability: `${retry.operation}/${retry.version}`, fixtureSha256: digest(retry.parameters),
    },
    inputBytes: retry.inputBytes, outputBytes: shape.bytes, elapsedMs: retry.elapsedMs,
    memory: { method: "isolated-no-swap-cgroup-peak", bytes: peak },
    measurements: { ...hole, volumeMm3: shape.volumeMm3, boundsErrorMm },
    nativeAgreement: Math.abs(shape.volumeMm3 - reference.volumeMm3) < 0.001 && boundsErrorMm < 0.00001
      && hole?.radius === reference.radiusMm && shape.faces === reference.faces,
    topologyValid: reference.solids === 1 && shape.faces === 9 && shape.bores.length === 1,
    unchangedRegions: brackets.preserved,
    recovery: { cancelled: brackets.stopped === "cancelled", refusedOverBudget: brackets.refused === "limit",
      retried: /^[a-f0-9]{64}$/.test(retry.digest) && /^[a-f0-9]{64}$/.test(retry.recipeSha256) },
  };
  const gaps = evidenceFailures(criteria, observation);
  return { kind: "occt-bracket", criteria, observation, pins, recipeSha256: retry.recipeSha256, outputSha256: retry.digest, gaps };
}
