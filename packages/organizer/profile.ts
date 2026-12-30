import type { Point } from "../analysis/geometry";

/** Counterclockwise as seen from above. Adjacent cells share perimeter vertices. */
export type Loop = Point[];

export class Surface {
  readonly points: Point[] = [];
  readonly indices: number[] = [];
  readonly #vertices = new Map<string, number>();

  #vertex(point: Point) {
    const key = point.join(":");
    const existing = this.#vertices.get(key);
    if (existing !== undefined) return existing;
    const index = this.points.push(point) - 1;
    this.#vertices.set(key, index);
    return index;
  }

  triangle(a: Point, b: Point, c: Point, down = false) {
    this.indices.push(this.#vertex(a), this.#vertex(down ? c : b), this.#vertex(down ? b : c));
  }

  cap(loop: Loop, down: boolean) {
    for (let i = 2; i < loop.length; i++) this.triangle(loop[0]!, loop[i - 1]!, loop[i]!, down);
  }

  /** Connect corresponding vertices of two profiles, moving up outside or down inside. */
  band(from: Loop, to: Loop) {
    from.forEach((a, i) => {
      const j = (i + 1) % from.length;
      this.triangle(a, from[j]!, to[j]!);
      this.triangle(a, to[j]!, to[i]!);
    });
  }

  /** Fill between nested convex loops, including straight edges split across cells. */
  rim(outer: Loop, inner: Loop, down: boolean) {
    const nearest = outer.map((p, i) => support(p, outer[(i + 1) % outer.length]!, inner));
    outer.forEach((a, i) => {
      const j = (i + 1) % outer.length;
      const b = outer[j]!;
      let k = nearest[i]!;
      this.triangle(a, b, inner[k]!, down);
      while (k !== nearest[j]) {
        const next = (k + 1) % inner.length;
        this.triangle(b, inner[next]!, inner[k]!, down);
        k = next;
      }
    });
  }

  pack() {
    const xyz = this.points.flat();
    const buffer = new ArrayBuffer(8 + 4 * (xyz.length + this.indices.length));
    const view = new DataView(buffer);
    view.setUint32(0, this.points.length, true);
    view.setUint32(4, this.indices.length / 3, true);
    xyz.forEach((x, i) => view.setFloat32(8 + 4 * i, x, true));
    this.indices.forEach((id, i) => view.setUint32(8 + 4 * (xyz.length + i), id, true));
    return new Blob([buffer]);
  }
}

function support(a: Point, b: Point, loop: Loop) {
  let min = Infinity, index = 0;
  loop.forEach(([x, y], i) => {
    const side = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (side < min) {
      min = side;
      index = i;
    }
  });
  return index;
}

export function atHeight(loop: Loop, z: number): Loop {
  return loop.map(([x, y]) => [x, y, z]);
}
