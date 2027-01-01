import { inspectMesh } from "@prism3d/cad/analysis";
import {
  reconstructHandle, replaceMeasuredMount, type HandlePlan, type MountReplacement, type Observation,
} from "@prism3d/cad/scan";

type Rebuild = Parameters<typeof replaceMeasuredMount>;
type Request = { plan: HandlePlan; scans: readonly Observation[] }
  | { kind: "mount"; grip: Rebuild[0]; options: MountReplacement; accepted: Rebuild[2] };

self.onmessage = ({ data }: MessageEvent<Request>) => {
  self.postMessage("started");
  const start = performance.now();
  if ("kind" in data) {
    const { grip, options, accepted } = data;
    const result = replaceMeasuredMount(grip, options, accepted);
    const volumeMm3 = result.ok ? inspectMesh(result.mesh).volumeMm3 : null;
    self.postMessage({ result, volumeMm3, workerMs: performance.now() - start });
    return;
  }
  const result = reconstructHandle(data.plan, data.scans);
  const volumeMm3 = result.ok ? inspectMesh(result.mesh).volumeMm3 : null;
  self.postMessage({ result, volumeMm3, workerMs: performance.now() - start });
};
