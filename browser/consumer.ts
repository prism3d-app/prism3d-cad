// Bundled in a temporary consumer directory with only the packed public entry point.
import { centredOpeningMm } from "@prism3d/cad/qualification";

self.onmessage = ({ data }: MessageEvent<number>) => {
  try {
    self.postMessage(centredOpeningMm(6.2, data));
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    self.postMessage("invalid");
  }
};
