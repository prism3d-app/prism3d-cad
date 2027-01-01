import { expect, test } from "bun:test";
import { mountFixture, normal } from "../../../browser/scan-mount-fixture.mjs";
import { fitMeasuredMount, maxMountWitnesses, replaceMeasuredMount } from "../index.ts";

test("resolve registered samples by identity, preserving a measured datum and both original bore fits", () => {
  const { accepted, options: { mount } } = mountFixture();
  const result = fitMeasuredMount(mount, accepted);
  expect(result.ok).toBe(true);
  expect(result.datum.name).toBe("mount/seat");
  result.datum.normal.forEach((value, i) => expect(value).toBeCloseTo(normal[i], 10));
  expect(result.spacingMm).toBeCloseTo(12, 3);
  expect(result.fitted.map(bore => bore.name)).toEqual(["mount/right", "mount/left"]);
  expect(fitMeasuredMount(mount, [...accepted].reverse())).toEqual(result);
  expect(result.seat.samples[0]).toEqual(accepted[0]);
  expect(result.seat.samples[0].point).not.toBe(accepted[0].point);
  expect("resolve" in result).toBe(false);
});

test("reject non-measured, duplicated, degenerate or unconfirmed evidence", () => {
  const { options: { mount }, accepted } = mountFixture();
  const propose = (changes, rows = accepted) => fitMeasuredMount({ ...mount, ...changes }, rows);
  expect(propose({}, [null])).toMatchObject({ ok: false, reason: "invalid-input" });
  expect(propose({}, [...accepted, accepted[0]])).toEqual({ ok: false, reason: "ambiguous", region: "observations" });
  expect(propose({}, Array(maxMountWitnesses + 1))).toEqual({ ok: false, reason: "budget", region: "observations" });
  expect(propose({ datum: { ...mount.datum, across: mount.datum.along } })).toEqual({ ok: false, reason: "insufficient", region: "datum" });
  expect(propose({ datum: { ...mount.datum, origin: { observation: "grip/inferred", index: 4 } } }))
    .toEqual({ ok: false, reason: "unmeasured", region: "mount/seat" });
  expect(propose({ plane: mount.plane.slice(1) })).toEqual({ ok: false, reason: "invalid-input", region: "mount/seat" });
  expect(propose({ spacing: { fixed: "mount/inferred", confirmedMm: 14 } }))
    .toEqual({ ok: false, reason: "invalid-input", region: "spacing" });
});

test("replace from one immutable grip, with stable patch order and exact untouched triangles", () => {
  const { grip, options, accepted } = mountFixture();
  const before = structuredClone(grip);
  const result = replaceMeasuredMount(grip, options, accepted);
  expect(result.ok).toBe(true);
  expect(result.retained.fromFaces).toHaveLength(58);
  const digest = (mesh, i) => mesh.indices.slice(i * 3, i * 3 + 3).map(id => mesh.points[id]);
  result.retained.fromFaces.forEach((id, i) => expect(digest(result.mesh, i)).toEqual(digest(grip, id)));
  const reordered = replaceMeasuredMount(grip, {
    ...options, patches: [...options.patches].reverse().map(patch => ({ ...patch, faces: [...patch.faces].reverse() })),
    mount: { ...options.mount, holes: [...options.mount.holes].reverse() },
  }, [...accepted].reverse());
  expect(reordered.ok).toBe(true);
  expect(reordered.mesh).toEqual(result.mesh);
  expect(reordered.rebuilt).toEqual(result.rebuilt);
  expect(grip).toEqual(before);
});

test("refuse invalid, oversized or mismatched selections without a partial mesh", () => {
  const { grip, options, accepted } = mountFixture();
  const replace = (next, mesh = grip) => replaceMeasuredMount(mesh, { ...options, ...next }, accepted);
  const refuse = (changes, reason, region, mesh) =>
    expect(replace(changes, mesh)).toEqual({ ok: false, reason, region });
  refuse({ maxFaces: options.maxFaces - 1 }, "budget", "grip");
  refuse({ sides: 20 }, "budget", "mount");
  refuse({ minWallMm: 0 }, "invalid-input", "mount");
  refuse({}, "invalid-source", "grip", { ...grip, indices: grip.indices.slice(3) });
  refuse({ retained: [options.retained[0], ...options.retained] }, "invalid-input", "retained");
  refuse({ retained: [{ observation: "grip/missing", index: 0 }, ...options.retained] }, "unmeasured", "retained");
  refuse({ maxMeasuredOffsetMm: 0.003 }, "deviation", "retained");
  refuse({ minWallMm: 3 }, "wall", "mount/left");
  refuse({ patches: [options.patches[0], { ...options.patches[1], faces: options.patches[0].faces }] }, "patch", "mount");
  refuse({ patches: [{ ...options.patches[0], faces: [999] }, options.patches[1]] }, "patch", "mount/left");
  const { datum, ...mount } = options.mount;
  refuse({ mount: { ...mount, datum: { ...datum, along: datum.across, across: datum.along } } }, "patch", "mount/left");
  expect(replace({}).ok).toBe(true);
});
