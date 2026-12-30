import { booleanAdapter, runBoolean, type BooleanRequest } from "./boolean";
import type { Pins } from "./protocol";

export { meshFormat, type BooleanRequest } from "./boolean";

/** The host owns the worker script and supplies the verified module bytes inside it. */
export function manifoldAdapter(pins: Pins, createWorker: () => Worker) {
  return booleanAdapter(pins, createWorker);
}

export function runManifold(request: BooleanRequest, approved: Blob) {
  return runBoolean(request, approved);
}
