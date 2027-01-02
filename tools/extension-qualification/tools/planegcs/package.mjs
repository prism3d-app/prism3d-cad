import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assembleCandidate, checkedInput, digest } from "../manifold/package-candidate.mjs";
import { inspectLockedAbi } from "../wasm-abi.mjs";
import { compatibility, engine, moduleBytes, policy, tableEntries } from "./profile.ts";

const dir = "cad/target/planegcs";
const locks = "cad/engines/planegcs";
const read = name => readFileSync(`${dir}/${name}`);
const lock = name => readFileSync(`${locks}/${name}.sha256`, "utf8");
const inputs = ["source.tar.gz", "eigen.tar.bz2", "boost.deb", "compile.sh", "solver.cpp", "standalone.cpp"];
const file = (role, name, bytes) => ({ role, name, bytes });
const word = 0x7f;
const functions = {
  coordinates: [[], [word]], constraints: [[], [word]], tags: [[], [word]],
  solveSketch: [[word, word, word], [word]], _initialize: [[], []],
  setThrew: [[word, word], []], _emscripten_stack_restore: [[word], []],
  emscripten_stack_get_current: [[], [word]],
};

function verifyBundle(name) {
  const line = readFileSync("tools/planegcs/bundles.sha256", "utf8").split("\n").find(line => line.endsWith(`  ${name}`));
  return checkedInput(name, readFileSync(`dist/${name}`), line?.split("  ")[0]);
}

async function verifyAbi(wasm) {
  const abi = await inspectLockedAbi(wasm, { label: "PlaneGCS ABI", engine, moduleBytes, functions, tableCeiling: tableEntries });
  assert.deepEqual(abi.table, { min: tableEntries, max: tableEntries });
  const entries = [
    { name: "memory", kind: "memory" }, { name: "__indirect_function_table", kind: "table" },
    ...Object.keys(functions).map(name => ({ name, kind: "function" })),
  ];
  assert.deepEqual(abi.exports, entries);
  return { ...abi, functions };
}

function lockedFiles(text, names) {
  const files = text.trim().split("\n").map(line => line.split("  ")).filter(([, name]) => !names || names.includes(name));
  if (names) assert.equal(files.length, names.length);
  return files.map(([sha256, name]) => ({
    name, sha256, bytes: checkedInput(name, read(`material/${name}`), sha256),
  }));
}

export async function candidate(target, isolated) {
  const caller = verifyBundle("caller.js"), worker = verifyBundle("worker.js");
  const wasm = read("solver.wasm"), abi = await verifyAbi(wasm);
  const native = read("solver.bin");
  if (isolated) checkedInput("native ARM64 solver.bin", native, lock("artifacts").match(/^(\w+)  solver\.bin$/m)[1]);
  const build = { target, adapter: digest(caller), worker: digest(worker) };
  const descriptor = Buffer.from(compatibility(build));
  const [license, ...notices] = lockedFiles(lock("notices"));
  const sources = lockedFiles(lock("inputs"), inputs);
  const archive = read("inputs.zip");
  const inventory = {
    schema: 1, purpose: "test-only", engine, ...build, abi,
    compiler: JSON.parse(readFileSync(`${locks}/build.json`, "utf8")),
    inputs: sources.map(({ name, sha256 }) => ({ name, sha256 })),
    notices: [license, ...notices].map(({ name, sha256 }) => ({ name, sha256 })),
    archiveSha256: digest(archive), nativeSha256: digest(native), compatibilitySha256: digest(descriptor),
  };
  const metadata = Buffer.from(JSON.stringify(inventory));
  const item = assembleCandidate(policy, [
    file("module", "solver.wasm", wasm),
    file("data", "compatibility.json", descriptor),
    file("data", "inventory.json", metadata),
    file("license", "lgpl-2.1.txt", license.bytes),
    file("notices", "dependencies.txt", Buffer.concat(notices.flatMap(({ name, bytes }) => [Buffer.from(`\n--- ${name} ---\n`), bytes]))),
    file("source", "inputs.zip", archive),
  ], "test.planegcs");
  return { caller, worker, item, native, inventory, selection: { ...item.pin, ...build, inventorySha256: digest(metadata) } };
}
