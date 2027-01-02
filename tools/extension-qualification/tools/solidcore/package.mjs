import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assembleCandidate, checkedInput, digest } from "../manifold/package-candidate.mjs";
import { inspectLockedAbi } from "../wasm-abi.mjs";
import { compatibility, engine, envelope, maximumPages, operations, policy } from "./profile.ts";

const file = (role, name, bytes) => ({ role, name, bytes });
const word = 0x7f, float = 0x7c, wide = 0x7e;
const functions = {
  reserve: [[word], [word]], bracket: [Array(8).fill(float), [wide]], holes: [Array(4).fill(float), [wide]],
};

function lock(path) {
  return new Map(readFileSync(path, "utf8").trim().split("\n").map(line => {
    const [sha256, name] = line.split("  ");
    return [name, sha256];
  }));
}

async function inspect(wasm) {
  const abi = await inspectLockedAbi(wasm, { label: "Solidcore ABI", engine, moduleBytes: wasm.length,
    functions, tableCeiling: 65536, maximumPages });
  const expected = ["memory:memory", ...Object.keys(functions).map(name => `function:${name}`)].sort();
  assert.deepEqual(abi.exports.map(({ name, kind }) => `${kind}:${name}`).sort(), expected);
  assert.ok(abi.table, "Expected a bounded private table");
  return { ...abi, functions };
}

function releaseFiles() {
  const [[license, sha], ...notices] = [...lock("notices.sha256")].filter(([name]) => name !== "src/Cargo.lock");
  assert.equal(license, "src/LICENSE");
  const read = (name, expected) => checkedInput(name, readFileSync(`material/${name}`), expected);
  return [
    file("license", "apache-2.0.txt", read(license, sha)),
    file("notices", "notices.txt", Buffer.concat(notices.flatMap(([name, expected]) =>
      [Buffer.from(`\n--- ${name} ---\n`), read(name, expected)]))),
    file("source", "inputs.zip", readFileSync("inputs.zip")),
  ];
}

export async function candidates(target, isolated) {
  const bundles = lock("tools/solidcore/bundles.sha256");
  const bundle = name => checkedInput(name, readFileSync(`dist/${name}`), bundles.get(name));
  const caller = bundle("caller.js"), worker = bundle("worker.js");
  const wasm = readFileSync("out/bridge.wasm");
  const locks = lock("artifacts.sha256");
  assert.equal(engine, locks.get("bridge.wasm"));
  const nativeReader = readFileSync("reader.sha256", "utf8").split("  ")[0];
  if (isolated) assert.equal(nativeReader, locks.get("bridge"));
  const [compilerImage, sourceCommit] = readFileSync("build.info", "utf8").trim().split("\n");
  assert.match(compilerImage, /^rust@sha256:[0-9a-f]{64}$/);
  assert.match(sourceCommit, /^[0-9a-f]{40}$/);
  const abi = await inspect(wasm);
  const sources = releaseFiles();
  const selected = operations.map(operation => {
    const build = { adapter: digest(caller), worker: digest(worker), target, operation };
    const descriptor = Buffer.from(compatibility(build));
    const inventory = {
      schema: 1, purpose: "test-only", engine, ...build, abi, compilerImage, sourceCommit, nativeReader, envelope,
      inputs: Object.fromEntries(lock("inputs.sha256")), notices: Object.fromEntries(lock("notices.sha256")),
      testBuildMaterialsSha256: digest(sources[2].bytes),
    };
    const metadata = Buffer.from(JSON.stringify(inventory));
    const item = assembleCandidate(policy, [
      file("module", "bridge.wasm", wasm),
      file("data", "compatibility.json", descriptor),
      file("data", "inventory.json", metadata),
      ...sources,
    ], `test.solidcore-${operation.slice("solid.".length)}`);
    assert.ok(item.bytes.length <= envelope.packageBytes);
    return [operation, { item, inventory, selection: { ...item.pin, ...build, inventorySha256: digest(metadata) } }];
  });
  return { caller, worker, profiles: new Map(selected) };
}
