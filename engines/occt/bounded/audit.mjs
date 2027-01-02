import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { approvedKeys, importKeys } from "./abi.mjs";

export const digest = data => createHash("sha256").update(data).digest("hex");

function checkedFile(path, hash) {
  const data = readFileSync(path);
  assert.equal(digest(data), hash, `Unreviewed bounded OpenCascade input: ${path}`);
  return data;
}

// This is an attestation of one digest-locked, validated binary, not a parser
// for arbitrary package inputs.
function checkLimits(bytes) {
  let at = 8;
  function integer() {
    let value = 0, factor = 1, byte;
    do {
      byte = bytes.readUInt8(at++);
      value += (byte & 127) * factor;
      factor *= 128;
    } while (byte & 128);
    return value;
  }
  const sections = new Map();
  while (at < bytes.length) {
    const type = bytes.readUInt8(at++), size = integer();
    sections.set(type, bytes.subarray(at, at + size));
    at += size;
  }
  assert.ok(!sections.has(8), "OpenCascade must not have a start section");
  // One non-shared wasm32 memory, min = max = 4096 pages.
  assert.deepEqual([...sections.get(5)], [1, 1, 128, 32, 128, 32]);
  // One fixed funcref table of 16,286 entries.
  assert.deepEqual([...sections.get(4)], [1, 112, 1, 158, 127, 158, 127]);
}

export async function audit({ build, site, policy }) {
  const pins = new Map(readFileSync(join(policy, "artifacts.sha256"), "utf8").trim().split("\n")
    .map(line => line.split("  ").reverse()));
  const glue = checkedFile(join(build, "occt-wasm.js"), pins.get("occt-wasm.js"));
  const wasm = checkedFile(join(build, "occt-wasm.wasm"), pins.get("occt-wasm.wasm"));
  const worker = checkedFile(join(site, "worker.js"), pins.get("worker.js"));
  const caller = checkedFile(join(site, "candidate-cases.js"), pins.get("candidate-cases.js"));
  for (const code of [glue, worker]) {
    assert.doesNotMatch(code.toString("utf8"), /\b(?:eval\s*\(|new\s+Function\b|import\s*\()/);
  }
  const compiled = await WebAssembly.compile(wasm);
  const imports = JSON.parse(readFileSync(join(policy, "imports.json"), "utf8"));
  assert.deepEqual(importKeys(compiled), approvedKeys(imports));
  checkLimits(wasm);
  return {
    wasm, worker, caller, imports,
    pins: { engine: digest(wasm), adapter: digest(worker), extension: digest(caller) },
  };
}
