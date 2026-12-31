// Original closed lofts. The independent volume is the sum of frusta
// between scaled copies of a common cross-section, before float32 rounding.
export function profile(t: number, organic: boolean) {
  if (!organic) return t < 0.2 || t > 0.8 ? 8 : 5;
  const bump = (at: number, width: number) => Math.exp(-(((t - at) / width) ** 2));
  return 1 + 8 * bump(0.29, 0.24) + 6 * bump(0.76, 0.16);
}

export function loft(organic: boolean, constantRadius?: number, organicRings = 500) {
  const { sides, rings, height } = organic
    ? { sides: 100, rings: organicRings, height: 36 }
    : { sides: 50, rings: 100, height: 24 };
  const vertices = sides * rings + 2, faces = sides * rings * 2;
  const step = height / (rings - 1);
  const bytes = new Uint8Array(8 + 12 * (vertices + faces));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, vertices, true);
  view.setUint32(4, faces, true);
  let offset = 8;
  function point(x: number, y: number, z: number) {
    for (const value of [x, y, z]) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
  }
  point(0, 0, 0);
  point(0, 0, height);
  const angle = 2 * Math.PI / sides;
  const shape = (i: number) => organic ? 1 + 0.09 * Math.cos(3 * i * angle) : 1;
  let area = 0;
  for (let i = 0; i < sides; i++) area += shape(i) * shape(i + 1) * Math.sin(angle) / 2;
  let previous = 0, volume = 0;
  for (let j = 0; j < rings; j++) {
    const r = constantRadius ?? profile(j / (rings - 1), organic);
    if (j) volume += area * step * (r * r + r * previous + previous * previous) / 3;
    for (let i = 0; i < sides; i++) {
      point(r * shape(i) * Math.cos(i * angle), r * shape(i) * Math.sin(i * angle), j * step);
    }
    previous = r;
  }
  function face(a: number, b: number, c: number) {
    for (const id of [a, b, c]) {
      view.setUint32(offset, id, true);
      offset += 4;
    }
  }
  for (let i = 0; i < sides; i++) {
    let a = 2 + i, b = 2 + (i + 1) % sides;
    face(0, b, a);
    for (let j = 1; j < rings; j++) {
      face(a, b, b + sides);
      face(a, b + sides, a + sides);
      a += sides;
      b += sides;
    }
    face(1, a, b);
  }
  return { bytes, faces, volume };
}

export function overlap() {
  const count = 12_000;
  const bytes = new Uint8Array(8 + 12 * (3 + count));
  new Uint32Array(bytes.buffer, 0, 2).set([3, count]);
  new Float32Array(bytes.buffer, 8, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint32Array(bytes.buffer, 44);
  for (let i = 0; i < count; i++) indices.set([0, 1, 2], 3 * i);
  return bytes;
}

// 60k distinct vertices just inside the admission envelope. The open
// perimeter exceeds the diagnostic ceiling even though the projection fits.
export function openStrip(columns = 10_000, rows = 6, height = 0) {
  const vertices = columns * rows, faces = 2 * (columns - 1) * (rows - 1);
  const bytes = new Uint8Array(8 + 12 * (vertices + faces));
  new Uint32Array(bytes.buffer, 0, 2).set([vertices, faces]);
  const xyz = new Float32Array(bytes.buffer, 8, 3 * vertices);
  const indices = new Uint32Array(bytes.buffer, 8 + 12 * vertices);
  let offset = 0;
  for (let i = 0; i < vertices; i++) {
    const x = Math.floor(i / rows), y = i % rows;
    xyz.set([x / 64, y / 64, height], i * 3);
    if (x === columns - 1 || y === rows - 1) continue;
    indices.set([i, i + rows, i + rows + 1, i, i + rows + 1, i + 1], offset);
    offset += 6;
  }
  return bytes;
}
