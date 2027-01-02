import { Evaluator, type Pins } from "@prism3d/cad";
import { decodeMesh } from "@prism3d/cad/analysis";
import { discover, type Values } from "@prism3d/cad/generator";
import { evaluateOrganizer, organizerDescription } from "@prism3d/cad/organizer";
import { withCadReservation } from "../../src/cad-admission";
import { approval, refreshCatalog, type SignedCatalog } from "../../src/catalog";
import { expandAdmitted, type Binding } from "../organizer/admitted";
import { declarationSha256, envelope, policy, type Build } from "../organizer/protocol";
import { inspectRecess, measuredTool } from "../../cad/browser/organizer-recess";

export { measuredTool };

function heightMm(bytes: Uint8Array) {
  const z = decodeMesh(bytes, 0).points.map(point => point[2]);
  return Math.max(...z) - Math.min(...z);
}

export function measureRecess(stock: Uint8Array, cut: Uint8Array, gauge: Uint8Array, columns: number) {
  return { ...inspectRecess(stock, cut, gauge, columns), stockHeightMm: heightMm(stock), cutHeightMm: heightMm(cut) };
}

interface Expansion {
  readonly publicKey: string;
  readonly catalog: SignedCatalog;
  readonly selected: Binding;
  readonly authorized: Binding | null;
  readonly qualified: Binding | null;
  readonly loaded: Build;
  readonly stock: Pins;
  readonly revision: string;
}

/** Read the original declaration against signed metadata. No package delivery here. */
export async function discoverOrganizer({ publicKey, catalog, selected }: Expansion, json: string) {
  const approved = await approval(publicKey, catalog, selected, "release", new AbortController().signal);
  if (typeof approved === "string") return { ok: false as const, reason: approved };
  const { entry } = approved;
  if (entry.kind !== policy.kind || entry.runtime !== policy.runtime) return { ok: false as const, reason: "incompatible" };
  const declaration = entry.artifacts.find(({ name, role }) => name === "declaration.json" && role === "data");
  const result = await discover(json);
  if (!result.ok || result.declarationSha256 !== declarationSha256 || declaration?.sha256 !== result.declarationSha256) {
    return { ok: false as const, reason: "incompatible" };
  }
  return result;
}

export function expandOrganizer(request: Expansion, values: Values, source: "release" | "cache") {
  const { publicKey, catalog, selected, authorized, qualified, loaded, stock, revision } = request;
  const lifetime = new AbortController().signal;
  // A provider description binds the recipe; it is not a grant to run it.
  return expandAdmitted({
    publicKey, catalog, lifetime, loaded, provider: organizerDescription(stock),
    current: () => ({ revision, grant: authorized, qualified }),
  }, { selected, revision, source, values, cancel: new AbortController().signal });
}

export function withdrawOrganizer(publicKey: string, catalog: SignedCatalog) {
  return refreshCatalog(publicKey, catalog, new AbortController().signal);
}

function allowed(expected: Pins, grant: Pins | null) {
  return grant && grant.engine === expected.engine && grant.adapter === expected.adapter && grant.extension === expected.extension;
}

async function buildStock(json: string, pins: Pins) {
  let calls = 0;
  const client = new Evaluator(organizerDescription(pins), { maxInputBytes: 1, maxOutputBytes: 20000, timeoutMs: 1000 },
    job => { calls++; return evaluateOrganizer(job); },
    { grant: new AbortController().signal, check: () => undefined });
  const result = await client.rebuild("bin", json, []);
  if (!result.ok) return { status: result.reason, calls };
  const [bin] = result.outputs;
  if (result.outputs.length !== 1 || bin?.id !== "bin" || bin.space !== "design" || bin.units !== "mm") {
    throw Error("Wrong stock output");
  }
  return {
    status: "complete" as const, calls, id: bin.id, sha256: bin.sha256,
    bytes: [...new Uint8Array(await bin.data.arrayBuffer())],
  };
}

/** A separately selected host-owned SDK fixture, never executable package JavaScript. */
export async function authorizedStock(json: string, pins: Pins, grant: Pins | null) {
  if (!allowed(pins, grant)) return { status: "permission" as const, calls: 0 };
  const booked = await withCadReservation(envelope.jobBytes, async () => ({
    value: await buildStock(json, pins), retainedBytes: envelope.jobBytes,
  }));
  return booked.status === "settled" ? booked.value : { status: booked.status, calls: 0 };
}
