// Measure the delivered B-rep, never the producing worker's kernel handles.
export async function inspect(k, blob) {
  const shape = k.fromBREPBinary(new Uint8Array(await blob.arrayBuffer()));
  if (!k.isValid(shape) || !k.isSolid(shape)) throw new Error("Expected one valid solid");
  const { xmin, ymin, zmin, xmax, ymax, zmax } = k.getBoundingBox(shape);
  const faces = k.getSubShapes(shape, "face");
  const bores = faces.flatMap(face => {
    const cylinder = k.getFaceCylinderData(face);
    if (!cylinder) return [];
    const b = k.getBoundingBox(face);
    return [{ x: (b.xmin + b.xmax) / 2, y: (b.ymin + b.ymax) / 2, radius: cylinder.radius, depth: b.zmax - b.zmin }];
  });
  return { volumeMm3: k.getVolume(shape), faces: faces.length, bounds: [xmin, ymin, zmin, xmax, ymax, zmax],
    bores: bores.sort((a, b) => a.x - b.x), bytes: blob.size };
}
