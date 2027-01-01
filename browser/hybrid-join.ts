import type { Point } from "@prism3d/cad/analysis";
import { denseJoinLimits, type DenseJoinLimits, type DenseJoinPlan, type joinDense } from "@prism3d/cad/attachments";
import type { Pins } from "@prism3d/cad";
import type { BooleanTiming } from "@prism3d/cad/manifold";
import { miniature, ring } from "./hybrid-dense.ts";
import { encode } from "./hybrid-fixture.ts";

type Inputs = Parameters<typeof joinDense>[0];
type Join = Awaited<ReturnType<typeof joinDense>>;
type Mounted = Pick<Inputs, "solid" | "conversion"> & { part: DenseJoinPlan["mount"] };
type Mode = "run" | "cancel" | "stale" | "extra-shell";
type JoinTiming = {
  workerMs: number; roundTripMs: number; throughUnionMs: number | null; evaluatedMs: number | null; bridge: BooleanTiming | null;
};
const radius = 4, x = 22, y = 17.5;

async function digest(blob: Blob) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())),
    b => b.toString(16).padStart(2, "0")).join("");
}

function fixture(baseZ: number, offsetX: number) {
  const source = miniature();
  const placed = (p: Point, z = p[2]): Point => [Math.fround(p[0] + offsetX), Math.fround(p[1]), Math.fround(z)];
  const figure = encode({ ...source, points: source.points.map((p, i) => placed(p, i < 16 ? baseZ : p[2])) });
  return { figure, collar: ring(10, radius).map(p => placed(p)) };
}

// Integrate the independently supplied packed source and converted mount,
// without using SDK volume reports, face groups, or output triangulation.
async function signedVolume(blob: Blob) {
  const bytes = new DataView(await blob.arrayBuffer());
  const points = bytes.getUint32(0, true);
  const first = 8 + 12 * points;
  function point(offset: number) {
    const index = 8 + 12 * bytes.getUint32(offset, true);
    return [bytes.getFloat32(index, true), bytes.getFloat32(index + 4, true), bytes.getFloat32(index + 8, true)] as const;
  }
  let sum = 0;
  for (let i = first; i < bytes.byteLength; i += 12) {
    const [a, b, c] = point(i), [d, e, f] = point(i + 4), [g, h, j] = point(i + 8);
    sum += a * (e * j - f * h) + b * (f * g - d * j) + c * (d * h - e * g);
  }
  return sum / 6;
}

// In the admitted fixture the mount surrounds the whole straight foot at
// z=5..6. Its overlap is exactly one millimetre times this stored polygon.
function collarArea(rim: readonly Point[]) {
  return rim.reduce((area, [x0, y0], i) => {
    const [x1, y1] = rim[(i + 1) % rim.length]!;
    return area + x0 * y1 - x1 * y0;
  }, 0) / 2;
}

async function sources(mount: Mounted, pins: Pins, baseZ = 5, offsetX = 0): Promise<{ inputs: Inputs; plan: DenseJoinPlan }> {
  const { figure, collar } = fixture(baseZ, offsetX);
  if (!mount.conversion.ok) throw Error("Missing joined conversion");
  const exactMount = mount.conversion.result.outputs[0]!.data;
  const volumeMm3 = await signedVolume(figure) + await signedVolume(exactMount) - collarArea(collar);
  const plan: DenseJoinPlan = {
    version: 1, invocation: "join", figure: { id: "figure", revision: `figure-${baseZ}-${offsetX}`, sha256: await digest(figure) },
    mount: mount.part, seam: { name: "figure/collar", origin: [x + offsetX, y, 10], direction: [0, 0, 1], ring: collar },
    requiredProtection: [], union: { pins, toleranceMm: 0.001 },
    overlap: { centre: [x + offsetX, y, 5.5], radiusMm: 0.25 },
    output: { id: "joined", pose: [[15, 10, 0], [mount.part.pose[1][0], 10, 0], [x + 2 + offsetX, y, 22]],
      volumeMm3, volumeToleranceMm3: 0.001 },
  };
  return { inputs: { figure, solid: mount.solid, conversion: mount.conversion }, plan };
}

