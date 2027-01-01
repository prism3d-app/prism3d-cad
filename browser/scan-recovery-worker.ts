import { inspectMesh } from "@prism3d/cad/analysis";
import { reconstructHandle, type HandlePlan, type Observation } from "@prism3d/cad/scan";

self.onmessage = ({ data }: MessageEvent<{ plan: HandlePlan; scans: readonly Observation[] }>) => {
  self.postMessage("started");
  const start = performance.now();
  const result = reconstructHandle(data.plan, data.scans);
  const volumeMm3 = result.ok ? inspectMesh(result.mesh).volumeMm3 : null;
  self.postMessage({ result, volumeMm3, workerMs: performance.now() - start });
};
