import {
  admitInspection, admitPackedQuery, decodeMesh, inspectionLimits, inspectMesh, queryLimits,
  type MeshQuery, type PackedInspection, type PackedQueryResult, type PackedSurface, type QueryLimits,
} from "@prism3d/cad/analysis";
import { loft, openStrip, overlap } from "./dense-fixtures.ts";

export async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

interface Reply<T> {
  result: T;
  inspectionMs: number;
  replyBytes: number;
}

export async function dispatch<T>(job: unknown, buffers: ArrayBuffer[], interrupt: boolean, timeout = 30_000) {
  const worker = new Worker("/dense-worker.js", { type: "module" });
  let timer: number | undefined, cancel: number | undefined;
  try {
    return await new Promise<Reply<T> | "cancelled">((resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error("Inspection timed out")), timeout);
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessage = ({ data }) => {
        if (data === "started") {
          if (interrupt) cancel = window.setTimeout(() => resolve("cancelled"), 50);
          return;
        }
        const { reply, inspectionMs, bytes, replyBytes } = data;
        const result = JSON.parse(new TextDecoder().decode(reply));
        if (bytes) result.candidate.bytes = bytes;
        if (data.maskBytes) result.candidate.mask.bytes = data.maskBytes;
        resolve({ result, inspectionMs, replyBytes });
      };
      worker.postMessage(job, buffers);
    });
  } finally {
    window.clearTimeout(timer);
    window.clearTimeout(cancel);
    worker.terminate();
  }
}

async function invoke(source: Uint8Array<ArrayBuffer>, expected: string, interrupt: boolean) {
  const admission = admitInspection(source.subarray(0, 8), source.length, inspectionLimits);
  if (!admission.ok) throw new Error(`Unexpected preflight refusal: ${admission.reason}`);
  const start = performance.now();
  const bytes = source.slice();
  const copyMs = performance.now() - start;
  const job = { bytes, digest: expected, limits: inspectionLimits };
  const response = await dispatch<PackedInspection>(job, [bytes.buffer], interrupt);
  return { response, copyMs, elapsedMs: performance.now() - start };
}

function capacity(faces: number, points = faces / 2 + 2) {
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint32(0, points, true);
  view.setUint32(4, faces, true);
  return admitInspection(header, 8 + 12 * (points + faces), inspectionLimits);
}

async function controls() {
  const crowded = overlap();
  const refused = await invoke(crowded, await digest(crowded), false);
  if (refused.response === "cancelled") throw new Error("Unexpected cancellation");
  // Three copies of one face exercise non-manifold and intersection witnesses.
  const small = crowded.slice(0, 8 + 12 * (3 + 3));
  new DataView(small.buffer).setUint32(4, 3, true);
  const expected = await digest(small);
  const reference = inspectMesh(decodeMesh(small, 0));
  const measured = await invoke(small, expected, false);
  const broken = small.slice();
  new DataView(broken.buffer).setUint32(44, 3, true);
  const replaced = await invoke(broken, expected, false);
  const malformed = await invoke(broken, await digest(broken), false);
  if (measured.response === "cancelled" || !measured.response.result.ok) throw new Error("Missing witnesses");
  if (replaced.response === "cancelled" || malformed.response === "cancelled") throw new Error("Missing controls");
  return {
    matchesReference: JSON.stringify(measured.response.result.report) === JSON.stringify(reference),
    replaced: replaced.response.result, malformed: malformed.response.result,
    crowded: refused.response.result, crowdedMs: refused.elapsedMs,
    capacity: [capacity(500_000), capacity(2_000_000)],
  };
}

async function sample(bytes: Uint8Array<ArrayBuffer>, expected: string, faces: number) {
  const { response, copyMs, elapsedMs } = await invoke(bytes, expected, false);
  if (response === "cancelled" || !response.result.ok) throw new Error(JSON.stringify(response));
  const { report, work } = response.result;
  if (report.defects.length || report.components.length !== 1 || report.components[0]!.length !== faces) {
    throw new Error("Expected one defect-free shell");
  }
  if (await digest(bytes) !== expected) throw new Error("Changed source");
  return {
    copyMs, elapsedMs, inspectionMs: response.inspectionMs, replyBytes: response.replyBytes,
    work, volumeMm3: report.volumeMm3,
  };
}

export async function exercise(organic: boolean, repeats: number) {
  const { bytes, faces, volume } = loft(organic);
  const expected = await digest(bytes);
  const checks = await controls();
  const cancelled = await invoke(bytes, expected, true);
  if (cancelled.response !== "cancelled" || await digest(bytes) !== expected) throw new Error("Cancellation failed");
  const runs = [];
  for (let i = 0; i < repeats; i++) runs.push(await sample(bytes, expected, faces));
  return {
    faces, expectedVolumeMm3: volume, sha256: expected, cancelMs: cancelled.elapsedMs,
    ...checks, runs,
  };
}

