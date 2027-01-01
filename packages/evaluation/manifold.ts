import { booleanAdapter, runBoolean, type BooleanRequest, type BooleanTiming } from "./boolean";
import type { Pins } from "./protocol";

export { meshFormat, type BooleanRequest, type BooleanTiming } from "./boolean";

/** The host owns the worker script and supplies the verified module bytes inside it. */
export function manifoldAdapter(pins: Pins, createWorker: () => Worker) {
  return booleanAdapter(pins, createWorker);
}

export function runManifold(request: BooleanRequest, approved: Blob, observe?: (timing: BooleanTiming) => void) {
  return runBoolean(request, approved, undefined, observe);
}
