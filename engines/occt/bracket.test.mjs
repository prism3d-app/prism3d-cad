import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { qualifyBracket } from "./bracket.mjs";

const native = JSON.parse(readFileSync(new URL("reference.json", import.meta.url), "utf8"))[0].bracket;
const build = {
  sourceCommit: "e9a3596c0854df050ce5a07a8da89f3df071c081",
  nativeSha256: "0158b07c6d07a1eabebbde8b50df5cd642961813f47782d5fe6cb30fac13fb91",
};
const control = {
  browser: "161.0.8219.4", platform: "linux-arm64/wasm32",
  license: "(MIT OR Apache-2.0) AND LGPL-2.1-only WITH OCCT-exception-1.0",
  pins: { engine: "dbf13696acd636631d50b0952831a3858d8503834d7652c140d532eef5b23d61" },
  brackets: {
    stopped: "cancelled", refused: "limit", preserved: true,
    parts: [{ bracket: { ...native, bytes: 8062, bores: [{ radius: 3, depth: 4, x: 28, y: 12 }] } }],
    retry: {
      operation: "solid.bracket", version: 1, digest: "a".repeat(64), recipeSha256: "b".repeat(64),
      inputBytes: 0, elapsedMs: 500,
      parameters: { lengthMm: 40, widthMm: 24, heightMm: 20, centerXMm: 28, centerYMm: 12,
        radiusMm: 3, depthMm: 4, thicknessMm: 4 },
    },
  },
};

test("only the exact trial and measured recovery count as bracket evidence", () => {
  const check = (run, bytes = 900000000) => qualifyBracket(run, build, native, bytes).gaps;
  expect(check(control)).toEqual([]);
  expect(check(control, NaN)).toEqual(["memory"]);
  expect(check({ ...control, platform: "linux-x64/wasm32" })).toEqual(["target.platform"]);
  const changed = structuredClone(control);
  changed.brackets.retry.parameters = Object.fromEntries(Object.entries(control.brackets.retry.parameters).reverse());
  expect(check(changed)).toEqual([]);
  expect(check({ ...control, brackets: { ...control.brackets, retry: {
    ...control.brackets.retry, parameters: { ...control.brackets.retry.parameters, extra: 0 },
  } } })).toEqual(["target.fixtureSha256"]);
  changed.brackets.retry.parameters.centerXMm = 30;
  changed.brackets.parts[0].bracket.bores[0].x = 30;
  changed.brackets.stopped = "failed";
  expect(check(changed)).toEqual(["target.fixtureSha256", "measurements.x", "recovery.cancelled"]);
  expect(qualifyBracket(control, build, { ...native, volumeMm3: 0 }, 900000000).gaps).toEqual(["nativeAgreement"]);
});