function invoke(
  module: Blob, { inputs, plan }: Awaited<ReturnType<typeof sources>>,
  mode: Mode = "run", limits: DenseJoinLimits = denseJoinLimits, options?: Parameters<typeof joinDense>[5], measure = false,
) {
  const start = measure ? performance.now() : 0;
  const worker = new Worker("/hybrid-join-worker.js", { type: "module" });
  let timer: number;
  return new Promise<{ result: Join; dispatches: number; timing?: JoinTiming }>((resolve, reject) => {
    timer = window.setTimeout(() => reject(Error("Dense join worker timed out")), 30_000);
    worker.onmessage = ({ data }) => {
      if (data !== "union-started") {
        if (data.timing) data.timing.roundTripMs = performance.now() - start;
        return resolve(data);
      }
      if (mode === "cancel") {
        worker.terminate();
        resolve({ result: { ok: false, reason: "cancelled" }, dispatches: 1 });
      }
    };
    worker.onerror = event => reject(Error(event.message));
    worker.postMessage({ args: [inputs, plan, limits], module, mode, options, measure });
  }).finally(() => { clearTimeout(timer); worker.terminate(); });
}

async function accept(module: Blob, bound: Awaited<ReturnType<typeof sources>>) {
  const { result, dispatches } = await invoke(module, bound);
  if (!result.ok) throw Error(`Dense join: ${JSON.stringify(result)}`);
  if (dispatches !== 1 || JSON.stringify(result.plan) !== JSON.stringify(bound.plan)) throw Error("Wrong join binding");
  const { part, work, reservation, union } = result;
  const bytes = new Blob([part.bytes]);
  if (part.id !== bound.plan.output.id || await digest(bytes) !== part.sha256) throw Error("Wrong join output");
  const { id: invocation, ...local } = union;
  if (!invocation) throw Error("Missing local invocation");
  return { part: { ...part, bytes: Array.from(part.bytes) }, work, reservation, union: local,
    expectedVolumeMm3: bound.plan.output.volumeMm3 };
}

function revised(bound: Awaited<ReturnType<typeof sources>>, changes: Partial<DenseJoinPlan>) {
  return { ...bound, plan: { ...bound.plan, ...changes } };
}

async function rejected(
  module: Blob, bound: Awaited<ReturnType<typeof sources>>, mount: Mounted, pins: Pins, operandBytes: number,
) {
  const { inputs, plan } = bound;
  return {
    gap: await invoke(module, await sources(mount, pins, 7)),
    face: await invoke(module, await sources(mount, pins, 6)),
    edge: await invoke(module, await sources(mount, pins, 5, 14)),
    point: await invoke(module, await sources(mount, pins, 6, 14)),
    collar: await invoke(module, revised(bound, { seam: { ...plan.seam, ring: [...plan.seam.ring].reverse() } })),
    source: await invoke(module, revised(bound, { figure: { ...plan.figure, sha256: "0".repeat(64) } })),
    conversion: await invoke(module, revised(bound, { mount: { ...plan.mount, conversionId: "outdated" } })),
    protect: await invoke(module, revised(bound, { requiredProtection: ["mount/seat"] })),
    budget: await invoke(module, bound, "run", { ...denseJoinLimits, operandBytes: operandBytes - 1 }),
    staleUnion: await invoke(module, { inputs, plan }, "stale"),
    extraShell: await invoke(module, bound, "extra-shell"),
    cancelled: await invoke(module, bound, "cancel"),
    wrongVolume: await invoke(module, revised(bound, { output: { ...plan.output, volumeMm3: plan.output.volumeMm3 + 1 } })),
  };
}

export async function denseJoin(original: Mounted, wider: Mounted, pins: Pins) {
  const module = await (await fetch("/boolean.wasm")).blob();
  const bound = await sources(original, pins);
  const baseline = await accept(module, bound);
  const refusals = await rejected(module, bound, original, pins, Math.max(...baseline.work.operandBytes));
  const retry = await accept(module, bound);
  const widened = await accept(module, await sources(wider, pins));
  const { figure, solid } = bound.inputs;
  const figureBytes = Array.from(new Uint8Array(await figure.arrayBuffer()));
  if (await digest(figure) !== bound.plan.figure.sha256 || !original.conversion.ok
    || await digest(solid) !== original.conversion.evidence.sourceSha256) throw Error("Changed joined sources");
  return { figure: { bytes: figureBytes, sha256: bound.plan.figure.sha256 }, baseline, retry, widened, refusals };
}

export { invoke as invokeJoin, signedVolume, sources as joinSources, type Mounted };
