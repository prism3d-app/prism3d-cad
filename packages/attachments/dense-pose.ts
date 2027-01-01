type Axis = -3 | -2 | -1 | 1 | 2 | 3;

/** Each entry selects a signed input axis for the corresponding output axis. */
export type AssemblyAxes = readonly [Axis, Axis, Axis];

export function validAssemblyAxes(value: unknown): value is AssemblyAxes | undefined {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length !== 3) return false;
  if (!Array.from(value).every(axis => [-3, -2, -1, 1, 2, 3].includes(axis))) return false;
  const [x, y, z] = value.map(Math.abs) as [number, number, number];
  if (new Set([x, y, z]).size !== 3) return false;
  const inversions = Number(x > y) + Number(x > z) + Number(y > z);
  return (-1) ** inversions * Math.sign(value[0] * value[1] * value[2]) === 1;
}

/** Rotate a private, shape-admitted snapshot in place. Permuting and flipping
 * float32 signs is exact; winding, indices and storage size do not change. */
export function placeMesh(bytes: Uint8Array<ArrayBuffer>, axes: AssemblyAxes | undefined) {
  if (!axes) return bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vertices = view.getUint32(0, true);
  const [a, b, c] = axes;
  for (let i = 0; i < vertices; i++) {
    const offset = 8 + 12 * i;
    const xyz = [view.getFloat32(offset, true), view.getFloat32(offset + 4, true), view.getFloat32(offset + 8, true)];
    view.setFloat32(offset, Math.sign(a) * xyz[Math.abs(a) - 1]!, true);
    view.setFloat32(offset + 4, Math.sign(b) * xyz[Math.abs(b) - 1]!, true);
    view.setFloat32(offset + 8, Math.sign(c) * xyz[Math.abs(c) - 1]!, true);
  }
  return bytes;
}
