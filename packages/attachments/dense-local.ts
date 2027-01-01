import { maxMeshBytes } from "../analysis/geometry.ts";
import { validDigest } from "../analysis/packed.ts";
import { identifier, sha256 } from "../evaluation/protocol.ts";
import type { DenseLimits, DenseSources } from "./dense-source.ts";

type Figure = DenseSources["figure"];
type Binding = {
  readonly builderSha256: string;
  readonly selectionSha256: string;
  readonly protectionSha256: string;
};
export type LocalLayout = { readonly stockTriangles: number; readonly stockVertices: number };
type Port = { readonly id: string; readonly bytes: number; readonly sha256: string; readonly stock?: LocalLayout };
type Union = { readonly id: string; readonly recipeSha256: string; readonly outputSha256: string; readonly bytes: number };

/** Keep this independently of the returned local meshes. Not portable authority. */
export interface DenseLocalRecord {
  readonly version: 1;
  readonly key: string;
  readonly invocation: string;
  readonly figure: Figure;
  readonly ports: readonly Port[];
  readonly union?: Union;
}

export interface DenseLocalBlob {
  readonly id: string;
  readonly data: Blob;
}

/** Omit to run cold without retaining any local output. */
export interface DenseLocalOptions {
  readonly binding: Binding;
  readonly prior?: {
    readonly from: Figure;
    readonly approved: DenseLocalRecord;
    readonly outputs: readonly DenseLocalBlob[];
  };
}

export type LocalPart = { readonly id: string; readonly bytes: Uint8Array<ArrayBuffer>; readonly stock?: LocalLayout };
export const localMismatch = { ok: false, reason: "local-mismatch" } as const;

function sameFigure(a: Figure, b: Figure) {
  return a.id === b.id && a.revision === b.revision && a.sha256 === b.sha256;
}

export function snapshotLocal<K extends DenseLimits>(
  options: DenseLocalOptions | undefined, plan: DenseSources, budget: K, retentionBytes: number,
) {
  if (options === undefined) return { ok: true, options, budget, retainedBytes: 0, retentionBytes: 0 } as const;
  const { binding, prior } = options;
  if (![binding?.builderSha256, binding?.selectionSha256, binding?.protectionSha256].every(validDigest)) {
    return { ok: false, reason: "invalid-plan" } as const;
  }
  const retainedBytes = prior ? priorBytes(prior, plan.figure) : 0;
  if (retainedBytes === null) return localMismatch;
  if (retainedBytes > budget.inputBytes) return { ok: false, reason: "limit", limit: "inputBytes" } as const;
  if (retentionBytes > budget.outputBytes) return { ok: false, reason: "limit", limit: "outputBytes" } as const;
  return { ok: true, options: structuredClone(options), retainedBytes, retentionBytes,
    budget: { ...budget, inputBytes: budget.inputBytes - retainedBytes, outputBytes: budget.outputBytes - retentionBytes } } as const;
}

function isRemoteRevision(current: Figure, from: Figure) {
  return current.id === from.id && current.revision !== from.revision && current.sha256 !== from.sha256;
}

function validLocalBlob(blob: Blob) {
  return blob instanceof Blob && blob.size >= 8 && blob.size <= maxMeshBytes;
}

function boundedBlobs(outputs: readonly DenseLocalBlob[], ports: readonly Port[]) {
  if (!Array.isArray(outputs) || outputs.length < 1 || outputs.length > 2) return null;
  if (!Array.isArray(ports) || ports.length !== outputs.length) return null;
  const blobs = outputs.map(output => output.data);
  if (!blobs.every(validLocalBlob)) return null;
  return blobs.reduce((bytes, blob) => bytes + blob.size, 0);
}

function priorBytes({ approved, from, outputs }: NonNullable<DenseLocalOptions["prior"]>, current: Figure) {
  if (!sameFigure(from, approved.figure) || !isRemoteRevision(current, from)) return null;
  return boundedBlobs(outputs, approved.ports);
}

export function localReservation<T extends DenseLimits>(reservation: T, retainedBytes: number, retentionBytes: number) {
  return { ...reservation, inputBytes: reservation.inputBytes + retainedBytes, outputBytes: reservation.outputBytes + retentionBytes };
}

export async function denseLocalKey(
  plan: DenseSources, options: DenseLocalOptions, operands: readonly [string, string], mode: string, controls: unknown[],
) {
  const { mount, seam, figure, requiredProtection } = plan;
  const { builderSha256, selectionSha256, protectionSha256 } = options.binding;
  // Deliberately exclude the upper source/volume and outer invocation. The
  // ordered inputs below are the entire authority for the local operation.
  const identity = [1, mode, builderSha256, selectionSha256, protectionSha256, figure.id,
    [mount.id, mount.revision, mount.sha256, mount.recipeJson, mount.conversionId, mount.surfaceErrorMm, mount.pose],
    [seam.name, seam.origin, seam.direction, seam.ring], requiredProtection, operands, controls];
  return sha256(new TextEncoder().encode(JSON.stringify(identity)));
}

async function readPort(expected: Port, blobs: readonly DenseLocalBlob[], maxBytes: number) {
  const data = blobs.find(blob => blob.id === expected.id)?.data;
  if (!data || data.size !== expected.bytes || data.size > maxBytes) return;
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (await sha256(bytes) !== expected.sha256) return;
  return { id: expected.id, bytes, ...(expected.stock ? { stock: expected.stock } : {}) };
}

export async function readLocal(
  prior: NonNullable<DenseLocalOptions["prior"]>, key: string, ids: readonly string[], maxBytes = maxMeshBytes,
) {
  const { approved, outputs } = prior;
  if (approved.version !== 1 || approved.key !== key || !identifier(approved.invocation)) return;
  if (approved.ports.length !== ids.length || outputs.length !== ids.length) return;
  const ports = ids.map(id => approved.ports.find(port => port.id === id));
  if (ports.some(port => !port)) return;
  const result = await Promise.all(ports.map(port => readPort(port!, outputs, maxBytes)));
  return result.every(port => port !== undefined) ? result : undefined;
}

export async function retainLocal(
  plan: DenseSources, key: string, parts: readonly LocalPart[], prior?: DenseLocalRecord, union?: Union,
) {
  const ports = await Promise.all(parts.map(async ({ id, bytes, stock }) => ({
    id, bytes: bytes.byteLength, sha256: await sha256(bytes), ...(stock ? { stock } : {}),
  })));
  const record: DenseLocalRecord = {
    version: 1, key, invocation: plan.invocation, figure: plan.figure, ports, ...(union ? { union } : {}),
  };
  return { record, outputs: parts.map(part => ({ id: part.id, data: new Blob([part.bytes]) })),
    ...(prior ? { reusedFrom: prior.invocation } : {}) };
}
