import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

// Independent reader for the +90 degree turn about Y. In assembled design mm
// the seat is X=6 and the opening axis is through (Y,Z)=(17.5,-22).
const assembled = ([x, y, z]) => [z, y, -x];
const local = ([x, y, z]) => [y - 17.5, z + 22, x - 6];
const radius = ([u, v]) => Math.hypot(u, v);
const cross = ([u, v], [s, t]) => u * t - v * s;
const area2 = (a, b, c) => cross([b[0] - a[0], b[1] - a[1]], [c[0] - a[0], c[1] - a[1]]);
const edge = (a, b) => [a.join(), b.join()].sort().join("/");

function faces(mesh, transform = p => p) {
  const points = mesh.points.map(transform);
  return Array.from({ length: mesh.indices.length / 3 }, (_, i) =>
    mesh.indices.slice(3 * i, 3 * i + 3).map(id => points[id]));
}

function contains(tri, point) {
  if (area2(...tri) === 0) return false;
  const sides = tri.map((p, i) => area2(p, tri[(i + 1) % 3], point));
  return sides.every(x => x >= 0) || sides.every(x => x <= 0);
}

function segmentRadius([u, v], [s, t]) {
  const dx = s - u, dy = t - v, length2 = dx * dx + dy * dy;
  const f = length2 === 0 ? 0 : Math.max(0, Math.min(1, -(u * dx + v * dy) / length2));
  return Math.hypot(u + f * dx, v + f * dy);
}

function triangleRadius(tri) {
  return contains(tri, [0, 0]) ? 0 : Math.min(...tri.map((p, i) => segmentRadius(p, tri[(i + 1) % 3])));
}

// Work from every actual wall facet; a floor ring alone could miss a neck or
// obstruction between the mouth and floor. This fixture must have exactly
// two triangles per straight vertical panel and a complete blind cap.
function profile(patch, direction, pin) {
  const depth = Math.max(...patch.flat().map(p => direction * p[2]));
  const end = direction * depth;
  assert.ok(depth > 0 && patch.flat().every(p => p[2] === 0 || p[2] === end));
  const wall = patch.filter(tri => tri.some(p => p[2] === 0));
  const floor = patch.filter(tri => tri.every(p => p[2] === end));
  const panels = new Map(), corners = new Map();
  for (const tri of wall) {
    const unique = new Map(tri.map(p => [p.slice(0, 2).join(), p.slice(0, 2)]));
    assert.equal(unique.size, 2, "only straight wall triangles");
    for (const [key, p] of unique) corners.set(key, p);
    const [a, b] = unique.values();
    const key = edge(a, b);
    if (!panels.has(key)) panels.set(key, []);
    panels.get(key).push(tri);
  }
  const loop = [...corners.values()].sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
  assert.equal(loop.length, 16);
  assert.equal(panels.size, loop.length);
  assert.equal(floor.length, loop.length - 2, "complete blind floor or pin end");
  let area = 0, inradius = Infinity;
  for (const [i, a] of loop.entries()) {
    const b = loop[(i + 1) % loop.length];
    const panel = panels.get(edge(a, b));
    assert.equal(panel?.length, 2);
    // The pair must cover the rectangle, not two overlapping half panels.
    const [first, second] = panel.map(tri => new Set(tri.map(p => p.join())));
    const diagonal = panel[0].filter(p => second.has(p.join()));
    assert.equal(new Set([...first, ...second]).size, 4);
    assert.equal(diagonal.length, 2);
    assert.notEqual(diagonal[0][2], diagonal[1][2]);
    assert.notDeepEqual(diagonal[0].slice(0, 2), diagonal[1].slice(0, 2));
    const wedge = cross(a, b);
    assert.ok(wedge > 0, "opening encloses its named axis");
    area += wedge;
    inradius = Math.min(inradius, wedge / Math.hypot(a[0] - b[0], a[1] - b[1]));
  }
  const capArea = floor.reduce((sum, tri) => {
    assert.ok(tri.every(p => corners.has(p.slice(0, 2).join())));
    const signed = area2(...tri) * (pin ? 1 : -direction);
    assert.ok(signed > 0, "blind end faces the correct way");
    return sum + signed;
  }, 0);
  assert.ok(Math.abs(capArea - area) < 1e-10);
  return { depth, inradius, circumradius: Math.max(...loop.map(radius)), end };
}

