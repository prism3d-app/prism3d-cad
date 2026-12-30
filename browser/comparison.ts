import { Evaluator, type Job, type Reply } from "@prism3d/cad";
import { compareCandidate } from "@prism3d/cad/comparison";
import { meshFormat } from "@prism3d/cad/manifold";

const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
const choice = { ...pins, engine: "d".repeat(64) };
const port = { id: "tip", representation: meshFormat };
const op = { operation: "fixture.tip", version: 1, inputs: [], outputs: [meshFormat] };
const limits = { maxInputBytes: 128, maxOutputBytes: 128, maxWorkingBytes: 1024, timeoutMs: 1000 };

function tip(height: number) {
  return async ({ id, recipeSha256 }: Job): Promise<Reply> => {
    const data = new Blob([
      new Uint32Array([4, 4]), new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, height]),
      new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
    ]);
    return { id, recipeSha256, ok: true, outputs: [{ ...port, data }] };
  };
}

self.onmessage = async () => {
  const json = JSON.stringify({ ...op, protocol: 1, pins, parameters: {}, toleranceMm: 0.01, outputs: [port] });
  const original = new Evaluator({ pins, operations: [op] }, limits, tip(1));
  const adopted = await original.evaluate(json, []);
  if (!adopted.ok) throw new Error(adopted.reason);
  const report = await compareCandidate({
    adopted, json, sources: [], pins: choice, required: [op], resolve: () => [], maxVolumeChangeMm3: 0.01,
  }, {
    description: { pins: choice, operations: [op] },
    requirements: () => ({ errorMm: 0, workingBytes: 128, outputBytes: 128 }),
    open: () => ({ run: tip(2), dispose() {} }),
  }, limits, new AbortController().signal, new AbortController().signal);
  if (!report.ok) throw new Error(report.reason);
  self.postMessage({ compatible: report.compatible, changed: report.changes.filter(c => c.changed).map(c => c.id) });
};
