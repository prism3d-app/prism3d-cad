import { expect, test } from "bun:test";
import { input } from "./dense-brush.ts";
import { loft } from "./dense-fixtures.ts";
import { brushes, crest, predictor, profile, radiusMm, shiftX } from "./draw-profile.ts";
import { displayIndices, height, width, type Camera } from "./draw-render.ts";
import { command, contour, exercise, lightChanges, maxLightError, projectionControl, responses } from "./draw-trial.ts";

const whole: Camera = { framing: "whole", focus: [0, 18] };

test("whole-view readback distinguishes margins, both edges and the two occurrences", () => {
  const pixels = new Uint8Array(8 * width * height);
  const alpha = (x: number) => 4 * (2 * width * 24 + x) + 3;
  for (const x of [10, 11, 12, width + 20, width + 21]) pixels[alpha(x)] = 255;
  pixels[alpha(9) - 2] = 255; // Bright but not covered.
  pixels[alpha(10) - 2] = 48; // Covered even in shadow.
  const first = contour(pixels, 0, "whole"), second = contour(pixels, 1, "whole");
  expect([first[23], first[24], first[height + 24]]).toEqual([0, 13, 10]);
  expect([second[24], second[height + 24]]).toEqual([22, 20]);
  expect(() => contour(pixels, 0, "detail")).toThrow("Missing detail");
  pixels[alpha(11)] = 0;
  expect(() => contour(pixels, 0, "whole")).toThrow("Gap");
  pixels[alpha(11)] = 255;
  pixels.fill(255, alpha(0), alpha(10));
  expect(() => contour(pixels, 0, "whole")).toThrow("Clipped whole");
  pixels.fill(255);
  expect(() => contour(pixels, 0, "whole")).toThrow("Clipped");
});

test("lighting feedback excludes coverage changes, noise, repeats and clearing", () => {
  function row(...greens: number[]) {
    const pixels = new Uint8Array(8 * width);
    greens.forEach((g, i) => pixels.set([50, g, 200, g ? 255 : 0], 4 * i));
    return pixels;
  }
  const base = row(0, 90, 90, 90, 90, 90, 90, 90, 90);
  const last = row(70, 0, 70, 80, 80, 80, 80, 80, 100);
  const next = row(80, 70, 0, 83, 87, 80, 90, 76, 104);
  for (const pixels of [base, last, next]) pixels.set([50, 100, 200, 255], 4 * width);
  next[4 * width + 1] = 60;
  expect(lightChanges(base, last, next)).toBe(2);
  expect(lightChanges(base, last, next, 1)).toBe(1);
  expect(lightChanges(base, next, next, 1)).toBe(0);
  expect(lightChanges(base, next, next)).toBe(0);
  expect(lightChanges(base, next, base)).toBe(0);
  expect(maxLightError(base, next, 1)).toBe(40);
  expect(maxLightError(base, next, 0)).toBe(20);
  next[4] = 20;
  expect(maxLightError(base, next, 0)).toBe(30);
  next[6] = 150;
  expect(maxLightError(base, next, 0)).toBe(50);
});

test("a full 36 mm loft has 24 blank rows on each end and needs every triangle", () => {
  const { bytes } = loft(true);
  const points = new Float32Array(bytes.buffer, 8, 3 * 50_002);
  const indices = new Uint32Array(bytes.buffer, 8 + points.byteLength);
  expect(displayIndices(points, indices, new Float32Array(50_002), whole)).toEqual(indices);
  const outline = predictor(points, { brush: brushes.draw, symmetry: "none" }, whole)([]);
  for (let row = 0; row < height; row++) {
    const left = outline[height + row]!, right = outline[row]!;
    if (row < 24 || row >= height - 24) expect([left, right]).toEqual([0, 0]);
    else expect(left > 0 && left < 128 && right > 128 && right < width).toBe(true);
  }
  const tip = 3 * crest(145);
  const detail: Camera = { framing: "detail", focus: [points[tip]!, points[tip + 2]!] };
  const small = projectionControl(points, whole, { brush: brushes.grab, symmetry: "none" });
  const large = projectionControl(points, detail, { brush: brushes.grab, symmetry: "none" });
  expect(small.changed).toBeLessThan(large.changed);
  expect(small.longestGapMs).toBeGreaterThan(large.longestGapMs);
});

