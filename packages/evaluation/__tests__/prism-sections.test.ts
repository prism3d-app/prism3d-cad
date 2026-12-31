import { expect, test } from "bun:test";
import { draftSections, matchesSections, shellSections, type SectionReader } from "../prism-sections";
import { draftPrism, shellPrism } from "../prism-walls";
import type { Point, Profile } from "../profile-wire";
import type { PrismPick } from "../prism-selection";
import type { SolidKernel } from "../solid";

const vertices = [[4, 4], [44, 4], [44, 22], [38, 28], [4, 28]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
const profile: Profile = {
  area: 40 * 24 - 18,
  edges: vertices.map((start, i) => ({ id: `edge${i}`, start, end: vertices[(i + 1) % vertices.length]! })),
};
const front = profile.edges[0]!;
const height = 8;

function reader(faces: Point[][], volume: number): SectionReader {
  const vertices = faces.flat();
  return {
    getVolume: () => volume,
    getSubShapes: (id, type) => type === "face" ? faces.map((_, i) => i).reverse()
      : faces[id]!.map(point => vertices.indexOf(point)).reverse(),
    surfaceType: () => "plane",
    vertexPosition: i => vertices[i]!,
  };
}

test("shell keeps the outer supports, clips the inset and opens only the selected cap", () => {
  const wall = 2, insetClip = 6 - (2 - Math.SQRT2) * wall;
  const expected = 7536 - (36 * 20 - insetClip ** 2 / 2) * 6;
  const top = shellSections(profile, height, false, wall)!;
  const bottom = shellSections(profile, height, true, wall)!;
  expect(top.volume).toBeCloseTo(expected, 8);
  expect(bottom.volume).toBeCloseTo(expected, 8);
  expect(top.faces).toHaveLength(13);
  expect(top.faces[2]).toContainEqual({ x: 6, y: 6, z: 2 });
  expect(bottom.faces[2]).toContainEqual({ x: 6, y: 6, z: 6 });
  const k = reader(top.faces, expected);
  expect(matchesSections(k, 0, top)).toBe(true);
  expect(matchesSections(k, 0, bottom)).toBe(false);
  expect(shellSections(profile, height, true, 8)).toBeUndefined();
  expect(shellSections(profile, 20, false, 11)).toBeUndefined();
});

test("verify neutral orientation, signed slope and the oblique corner's changed edge length", () => {
  const angle = Math.PI / 36;
  for (const start of [true, false]) {
    for (const radians of [angle, -angle]) {
      const shift = height * Math.tan(radians);
      const draft = draftSections(profile, height, start, front, radians)!;
      expect(draft.volume).toBeCloseTo(7536 - 40 * height * shift / 2, 8);
      expect(draft.faces[0]![0]).toEqual({ x: 4, y: 4, z: start ? 0 : height });
      expect(draft.faces[1]![0]).toEqual({ x: 4, y: 4 + shift, z: start ? height : 0 });
      const right = draftSections(profile, height, start, profile.edges[1]!, radians)!;
      // The right edge length grows from 18 to 18 + shift along the 45° clip.
      expect(right.volume).toBeCloseTo(7536 - height * (9 * shift + shift ** 2 / 6), 8);
      expect(right.faces[1]![2]!.y).toBeCloseTo(22 + shift, 9);
    }
  }
  expect(draftSections(profile, height, true, front, 0)).toBeUndefined();
  expect(draftSections(profile, 100, true, front, Math.PI / 6)).toBeUndefined();
});

test("the right volume alone cannot certify a trimmed solid", () => {
  const expected = draftSections(profile, height, false, front, Math.PI / 36)!;
  const k = reader(expected.faces, expected.volume);
  expect(matchesSections(k, 0, expected)).toBe(true);
  expect(matchesSections({ ...k, getVolume: () => NaN }, 0, expected)).toBe(false);
  expect(matchesSections({ ...k, surfaceType: () => "cylinder" }, 0, expected)).toBe(false);
  expect(matchesSections(reader(expected.faces.slice(1), expected.volume), 0, expected)).toBe(false);
  const duplicate = [...expected.faces.slice(1), expected.faces[1]!];
  expect(matchesSections(reader(duplicate, expected.volume), 0, expected)).toBe(false);
});

function prismKernel(result: SectionReader) {
  const faces = [10, 11, 12, 13, 14, 15, 16];
  const bounds = (p: Point, min: number, max: number) =>
    ({ xmin: p.x, xmax: p.x, ymin: p.y, ymax: p.y, zmin: min, zmax: max });
  const k = {
    ...result,
    getSubShapes(id: number, type: string) {
      if (id === 100) return faces;
      if (type === "edge") return id < 12 ? [] : [20 + id - 12, 20 + (id - 11) % 5];
      return result.getSubShapes(id, type as "vertex" | "face");
    },
    getBoundingBox(id: number) {
      if (id >= 20) return bounds(vertices[id - 20]!, 0, height);
      return bounds(vertices[0]!, id === 11 ? height : 0, id === 10 ? 0 : height);
    },
    sharedEdges: (a: number, b: number) => a === 11 && b === 12 ? [50] : [],
    curveType: () => "line",
    curveParameters: () => ({ first: 0, last: 1 }),
    curvePointAtParam: (_id: number, t: number) => ({ ...vertices[t]!, z: height }),
    draft: (...args: unknown[]) => {
      const normal = { x: 0, y: 0, z: -1 };
      expect(args).toEqual([100, [12], Math.PI / 36, normal, { normal, origin: { x: 0, y: 0, z: height } }]);
      return 101;
    },
    shell: (...args: unknown[]) => {
      expect(args).toEqual([100, [11], 2, 1e-6, 2]);
      return 101;
    },
  };
  return k as unknown as SolidKernel;
}

const pick: PrismPick = {
  cap: "end", inputId: "mount/1", producer: "pad", wall: "side/edge0", reference: "pad/side/edge0",
  depth: height, edge: front, profile: { ...profile, sketchStep: "panel", lines: [] },
};

test("pass the selected neutral cap, inward normal and actual shared wall; never repair a reversed pull", () => {
  const draft = draftSections(profile, height, false, front, Math.PI / 36)!;
  const k = prismKernel(reader(draft.faces, draft.volume));
  expect(draftPrism(k, 100, pick, 5)).toBe(101);
  expect(draftPrism(k, 100, { ...pick, cap: "start" }, 5)).toMatchObject({ reason: "missing-reference" });
  expect(draftPrism(k, 100, { ...pick, depth: height }, 0)).toMatchObject({ reason: "invalid-feature" });
  expect(draftPrism({} as SolidKernel, 100, pick, 5)).toBe("unsupported");
  const wrong = prismKernel(reader(draft.faces, 7536));
  expect(draftPrism(wrong, 100, pick, 5)).toBe("failed");
});

test("require a checked thickness and the intended opening after the kernel returns", () => {
  const shell = shellSections(profile, height, false, 2)!;
  const k = prismKernel(reader(shell.faces, shell.volume));
  const opening = { ...pick, reference: "pad/end" };
  expect(shellPrism(k, 100, 11, opening, 2)).toBe(101);
  expect(shellPrism(k, 100, 11, opening, 8)).toMatchObject({ reason: "invalid-feature", reference: "pad/end" });
  expect(shellPrism(k, 100, 11, { ...opening, cap: "start" }, 2)).toBe("failed");
  expect(shellPrism({} as SolidKernel, 100, 11, opening, 2)).toBe("unsupported");
});
