import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { qualify } from "./evidence.mjs";

// Only after the locked fresh build, reference and packed worker suite.
const directory = process.argv[2];
const read = name => readFileSync(join(directory, name));
const lock = readFileSync(new URL("./artifacts.sha256", import.meta.url), "utf8").trim().split("\n");
function locked(name) {
  const entries = lock.filter(line => line.endsWith(`  ${name}`));
  assert.equal(entries.length, 1);
  return entries[0].split("  ")[0];
}

const run = JSON.parse(read("results/adapter.json"));
const build = {
  lockedNative: locked("bridge"), lockedWasm: locked("bridge.wasm"),
  sourceCommit: process.argv[3], nativeSha256: createHash("sha256").update(read("out/bridge")).digest("hex"),
  license: "Apache-2.0 AND MIT AND Zlib AND Unicode-3.0", // reviewed notices in build.sh
};
const memory = { method: "isolated-no-swap-cgroup-peak", bytes: Number(read("results/peak")) };
const names = ["bracket-40-4", "bracket-40-2", "bracket-48-4", "bracket-48-2", "hole", "edited"];
const results = [...run.results.parts, run.results.drilled, run.results.changed];
assert.equal(results.length, names.length);
for (const [i, name] of names.entries()) {
  const native = { bytes: read(`out/${name}.bin`), measurements: JSON.parse(read(`out/${name}.json`)) };
  const report = qualify(name, results[i], run, build, native, memory);
  console.log(JSON.stringify(report));
  assert.deepEqual(report.gaps, []);
}
