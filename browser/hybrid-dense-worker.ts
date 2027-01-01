import { fitDense } from "@prism3d/cad/attachments";
import { sculptPackedMesh, sculptLimits } from "@prism3d/cad/sculpt";

type Request = { fit: Parameters<typeof fitDense>; reverseParts: boolean }
  | { sculpt: Parameters<typeof sculptPackedMesh>[0] };

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  self.postMessage("started");
  if ("fit" in data) {
    const result = await fitDense(...data.fit);
    self.postMessage(result.ok && data.reverseParts ? { ...result, parts: [...result.parts].reverse() } : result);
  } else {
    self.postMessage(await sculptPackedMesh(data.sculpt, { ...sculptLimits, maxMoveMm: 0.125 }));
  }
};