test("unchanged rasters do not end a gap in visible feedback", () => {
  const frames = Array.from({ length: 59 }, (_, i) => ({
    timeMs: 20 * (i + 1), ageMs: 4, outline: false, shaded: false,
  }));
  expect(responses(frames, 70)).toMatchObject({
    durationMs: 1200, changed: 0, firstMs: null, firstFeedbackMs: null,
    maxAgeMs: null, longestGapMs: 1200, longestFrameGapMs: 20,
    shading: { changed: 0, firstFeedbackMs: null, longestGapMs: 1200 },
  });
  frames[4]!.shaded = true;
  frames[9]!.outline = true;
  frames[24]!.shaded = true;
  frames[44] = { timeMs: 900, ageMs: 8, outline: true, shaded: true };
  expect(responses(frames, 70)).toMatchObject({
    changed: 2, firstMs: 200, firstFeedbackMs: 270, longestGapMs: 700, longestFrameGapMs: 20, maxAgeMs: 8,
    shading: { changed: 3, firstFeedbackMs: 170, longestGapMs: 400 },
    combined: { changed: 4, firstFeedbackMs: 170, longestGapMs: 400 },
  });
});

test("mirror placement reaches both crests without copying the selection or mask", async () => {
  const original = await input();
  const placed = await input(500, shiftX("mirror-x"));
  expect(placed.source.sha256).not.toBe(original.source.sha256);
  expect(placed.mask.sourceSha256).toBe(placed.source.sha256);
  expect(placed.mask.sha256).toBe(original.mask.sha256);
  const tool = { brush: brushes.grab, symmetry: "mirror-x" } as const;
  const { faces, stroke } = command(placed, tool);
  expect(stroke.symmetry).toBe("mirror-x");
  const points = new Float32Array(placed.source.bytes.buffer, 8, 3 * 50_002);
  const indices = new Uint32Array(points.buffer, 8 + points.byteLength);
  const selected = new Set(faces);
  const complete = (id: number) => indices.every((v, i) => v !== id || selected.has(Math.floor(i / 3)));
  expect(complete(crest(132))).toBe(true);
  expect(complete(crest(132, 1))).toBe(false);
  expect(complete(crest(133, 1))).toBe(true);
  const path = [...stroke.centresMm];
  const [direct, reflected] = profile(points, tool);
  const movement = (sample: typeof direct, ring: number) => {
    const { id, position } = sample![ring - 123]!(path);
    return position.map((x, i) => x - points[id * 3 + i]!);
  };
  expect(movement(reflected, 132)).toEqual([0, 0, 0]);
  expect(movement(direct, 146)).toEqual([0, 0, 0]);
  expect(movement(reflected, 146)[0]).toBeLessThan(-0.03);
  expect(movement(reflected, 146)[2]).toBeGreaterThan(0);
  expect(movement(direct, 145)[0]).toBeCloseTo(-movement(reflected, 145)[0]! / 2, 5);
});

test("mirror trial rejects a hidden side or ambiguous path, then accepts a separated retry", async () => {
  await expect(exercise("draw", "detail", "mirror-x")).rejects.toThrow("Unsupported mirror view");
  await expect(exercise("draw", "paired", "mirror-x")).rejects.toThrow("Unsupported mirror view");
  const job = await input(500, shiftX("mirror-x"));
  const tool = { brush: brushes.draw, symmetry: "mirror-x" } as const;
  const points = new Float32Array(job.source.bytes.buffer, 8, 3 * 50_002);
  const i = 3 * crest(132), original = points[i]!;
  for (const x of [0, -original, radiusMm, 1.99 * radiusMm]) {
    points[i] = x;
    expect(() => command(job, tool)).toThrow("Ambiguous mirror path");
  }
  points[i] = original;
  expect(command(job, tool).stroke.centresMm.every(([x]) => x > 2 * radiusMm)).toBe(true);
});
