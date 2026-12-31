import { compareCorrection, type CorrectionPlan, type PackedSurface } from "@prism3d/cad/analysis";

self.onmessage = async ({ data }: MessageEvent<{ before: PackedSurface; after: PackedSurface; plan: CorrectionPlan }>) => {
  self.postMessage("started");
  self.postMessage(await compareCorrection(data.before, data.after, data.plan));
};
