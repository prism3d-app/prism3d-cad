import { bindAdapter, brepFormat, occtAdapter } from "./occt.js";
import { OcctKernel } from "./dist/index.js";
import { digest, precisionCaller } from "./precision.js";

function get(result, id) {
  if (!result.ok) throw Error(`${id}: ${result.reason}`);
  const port = result.outputs.find(o => o.id === id);
  if (!port) throw Error(`Missing ${id}`);
  return { ...port, references: [] };
}

function read(k, data) {
  return data.arrayBuffer().then(bytes => k.fromBREPBinary(new Uint8Array(bytes)));
}

function recorder(k, bodies) {
  return async (name, port) => {
    const shape = await read(k, port.data);
    if (!k.isValid(shape) || !k.isSolid(shape)) throw Error(`Invalid ${name}`);
    const { xmin, ymin, zmin, xmax, ymax, zmax } = k.getBoundingBox(shape);
    const bounds = [xmin, ymin, zmin, xmax, ymax, zmax];
    const measurement = { bounds, volumeMm3: k.getVolume(shape) };
    const binary = new Uint8Array(await port.data.arrayBuffer()).toBase64();
    bodies[name] = { measurement, binary };
    return shape;
  };
}

async function pattern(call, seed, record) {
  const params = { count: 4, pitchMm: 12, omitMask: 4 };
  const ids = ["row/copy/3", seed.id, "row/copy/1"];
  const members = (p, names, mode) => call("linear-members", p, [seed], names, mode);
  const first = await members(params, ids);
  const one = get(first, "row/copy/1"), three = get(first, "row/copy/3");
  await record("slot-one", one);
  await record("slot-three", three);
  const cancelled = await members(params, ids, "cancel");
  const retry = await members(params, [...ids].reverse());
  const other = await members(params, [seed.id, "other/copy/1", "other/copy/3"]);
  const extra = Array.from({ length: 7 }, (_, i) => `row/copy/${i + 1}`);
  const limit = await members({ count: 8, pitchMm: 12, omitMask: 0 }, [seed.id, ...extra]);
  const restored = await members({ count: 3, pitchMm: 14, omitMask: 0 }, [seed.id, "row/copy/2", "row/copy/1"]);
  await record("restored", get(restored, "row/copy/2"));
  return {
    cancelled: cancelled.reason, limit: limit.reason,
    preserved: get(first, seed.id).sha256 === seed.sha256,
    replay: get(retry, three.id).sha256 === three.sha256 && get(retry, one.id).sha256 === one.sha256,
    independent: get(other, "other/copy/3").sha256 === three.sha256
      && first.provenance.recipeSha256 !== other.provenance.recipeSha256,
  };
}

async function mirror(k, call, record) {
  // A 270-degree sleeve omits the +X,-Y quadrant. Reflection around
  // x=-1 moves the missing quadrant to the left of the new axis x=-2.
  const p = { innerMm: 2, outerMm: 4, heightMm: 8, angleDeg: 270 };
  const seed = get(await call("revolve", p, [], ["hub/1"]), "hub/1");
  const names = ["flip/mirror", seed.id];
  const result = await call("mirror-body", { planeXMm: -1 }, [seed], names);
  const shape = await record("mirrored", get(result, "flip/mirror"));
  const probes = [-4, 0].map(x => k.classifyPoint(shape, { x, y: -2, z: 4 }, 1e-6));
  const reencoded = new Blob([k.toBREPBinary(await read(k, seed.data))]);
  return { probes, preserved: get(result, seed.id).sha256 === seed.sha256,
    reencodedIdentical: await digest(reencoded) === seed.sha256 };
}

async function operations(k, call, seed, record) {
  const copy = async pitchMm => {
    const result = await call("linear-members", { count: 2, pitchMm, omitMask: 0 }, [seed], [seed.id, "pair/copy/1"]);
    return get(result, "pair/copy/1");
  };
  const join = b => call("join-overlap", {}, [seed, b], [seed.id]);
  const adjacent = await copy(10), apart = await copy(11), overlap = await copy(8);
  const contact = await join(adjacent), disjoint = await join(apart);
  const joined = get(await join(overlap), seed.id);
  await record("joined", joined);
  await record("minus", get(await call("difference", {}, [seed, overlap], [seed.id]), seed.id));
  await record("reverse", get(await call("difference", {}, [overlap, seed], [overlap.id]), overlap.id));
  const split = await call("split-x", { planeXMm: 11 }, [overlap], ["s/positive", "s/negative"]);
  await record("negative", get(split, "s/negative"));
  await record("positive", get(split, "s/positive"));
  const stock = await read(k, seed.data);
  return {
    contact: contact.reason, disjoint: disjoint.reason,
    separation: k.distanceBetween(stock, await read(k, apart.data)),
    intersection: k.getVolume(k.common(stock, await read(k, overlap.data))),
    preserved: await digest(overlap.data) === overlap.sha256 && await digest(apart.data) === apart.sha256,
  };
}

export async function exercise(pins) {
  const wasm = await (await fetch("/dist/occt-wasm.wasm")).arrayBuffer();
  using kernel = await OcctKernel.init({ wasm });
  const call = precisionCaller({ bindAdapter, brepFormat, factory: occtAdapter, pins });
  const bodies = {}, record = recorder(kernel, bodies);
  const blank = async lengthMm => get(await call("extrude", { lengthMm, widthMm: 8, heightMm: 6 }, [], ["pad/1"]), "pad/1");
  const seed = await blank(10);
  const row = await pattern(call, seed, record);
  const edited = await blank(11);
  const changed = await call("linear-members", { count: 4, pitchMm: 14, omitMask: 6 }, [edited], ["row/copy/3", edited.id]);
  await record("slot-edit", get(changed, "row/copy/3"));
  const flipped = await mirror(kernel, call, record);
  const pair = await operations(kernel, call, seed, record);
  const stale = await call("mirror-body", { planeXMm: 0 }, [{ ...seed, sha256: edited.sha256 }], [seed.id, "flip/mirror"]);
  return { bodies, row, flipped, pair, stale: stale.reason, preserved: await digest(seed.data) === seed.sha256 };
}
