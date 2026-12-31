import { expect, test } from "bun:test";
import { loft } from "./dense-fixtures.ts";
import { brushes, crest, predictor } from "./draw-profile.ts";
import { displayIndices, height, width, type Camera } from "./draw-render.ts";
import { contour, projectionControl, responses } from "./draw-trial.ts";

const whole: Camera = { framing: "whole", focus: [0, 18] };

test("whole-view readback distinguishes margins, both edges and the two occurrences", () => {
  const pixels = new Uint8Array(8 * width * height);
  const color = (x: number) => 4 * (2 * width * 24 + x) + 1;
  for (const x of [10, 11, 12, width + 20, width + 21]) pixels[color(x)] = 255;
  const first = contour(pixels, 0, "whole"), second = contour(pixels, 1, "whole");
  expect([first[23], first[24], first[height + 24]]).toEqual([0, 13, 10]);
  expect([second[24], second[height + 24]]).toEqual([22, 20]);
  expect(() => contour(pixels, 0, "detail")).toThrow("Missing detail");
  pixels[color(11)] = 0;
  expect(() => contour(pixels, 0, "whole")).toThrow("Gap");
  pixels[color(11)] = 255;
  pixels[color(0)] = 255;
  pixels.fill(255, color(0), color(10));
  expect(() => contour(pixels, 0, "whole")).toThrow("Clipped whole");
  pixels.fill(255);
  expect(() => contour(pixels, 0, "whole")).toThrow("Clipped");
});

test("a full 36 mm loft has 24 blank rows on each end and needs every triangle", () => {
  const { bytes } = loft(true);
  const points = new Float32Array(bytes.buffer, 8, 3 * 50_002);
  const indices = new Uint32Array(bytes.buffer, 8 + points.byteLength);
  expect(displayIndices(points, indices, new Float32Array(50_002), whole)).toEqual(indices);
  const outline = predictor(points, brushes.draw, whole)([]);
  for (let row = 0; row < height; row++) {
    const left = outline[height + row]!, right = outline[row]!;
    if (row < 24 || row >= height - 24) expect([left, right]).toEqual([0, 0]);
    else expect(left > 0 && left < 128 && right > 128 && right < width).toBe(true);
  }
  const tip = 3 * crest(145);
  const detail: Camera = { framing: "detail", focus: [points[tip]!, points[tip + 2]!] };
  const small = projectionControl(points, whole, "grab");
  const large = projectionControl(points, detail, "grab");
  expect(small.changed).toBeLessThan(large.changed);
  expect(small.longestGapMs).toBeGreaterThan(large.longestGapMs);
});

test("unchanged rasters do not end a gap in visible feedback", () => {
  const frames = Array.from({ length: 59 }, (_, i) => 20 * (i + 1));
  expect(responses(frames, [], [])).toEqual({
    durationMs: 1200, changed: 0, firstMs: null, maxAgeMs: null, longestGapMs: 1200, longestFrameGapMs: 20,
  });
  expect(responses(frames, [200, 900], [4, 8])).toMatchObject({
    changed: 2, firstMs: 200, longestGapMs: 700, longestFrameGapMs: 20, maxAgeMs: 8,
  });
});
