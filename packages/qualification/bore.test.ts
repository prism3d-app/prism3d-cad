import { expect, test } from "bun:test";
import { inspectBoreFixture } from "@prism3d/cad/qualification";

// Independent control: join two square rings to two inner polygons. This
// triangulation has many more outer vertices than the native probe.
function block(radius = 3.1, shift = 0) {
  const xyz: number[] = [], faces: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => faces.push(a, b, c, a, c, d);
  for (let i = 0; i < 64; i++) {
    const theta = i * Math.PI / 32;
    const x = Math.cos(theta), y = Math.sin(theta);
    const outer = 5 / Math.max(Math.abs(x), Math.abs(y));
    for (const z of [0, 4]) xyz.push(x * outer, y * outer, z, x * radius + shift, y * radius, z);
    const a = 4 * i, b = (a + 4) % 256;
    quad(a, b, b + 2, a + 2);
    quad(a + 1, a + 3, b + 3, b + 1);
    quad(a, a + 1, b + 1, b);
    quad(a + 2, b + 2, b + 3, a + 3);
  }
  return { xyz, faces };
}

function encode({ xyz, faces }: ReturnType<typeof block>) {
  const bytes = new Uint8Array(8 + 4 * (xyz.length + faces.length));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, xyz.length / 3, true);
  view.setUint32(4, faces.length / 3, true);
  xyz.forEach((n, i) => view.setFloat32(8 + 4 * i, n, true));
  faces.forEach((n, i) => view.setUint32(8 + 4 * (i + xyz.length), n, true));
  return bytes;
}

test("measure facet clearance rather than vertex diameter, preserving the exact input view", () => {
  const original = encode(block());
  const padded = new Uint8Array(original.length + 2);
  padded.set(original, 1);
  const view = padded.subarray(1, -1);
  const result = inspectBoreFixture(view);
  expect(result.failures).toEqual([]);
  expect(result.diameterMm).toBeCloseTo(6.192532, 5);
  expect(result.volumeMm3).toBeCloseTo(279.431076, 3);
  expect(view).toEqual(original);
});

test("a closed but undersized bore fails without relying on missing triangles", () => {
  const result = inspectBoreFixture(encode(block(3)));
  expect(result.diameterMm).toBeLessThan(6);
  expect(result.failures).toContain("opening");
  expect(result.failures).toContain("signed-volume");
});

test("a shifted hole preserves volume but not the intended fit", () => {
  const result = inspectBoreFixture(encode(block(3.1, 0.2)));
  expect(result.volumeMm3).toBeCloseTo(279.431076, 3);
  expect(result.failures).toEqual(["opening", "surface"]);
});

test("the intended axis blocked by a triangle interior has no opening", () => {
  const blocked = block(1, 2);
  // Offset in Y as well, so the axis does not coincide with a vertex or edge.
  for (let i = 4; i < blocked.xyz.length; i += 6) blocked.xyz[i] = blocked.xyz[i]! + 0.1;
  expect(inspectBoreFixture(encode(blocked)).diameterMm).toBe(0);
});

test("detect exterior drift and reject an inside-out closed block", () => {
  const moved = block();
  moved.xyz[0] = 5.02;
  expect(inspectBoreFixture(encode(moved)).maxDeviationMm).toBeCloseTo(0.02, 5);
  expect(inspectBoreFixture(encode(moved)).failures).toContain("surface");
  const inverted = block();
  inverted.faces.reverse();
  expect(inspectBoreFixture(encode(inverted)).failures).toEqual(["signed-volume"]);
});

test("reject open, flipped, degenerate or detached geometry", () => {
  const open = block();
  open.faces.splice(0, 3);
  expect(() => inspectBoreFixture(encode(open))).toThrow("Open edge");
  const flipped = block();
  flipped.faces.splice(0, 3, ...flipped.faces.slice(0, 3).reverse());
  expect(() => inspectBoreFixture(encode(flipped))).toThrow("Repeated edge");
  const flat = block();
  flat.xyz.splice(0, 3, ...flat.xyz.slice(6, 9));
  expect(() => inspectBoreFixture(encode(flat))).toThrow("Degenerate");
  const loose = block();
  loose.xyz.push(0, 0, 0);
  expect(() => inspectBoreFixture(encode(loose))).toThrow("Disconnected");
  const tetra = { xyz: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], faces: [0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2] };
  expect(() => inspectBoreFixture(encode(tetra))).toThrow("through-hole");
});

test("refuse invalid lengths, nonfinite coordinates and out-of-range indices before measuring", () => {
  const bytes = encode(block());
  for (const bad of [new Uint8Array(0), new Uint8Array(16385), bytes.subarray(0, -1), new Uint8Array(8)]) {
    expect(() => inspectBoreFixture(bad)).toThrow(RangeError);
  }
  const bad = block();
  bad.faces[0] = 256;
  expect(() => inspectBoreFixture(encode(bad))).toThrow("Bad index");
  bad.xyz[0] = NaN;
  expect(() => inspectBoreFixture(encode(bad))).toThrow("Non-finite");
});
