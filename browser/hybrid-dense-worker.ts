import { fitDense } from "@prism3d/cad/attachments";
import { sculptPackedMesh, sculptLimits } from "@prism3d/cad/sculpt";

type Request = { fit: Parameters<typeof fitDense> } | { sculpt: Parameters<typeof sculptPackedMesh>[0] };

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  self.postMessage("started");
  const result = "fit" in data
    ? await fitDense(...data.fit)
    : await sculptPackedMesh(data.sculpt, { ...sculptLimits, maxMoveMm: 0.125 });
  self.postMessage(result);
};
