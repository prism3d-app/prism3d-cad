import {
  inspectPackedMesh, queryPackedMesh, type InspectionLimits, type MeshQuery, type PackedSurface, type QueryLimits,
} from "@prism3d/cad/analysis";

type Job = {
  bytes: Uint8Array;
  digest: string;
  limits: InspectionLimits;
} | { source: PackedSurface; query: MeshQuery; limits: QueryLimits };

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  const start = performance.now();
  const job = "query" in data ? queryPackedMesh(data.source, data.query, data.limits)
    : inspectPackedMesh(data.bytes, 0, data.limits, data.digest);
  // The private snapshot and digest request now exist. The host may stop
  // the worker even while the synchronous geometry code is running.
  self.postMessage("started");
  const result = await job;
  const inspectionMs = performance.now() - start;
  const reply = new TextEncoder().encode(JSON.stringify(result));
  if (result.ok && reply.length > data.limits.reportBytes) throw new Error("Oversized inspection");
  self.postMessage({ reply, inspectionMs }, { transfer: [reply.buffer] });
};