export async function vertexBoundary() {
  const bytes = openStrip();
  const expected = await digest(bytes);
  const admitted = admitInspection(bytes, bytes.length, inspectionLimits);
  const { response, elapsedMs, copyMs } = await invoke(bytes, expected, false);
  if (response === "cancelled" || await digest(bytes) !== expected) throw new Error("Changed strip");
  return { admitted, elapsedMs, copyMs, ...response, oneAbove: capacity(99_990, 60_001) };
}

async function queryJob(source: PackedSurface, query: MeshQuery, interrupt = false, limits: QueryLimits = queryLimits) {
  const admission = admitPackedQuery(source, query, limits);
  if (!admission.ok) throw new Error("Unexpected aggregate refusal");
  const start = performance.now();
  const buffers: ArrayBuffer[] = [];
  function transfer(surface: PackedSurface) {
    const bytes = surface.bytes.slice();
    buffers.push(bytes.buffer);
    return { ...surface, bytes };
  }
  const job = {
    source: transfer(source), limits,
    query: "other" in query ? { ...query, other: transfer(query.other) } : query,
  };
  const copyMs = performance.now() - start;
  const response = await dispatch<PackedQueryResult>(job, buffers, interrupt);
  const elapsedMs = performance.now() - start;
  for (const item of "other" in query ? [source, query.other] : [source]) {
    if (await digest(item.bytes as Uint8Array<ArrayBuffer>) !== item.sha256) throw new Error("Changed input");
  }
  return { response, copyMs, elapsedMs };
}

async function packed(bytes: Uint8Array<ArrayBuffer>) {
  return { bytes, errorMm: 0, sha256: await digest(bytes) };
}

async function querySamples(body: PackedSurface, query: MeshQuery) {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const { response, copyMs, elapsedMs } = await queryJob(body, query);
    if (response === "cancelled" || !response.result.ok) throw new Error(JSON.stringify(response));
    samples.push({ ...response, copyMs, elapsedMs });
  }
  return samples;
}

async function interruptedQuery(source: PackedSurface, query: MeshQuery) {
  const interrupted = await queryJob(source, query, true);
  if (interrupted.response !== "cancelled") throw new Error("Expected cancellation");
  return interrupted.elapsedMs;
}

async function limitedQuery(source: PackedSurface, query: MeshQuery, limits: QueryLimits) {
  const { response } = await queryJob(source, query, false, limits);
  if (response === "cancelled" || response.result.ok) throw new Error("Expected refusal");
  return response.result;
}

export async function sections(organic: boolean) {
  const source = await packed(loft(organic).bytes);
  const section = (height: number): MeshQuery => ({
    kind: "section", plane: { origin: [0, 0, height], normal: [0, 0, 1] },
  });
  const middle = section(organic ? 18 : 12);
  // The smaller loft may finish before the 50 ms cancellation signal.
  const cancelMs = organic ? await interruptedQuery(source, middle) : null;
  const refusal = await limitedQuery(source, middle, { ...queryLimits, segments: 1 });
  const runs = await querySamples(source, middle);
  const { response } = await queryJob({ ...source, errorMm: 0.01 }, section(0));
  if (response === "cancelled" || !response.result.ok) throw new Error("Expected bottom section");
  return { runs, cancelMs, refusal, sha256: source.sha256, bottom: response };
}

export async function queries(separated: boolean) {
  const shift = separated ? 1 / 128 : 0;
  const source = await packed(openStrip(101, 51));
  const other = await packed(openStrip(101, 51, shift));
  const comparison = { kind: "deviation", other } as const;
  const cancelMs = await interruptedQuery(source, comparison);
  const refusal = await limitedQuery(source, comparison, { ...queryLimits, candidates: 1 });
  const runs = [];
  const requests: MeshQuery[] = [
    comparison, { kind: "clearance", other }, { kind: "nearest", point: [0, 0, -1] },
    { kind: "probe", faces: [0, 1, 2, 3, 100, 1000, 5000, 9999] },
  ];
  const cylinder = await packed(loft(false, 8).bytes);
  for (const query of requests) {
    const body = query.kind === "probe" ? cylinder : source;
    runs.push(await querySamples(body, query));
  }
  return {
    runs, cancelMs, refusal, shift,
    digests: [source.sha256, other.sha256, cylinder.sha256],
  };
}
