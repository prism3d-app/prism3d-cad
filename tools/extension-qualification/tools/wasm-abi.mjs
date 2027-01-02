import assert from "node:assert/strict";
import { checkedInput } from "./manifold/package-candidate.mjs";

// This inspector is only for the exact locked, WebAssembly-validated build.
function reader(bytes) {
  let at = 0;
  const byte = () => bytes.readUInt8(at++);
  function number() {
    let value = 0, scale = 1, next;
    do {
      next = byte();
      value += (next & 127) * scale;
      scale *= 128;
    } while (next >= 128);
    return value;
  }
  const take = size => bytes.subarray(at, at += size);
  const list = read => Array.from({ length: number() }, read);
  return { byte, number, take, list, end: () => at >= bytes.length };
}

function sections(bytes) {
  const body = reader(bytes.subarray(8));
  const found = new Map();
  while (!body.end()) {
    const id = body.byte(), size = body.number();
    const section = body.take(size);
    assert.ok(!found.has(id), "Unexpected duplicate section");
    found.set(id, section);
  }
  return found;
}

/** Call only on an exact, validated module. This preflight does not instantiate it. */
export function declaredPrivateMemory(bytes) {
  const parts = sections(bytes);
  const memory = reader(parts.get(5));
  assert.equal(memory.number(), 1, "Expected one defined memory");
  assert.equal(memory.number(), 1, "Expected bounded, non-shared wasm32 memory");
  const initialPages = memory.number(), maximumPages = memory.number();
  assert.ok(memory.end());
  return { initialPages, maximumPages, hasStart: parts.has(8) };
}

function checkFunctions(parts, expected) {
  const types = reader(parts.get(1));
  const rows = types.list(() => {
    assert.equal(types.byte(), 0x60);
    return [types.list(types.byte), types.list(types.byte)];
  });
  const functions = reader(parts.get(3));
  const signatures = functions.list(functions.number);
  const table = reader(parts.get(7));
  const names = new Map(table.list(() => {
    const name = table.take(table.number()).toString("utf8");
    return [name, { kind: table.byte(), index: table.number() }];
  }));
  for (const [name, shape] of Object.entries(expected)) {
    const entry = names.get(name);
    assert.equal(entry?.kind, 0, `Expected export ${name}`);
    assert.deepEqual(rows[signatures[entry.index]], shape, `ABI mismatch: ${name}`);
  }
}

function checkTable(bytes, ceiling) {
  if (!bytes) return null;
  const table = reader(bytes);
  assert.equal(table.number(), 1, "Expected one private table");
  assert.equal(table.byte(), 0x70, "Expected funcref");
  assert.equal(table.number(), 1, "Expected a declared maximum");
  const min = table.number(), max = table.number();
  assert.ok(min === max && max <= ceiling && table.end(), "Unbounded private table");
  return { min, max };
}

export async function inspectLockedAbi(bytes, { label, engine, moduleBytes, functions, tableCeiling, maximumPages }) {
  assert.equal(bytes.length, moduleBytes);
  checkedInput(label, bytes, engine);
  const module = await WebAssembly.compile(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const parts = sections(bytes);
  assert.ok(!parts.has(2) && !parts.has(8), "Unexpected imports or start");
  checkFunctions(parts, functions);
  const exports = WebAssembly.Module.exports(module), table = checkTable(parts.get(4), tableCeiling);
  if (maximumPages === undefined) {
    assert.deepEqual([...parts.get(5)], [1, 1, 128, 4, 128, 4]); // fixed private 512 pages
    return { table, memoryPages: 512, exports };
  }
  const memory = declaredPrivateMemory(bytes);
  assert.equal(memory.maximumPages, maximumPages);
  assert.ok(memory.initialPages <= maximumPages);
  return { table, memory, exports };
}
