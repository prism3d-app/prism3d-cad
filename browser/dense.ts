import { admitInspection, decodeMesh, inspectionLimits, inspectMesh, type PackedInspection } from "@prism3d/cad/analysis";
import { loft, openStrip, overlap } from "./dense-fixtures.ts";

async function digest(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

interface Reply {
  result: PackedInspection;
  inspectionMs: number;
  replyBytes: number;
}

async function invoke(source: Uint8Array<ArrayBuffer>, expected: string, interrupt: boolean) {
  const admission = admitInspection(source.subarray(0, 8), source.length, inspectionLimits);
  if (!admission.ok) throw new Error(`Unexpected preflight refusal: ${admission.reason}`);
  const start = performance.now();
  const bytes = source.slice();
  const copyMs = performance.now() - start;
  const worker = new Worker("/dense-worker.js", { type: "module" });
  let timer: number | undefined, cancel: number | undefined;
  try {
    const response = await new Promise<Reply | "cancelled">((resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error("Inspection timed out")), 30_000);
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessage = ({ data }) => {
        if (data === "started") {
          if (interrupt) cancel = window.setTimeout(() => resolve("cancelled"), 50);
          return;
        }
        const { reply, inspectionMs } = data;
        resolve({ result: JSON.parse(new TextDecoder().decode(reply)), inspectionMs, replyBytes: reply.length });
      };
      worker.postMessage({ bytes, digest: expected, limits: inspectionLimits }, [bytes.buffer]);
    });
    return { response, copyMs, elapsedMs: performance.now() - start };
  } finally {
    window.clearTimeout(timer);
    window.clearTimeout(cancel);
    worker.terminate();
  }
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
