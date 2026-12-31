import { hollowMiniature } from "@prism3d/cad/attachments";

self.onmessage = async ({ data }) => {
  self.postMessage("started");
  self.postMessage(await hollowMiniature(data.source, data.recipe, data.limits));
};