function readPart(mesh, role, pin) {
  const stockSide = role === "mount" ? -1 : 1;
  const direction = pin ? 1 : stockSide;
  const triangles = faces(mesh, local);
  // The fixture's feature lies strictly inside r=3; the stock is wider.
  // Any other face must belong to the stock half-space or the planar seat.
  const patch = [], seat = [], exterior = [];
  for (const tri of triangles) {
    if (tri.every(p => p[2] === 0)) seat.push(tri);
    else if (tri.every(p => p[2] < 4 && radius(p) < 3)) patch.push(tri);
    else exterior.push(tri);
  }
  assert.ok(exterior.every(tri => tri.every(p => stockSide * p[2] >= 0)), "only the mount pin may protrude");
  assert.ok(seat.some(tri => contains(tri, [0, -3])), "intended common seat contact at (6,17.5,-25)");
  assert.ok(seat.every(tri => stockSide * area2(...tri) < 0), "opposed seat normals");
  const feature = profile(patch, direction, pin);
  assert.ok(seat.every(tri => triangleRadius(tri) >= feature.inradius - 1e-10), "no obstruction at the mouth");
  // Conservative stock-to-feature distance over all exterior triangles. The
  // axial bound sees the mount back and remote detail, the radial bound sees
  // the straight/curved stock walls, and the feature interval includes its end.
  const wallMm = Math.min(...exterior.map(tri => {
    const heights = tri.map(p => p[2]);
    const axial = Math.max(Math.min(...heights) - Math.max(0, feature.end),
      Math.min(0, feature.end) - Math.max(...heights), 0);
    return Math.hypot(axial, Math.max(0, triangleRadius(tri) - feature.circumradius));
  }));
  return { ...feature, wallMm };
}

// For coordinates stored at this magnitude, bound the unobserved input to
// each float32 round-to-nearest using half the spacing in its binade.
function storageAllowance(mesh) {
  const halfUlp = x => Math.max(2 ** -150, 2 ** (Math.floor(Math.log2(Math.abs(x))) - 24));
  return Math.max(...mesh.points.map(p => Math.hypot(...p.map(halfUlp))));
}

function bounds(mesh, axis) {
  return [Math.min(...mesh.points.map(p => p[axis])), Math.max(...mesh.points.map(p => p[axis]))];
}

function sameLandmarks(mesh, landmarks) {
  for (const landmark of landmarks) {
    assert.ok(mesh.points.some(p => p.every((v, i) => v === landmark[i])), `missing assembled landmark ${landmark}`);
  }
}

function retainedFigure(mesh, transform) {
  return faces(mesh, transform).filter(tri => tri.some(p => p[0] > 10)).map(tri => {
    assert.ok(tri.every(p => p[0] >= 10), "no changed collar triangle");
    return tri;
  });
}

function exteriorMount(mesh, transform, pin) {
  // Under the seat, exclude only the new narrow magnet recess. The pin
  // projects above the plane, so no exterior stock face is excluded for it.
  return faces(mesh, transform).filter(tri => tri.some(p => p[0] < 6)
    && (pin || tri.some(p => radius(local(p)) >= 3)))
    .map(tri => tri.map((_, i) => [...tri.slice(i), ...tri.slice(0, i)].join()).sort()[0]).sort();
}

// The host-side packed check resolves by the independently retained plan,
// never by transport order. Replay additionally binds entire bytes and all
// checked metadata to the corresponding current part, not just its label.
function resolvePair(result, plan, expected) {
  assert.equal(result.ok, true);
  assert.deepEqual(result.plan, plan, "stale fit reply");
  assert.equal(result.parts.length, 2, "no partial pair or intermediate");
  const byId = new Map(result.parts.map(part => [part.id, part]));
  const pair = { mount: byId.get(plan.mount.id), figure: byId.get(plan.figure.id) };
  assert.equal(byId.size, 2, "duplicate output");
  assert.ok(pair.mount && pair.figure, "missing named role");
  const { parts: _, ...receipt } = result;
  const resolved = { ...receipt, parts: pair };
  if (expected) assert.ok(isDeepStrictEqual(resolved, expected), "changed bytes or metadata for the current roles");
  return resolved;
}

