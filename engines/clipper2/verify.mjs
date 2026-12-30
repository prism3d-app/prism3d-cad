import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { matrix } from "./cases.mjs";

export const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const artifacts = readFileSync(new URL("./artifacts.sha256", import.meta.url), "utf8").trim().split("\n");
export const commit = readFileSync(new URL("./upstream.commit", import.meta.url), "utf8").trim();
export const asset = name => readFileSync(`target/clipper2/${name}`);

export function digest(name) {
  const lines = artifacts.filter(line => line.endsWith(`  ${name}`));
  assert.equal(lines.length, 1);
  return lines[0].split("  ")[0];
}

export function checked(name) {
  const bytes = asset(name);
  assert.equal(hash(bytes), digest(name), `Unreviewed ${name}`);
  return bytes;
}

export function references() {
  const bytes = checked("native.results");
  const errors = ["invalid-mesh", "disjoint", "contact-only", "empty-result", "disconnected-result", "limit", "failed", "unsupported"];
  let offset = 0;
  const records = matrix.map(test => {
    const size = bytes.readInt32LE(offset);
    offset += 4;
    if (test.reason) {
      assert.equal(errors[-size - 1], test.reason);
      return { test };
    }
    assert.ok(size > 0 && size <= bytes.length - offset);
    offset += size;
    return { test, native: bytes.subarray(offset - size, offset) };
  });
  assert.equal(offset, bytes.length);
  return records;
}
