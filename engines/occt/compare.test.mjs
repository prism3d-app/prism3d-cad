import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compare } from "./compare.mjs";

const native = JSON.parse(readFileSync(new URL("./reference.json", import.meta.url), "utf8"));
const control = () => ({ rejected: true, remaining: 0, measurements: structuredClone(native) });

test("check dimensions independently even if both targets agree", () => {
  compare(native, control());
  const wrong = control();
  wrong.measurements[0].bracketStep.radiusMm += 0.01;
  expect(() => compare(wrong.measurements, wrong)).toThrow("native 0:bracketStep radius");
});

test("refuse a changed input, lost body, missing shell, non-finite extent or leaked handle", () => {
  for (const [mutate, expected] of [
    [r => { r.measurements[0].stock.volumeMm3 -= 1; }, "stock volume"],
    [r => { r.measurements[1].bracket.solids = 0; }, "bracket solid count"],
    [r => { r.measurements[1].enclosure.faces = 6; }, "enclosure face count"],
    [r => { r.measurements[0].enclosureStep.bounds[0] = NaN; }, "enclosureStep bound"],
    [r => { r.rejected = false; }, "zero width"],
    [r => { r.remaining = 1; }, "unreleased"],
  ]) {
    const run = control();
    mutate(run);
    expect(() => compare(native, run)).toThrow(expected);
  }
});
