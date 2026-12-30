import type { Session } from "./adapter";
import type { Job, Reply } from "./protocol";

export type SolidRequest = Omit<Job, "signal">;
export const bodyLimit = 256 * 1024;
export const xyz = ["lengthMm", "widthMm", "heightMm"];
export const bore = ["centerXMm", "centerYMm", "radiusMm", "depthMm"];

/** The host creates a fresh, interruptible worker for this one solid invocation. */
export function solidSession(worker: Worker): Session {
  return {
    run({ id, recipeSha256, recipe, sources }) {
      return new Promise<Reply>((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = worker.onmessageerror = () => reject(new Error("Solid worker failed"));
        worker.postMessage({ id, recipeSha256, recipe, sources } satisfies SolidRequest);
      });
    },
    dispose() { worker.terminate(); },
  };
}
