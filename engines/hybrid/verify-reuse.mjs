import assert from "node:assert/strict";
import { stored, remote } from "./verify-dense.mjs";

const refused = reason => ({ ok: false, reason });

function checkTriangles({ source, hit }) {
  const mesh = stored(source);
  if (source.rotated) {
    // Both the output and the collar are in X-space. Convert the stored
    // result back to the original coordinates for the independent byte check.
    const figure = stored(hit.find(part => part.id === "figure"));
    const inverse = { ...figure, points: figure.points.map(([x, y, z]) => [-z, y, x]) };
    assert.deepEqual(remote(inverse), remote(mesh));
  } else {
    assert.deepEqual(remote(stored(hit)), remote(mesh));
  }
}

function checkCase(data) {
  assert.deepEqual(data.hit, data.cold, "reuse must match the complete independently rebuilt parts by role");
  assert.deepEqual(data.retry, data.cold, "recovery changed output");
  assert.deepEqual(data.work, data.coldWork, "reuse must not skip the full shell checks");
  checkTriangles(data);
  const parts = Array.isArray(data.hit) ? data.hit : [data.hit];
  return parts.map(({ bytes, ...part }) => ({ ...part, bytes: Buffer.from(bytes, "base64").length }));
}

export function checkReuse({ join, magnets, pin }) {
  const cases = { join: checkCase(join), magnets: checkCase(magnets), pin: checkCase(pin) };
  assert.deepEqual(join.misses, {
    lineage: refused("local-mismatch"), selection: refused("local-mismatch"), gauge: refused("local-mismatch"),
    build: refused("local-mismatch"), tolerance: refused("local-mismatch"), collar: refused("local-mismatch"),
    protect: refused("protection"), staleBlob: refused("local-mismatch"), changedFoot: refused("local-mismatch"),
    remoteInvalid: refused("joined-evidence"), rebound: refused("local-mismatch"),
  });
  assert.deepEqual(magnets.misses, {
    fit: refused("local-mismatch"), insert: refused("local-mismatch"), pose: refused("geometry"),
    rebound: refused("local-mismatch"), cancelled: "cancelled",
  });
  for (const result of [magnets, pin]) {
    assert.equal(result.clearance, result.coldClearance);
    assert.ok(result.clearance >= 0.125);
  }
  return { cases, joinRefusals: join.misses, fitRefusals: magnets.misses };
}
