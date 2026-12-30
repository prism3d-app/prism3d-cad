import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { qualifyBracket } from "./bracket.mjs";

// Called only after matching the freshly compiled native binary and reference
// record against native.sha256. Never qualify from an arbitrary saved report.
const directory = process.argv[2];
const read = name => readFileSync(new URL(name, import.meta.url), "utf8").trim();
const reference = JSON.parse(read("reference.json"))[0].bracket;
const native = read("native.sha256").split("\n").filter(line => line.endsWith("  reference"));
assert.equal(native.length, 1);
const build = {
  sourceCommit: read("kernel.commit"), nativeSha256: native[0].split("  ")[0],
};
const run = JSON.parse(readFileSync(join(directory, "bracket.json"), "utf8"));
const peak = Number(readFileSync(join(directory, "peak"), "utf8"));
const report = qualifyBracket(run, build, reference, peak);
console.log(JSON.stringify(report));
assert.deepEqual(report.gaps, []);