function checkRoleRefusals(reply, plan, expected, otherFit) {
  const [figure, mount] = reply.parts; // this transport enumerates figure first
  const withParts = (...parts) => ({ ...reply, parts });
  const altered = otherFit.parts.find(part => part.id === figure.id);
  assert.ok(altered);
  const rejected = {
    missing: withParts(figure),
    duplicate: withParts(figure, figure),
    extra: withParts(figure, mount, { ...mount, id: "cutter" }),
    unknown: withParts(figure, { ...mount, id: "cutter" }),
    swapped: withParts({ ...figure, id: mount.id }, { ...mount, id: figure.id }),
    stalePlan: { ...reply, plan: { ...plan, figure: { ...plan.figure, revision: "stale" } } },
    stalePose: { ...reply, plan: { ...plan, assemblyAxes: [1, 2, 3] } },
    stalePart: withParts(altered, mount),
    changedMeasurement: withParts({ ...figure, depthMm: figure.depthMm + 1 }, mount),
  };
  for (const [label, candidate] of Object.entries(rejected)) {
    assert.throws(() => resolvePair(candidate, plan, expected), assert.AssertionError, label);
  }
  return Object.keys(rejected);
}

function checkAssembledSurfaces(mount, figure, input, converted, pin) {
  assert.deepEqual(bounds(mount, 0), [0, pin ? 8 : 6]);
  assert.deepEqual(bounds(mount, 1), [10, 25]);
  assert.deepEqual(bounds(mount, 2), [-32, -12]);
  assert.deepEqual(bounds(figure, 0), [6, 22]);
  sameLandmarks(mount, [[0, 10, -15], [0, 10, -29], [6, 10, -15]]);
  sameLandmarks(figure, [[6, 17.5, -26], [10, 17.5, -26], [22, 17.5, -24]]);
  const remote = retainedFigure(figure);
  assert.deepEqual(remote, retainedFigure(input, assembled), "unchanged oriented detail after exactly one turn");
  assert.deepEqual(exteriorMount(mount, undefined, pin), exteriorMount(converted, assembled, false));
  assert.ok(mount.indices.length / 3 <= 1024 && figure.indices.length / 3 - remote.length + 14 <= 1024);
  return remote.length;
}

function checkPinEnd(first, second, { diameterMm, clearanceMm }, storageMm) {
  const pinDiameterMm = 2 * first.circumradius;
  const endLowerMm = second.depth - first.depth - storageMm;
  assert.ok(Math.abs(pinDiameterMm - diameterMm) <= 2 * storageMm);
  assert.ok(endLowerMm >= clearanceMm && endLowerMm - clearanceMm < 0.001);
  return { pinDiameterMm, endLowerMm };
}

function checkMatingFit(first, second, attachment, storageMm) {
  const { kind, depthMm, diameterMm, clearanceMm } = attachment;
  const pin = kind === "pin";
  const pinEnd = pin ? checkPinEnd(first, second, attachment, storageMm)
    : { pinDiameterMm: null, endLowerMm: null };
  const insertRadius = (pinEnd.pinDiameterMm ?? diameterMm) / 2;
  const openingMm = pin ? { figure: 2 * second.inradius }
    : { mount: 2 * first.inradius, figure: 2 * second.inradius };
  const radialLowerMm = Object.fromEntries(Object.entries(openingMm).map(([role, diameter]) =>
    [role, diameter / 2 - insertRadius - storageMm]));
  for (const [role, diameter] of Object.entries(openingMm)) {
    assert.ok(radialLowerMm[role] >= clearanceMm);
    assert.ok(Math.abs(diameter - (diameterMm + 2 * clearanceMm)) < 0.001);
  }
  assert.equal(first.depth, depthMm);
  if (!pin) assert.equal(second.depth, depthMm);
  return { openingMm, radialLowerMm, ...pinEnd };
}

