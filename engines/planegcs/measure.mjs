import assert from "node:assert/strict";
import { bracket } from "./bracket.mjs";

export const toleranceMm = 1e-7;

// Inspect named coordinates, not just the solver's self-reported residual.
// The plan and elevation share their lower edge. No tessellation is involved.
export function measureBracket(solution) {
  const points = new Map(solution.points.map(([id, x, y]) => [id, [x, y]]));
  assert.deepEqual([...points.keys()], bracket.points.map(([id]) => id));
  assert.equal(points.size, solution.points.length);
  assert.deepEqual(solution.radii.map(([id]) => id), ["hole"]);
  assert.deepEqual(solution.freedom, { across: false, up: false, internal: 0 });
  assert.deepEqual(solution.displacement, [0, 0]);
  const [x, y] = points.get("origin");
  const [toe, base] = points.get("toe");
  const [rear, width] = points.get("rear");
  const [back, depth] = points.get("back");
  const [axisX, axisY] = points.get("axis");
  const [end, floor] = points.get("end");
  const [wall, seat] = points.get("elbow");
  const [cap, height] = points.get("cap");
  const [top, lip] = points.get("top");
  const radius = solution.radii[0][1];
  const cornerError = Math.max(...[x, y, base, back, top, toe - rear, toe - end,
    width - depth, floor - seat, wall - cap, height - lip].map(Math.abs));
  const clearances = [axisX - wall, toe - axisX, axisY - y, width - axisY];
  const topologyValid = wall > x && wall < toe && floor > y && floor < height
    && radius > 0 && clearances.every(distance => distance > radius) && cornerError <= toleranceMm;
  return {
    topologyValid,
    measurements: {
      length: toe - x, width: width - y, height: height - y, floor: floor - y, wall: wall - x,
      axisX, axisY, diameter: 2 * radius, setback: toe - axisX, clearance: Math.min(...clearances) - radius,
      cornerError, residual: solution.maxResidualMm,
    },
  };
}

export function dimensions(length, diameter) {
  return {
    length, diameter, width: 24, height: 20, floor: 4, wall: 4, axisX: length - 12, axisY: 12,
    setback: 12, clearance: 12 - diameter / 2, cornerError: 0, residual: 0,
  };
}

export function unchanged(before, after) {
  // These points must not move during the length and diameter edit.
  const fixed = ["origin", "back", "elbow", "cap", "top"];
  return fixed.every(id => {
    const [, x, y] = before.points.find(point => point[0] === id);
    const [, u, v] = after.points.find(point => point[0] === id);
    return Math.hypot(x - u, y - v) <= toleranceMm;
  });
}
