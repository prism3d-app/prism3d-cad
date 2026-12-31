import {
  inspectPackedMesh, queryPackedMesh, type InspectionLimits, type MeshQuery, type PackedSurface, type QueryLimits,
} from "@prism3d/cad/analysis";
import { sculptPackedMesh, type PackedSculptLimits, type SculptJob } from "@prism3d/cad/sculpt";
import { rebuildProtectedSculpt, type ProtectedJob, type ProtectionScope } from "@prism3d/cad/protection";

type Job = {
  bytes: Uint8Array;
  digest: string;
  limits: InspectionLimits;
} | { source: PackedSurface; query: MeshQuery; limits: QueryLimits }
  | { sculpt: SculptJob; limits: PackedSculptLimits }
  | { protected: ProtectedJob; trusted: ProtectionScope; limits: PackedSculptLimits };

function evaluate(data: Job) {
  if ("protected" in data) return rebuildProtectedSculpt(data.protected, data.trusted, data.limits);
  if ("sculpt" in data) return sculptPackedMesh(data.sculpt, data.limits);
  if ("query" in data) return queryPackedMesh(data.source, data.query, data.limits);
  return inspectPackedMesh(data.bytes, 0, data.limits, data.digest);
}

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  const start = performance.now();
  const job = evaluate(data);
  // The private snapshot and digest request now exist. The host may stop
  // the worker even while the synchronous geometry code is running.
  self.postMessage("started");
  const result = await job;
  send(result, performance.now() - start);
};

function encode(result: Awaited<ReturnType<typeof evaluate>>) {
  const candidate = result.ok && "candidate" in result ? result.candidate : null;
  const mask = candidate?.mask;
  const payload = candidate ? { ...result, candidate: { sha256: candidate.sha256, mask: mask && { sha256: mask.sha256 } } } : result;
  const reply = new TextEncoder().encode(JSON.stringify(payload));
  return { reply, bytes: candidate?.bytes, maskBytes: mask?.bytes };
}

function send(result: Awaited<ReturnType<typeof evaluate>>, inspectionMs: number) {
  const { reply, bytes, maskBytes } = encode(result);
  const replyBytes = reply.length + (bytes?.byteLength ?? 0) + (maskBytes?.byteLength ?? 0);
  if (result.ok && replyBytes > result.work.reportBytes) throw new Error("Oversized reply");
  const transfer = bytes ? [reply.buffer, bytes.buffer] : [reply.buffer];
  if (maskBytes) transfer.push(maskBytes.buffer);
  self.postMessage({ reply, bytes, maskBytes, inspectionMs, replyBytes }, { transfer });
}