function measure(parts, plan, input, converted, surfaceErrorMm, stored) {
  const mount = stored(parts.mount), figure = stored(parts.figure);
  const pin = plan.attachment.kind === "pin";
  const remoteTriangles = checkAssembledSurfaces(mount, figure, input, converted, pin);
  const first = readPart(mount, "mount", pin), second = readPart(figure, "figure", false);
  const storageMm = storageAllowance(mount) + storageAllowance(figure);
  const wallLowerMm = { mount: first.wallMm - surfaceErrorMm - storageMm, figure: second.wallMm - storageMm };
  const fit = checkMatingFit(first, second, plan.attachment, storageMm);
  for (const [role, profile] of Object.entries({ mount: first, figure: second })) {
    const observed = parts[role];
    const diameter = fit.openingMm[role] ?? fit.pinDiameterMm;
    assert.ok(Math.abs(observed.diameterMm - diameter) <= 2 * storageMm);
    assert.ok(observed.depthMm === profile.depth && observed.volumeMm3 > 0);
    assert.ok(observed.wallLowerMm >= plan.attachment.minWallMm && wallLowerMm[role] >= plan.attachment.minWallMm);
  }
  return { ...fit, depthMm: { mount: first.depth, figure: second.depth }, wallLowerMm,
    storageMm, conversionMm: surfaceErrorMm, remoteTriangles };
}

export function checkRotated(rotated, input, surfaceErrorMm, stored) {
  const { plans, refused } = rotated;
  assert.equal(rotated.inputsPreserved, true);
  assert.deepEqual(refused, {
    reflected: { ok: false, reason: "invalid-plan" },
    unplaced: { ok: false, reason: "geometry" },
    insufficientFit: { ok: false, reason: "geometry" },
    insufficientEndWall: { ok: false, reason: "geometry" },
    contact: { ok: false, reason: "geometry" },
    obstruction: { ok: false, reason: "geometry" },
    overLocal: { ok: false, reason: "invalid-plan" },
    shortAggregate: { ok: false, reason: "limit", limit: "projectedPairs" },
    cancelled: "cancelled",
  });
  assert.equal(rotated.convertedMount.sha256, plans.magnets.mount.sha256);
  const converted = stored(rotated.convertedMount);
  const cases = Object.fromEntries(Object.entries(plans).map(([name, request]) => {
    assert.deepEqual(request.assemblyAxes, [3, 2, -1]);
    const resolved = resolvePair(rotated[name], request);
    const measured = measure(resolved.parts, request, input, converted, surfaceErrorMm, stored);
    assert.ok(resolved.clearanceLowerMm >= request.attachment.clearanceMm);
    return [name, { resolved, measured }];
  }));
  for (const [name, reply] of [["magnets", rotated.reversedMagnets], ["pin", rotated.retry]]) {
    assert.deepEqual(reply.parts.map(part => part.id), [plans[name].figure.id, plans[name].mount.id]);
    resolvePair(reply, plans[name], cases[name].resolved);
  }
  for (const name of ["insertEdit", "fitEdit"]) {
    for (const role of ["mount", "figure"]) {
      assert.notEqual(cases[name].resolved.parts[role].sha256, cases.magnets.resolved.parts[role].sha256);
      assert.ok(cases[name].measured.openingMm[role] > cases.magnets.measured.openingMm[role]);
    }
  }
  const roleRefusals = checkRoleRefusals(rotated.reversedMagnets, plans.magnets, cases.magnets.resolved, rotated.fitEdit);
  return { inputsPreserved: true, refused, roleRefusals, reordered: true, recovered: true,
    cases: Object.fromEntries(Object.entries(cases).map(([name, { resolved, measured }]) => [
      name, { ...resolved, plan: stablePlan(resolved.plan), ...measured,
        parts: Object.fromEntries(Object.entries(resolved.parts).map(([role, part]) => [
          role, { ...part, bytes: Buffer.byteLength(part.bytes, "base64") },
        ])) },
    ])),
  };
}

function stablePlan({ mount: { conversionId: _, ...mount }, ...rest }) {
  return { ...rest, mount };
}

// Only the fresh conversion invocation ID is intentionally non-reproducible.
// Call after checking the full receipt, with its live ID, in each context.
export function comparableRotated({ plans, refused, inputsPreserved, convertedMount, ...cases }) {
  return { plans: Object.fromEntries(Object.entries(plans).map(([name, plan]) => [name, stablePlan(plan)])),
    refused, inputsPreserved, convertedMount,
    ...Object.fromEntries(Object.entries(cases).map(([name, result]) => [name, { ...result, plan: stablePlan(result.plan) }])),
  };
}
