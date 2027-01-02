import type { Recipe, Result } from "@prism3d/cad";
import { bindAdapter, type Adapter } from "@prism3d/cad/adapter";
import { solidcoreAdapter } from "@prism3d/cad/solidcore";
import { verifier, type Activation, type Source } from "../../src/activation";
import { cadAdmissionStorage, withCadReservation } from "../../src/cad-admission";
import { hash } from "../../src/cad-pin";
import { refreshCatalog, type SignedCatalog } from "../../src/catalog";
import { fields, type ExtensionManifest } from "../../src/manifest";
import { checkRecipe, compatibility, engine, envelope, limits, policy, type Selection } from "./profile";

type Verified = Extract<Activation, { status: "verified" }>;
type Fence = () => string | null;
type Identity = { readonly id: string; readonly recipeSha256: string };
type Mode = "ordinary" | "cancel" | "withdraw" | "stale" | "timeout";
const no = (reason: string) => ({ ok: false as const, reason });

export function provisionSolidLedger() {
  const { name, store, key } = cadAdmissionStorage;
  return new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    let created = false;
    open.onupgradeneeded = () => {
      created = true;
      const { ceilingBytes, residentBytes } = envelope;
      open.result.createObjectStore(store).add({ version: 1, ceilingBytes, residentBytes, active: null, retained: [] }, key);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      open.result.close();
      if (created) resolve();
      else reject(Error("Solid trial needs a fresh storage partition"));
    };
  });
}

interface Binding {
  readonly publicKey: string;
  readonly catalog: SignedCatalog;
  readonly selection: Selection;
  readonly grant: Selection | null;
  readonly qualified: Selection | null;
  readonly source: Source;
}

interface Job extends Binding {
  readonly recipe: Recipe;
  readonly stock: readonly number[];
  readonly mode: Mode;
  readonly withdrawal: SignedCatalog;
}

function same(value: Selection | null, selected: Selection) {
  return value?.id === selected.id && value.version === selected.version && value.sha256 === selected.sha256
    && value.inventorySha256 === selected.inventorySha256 && compatibility(value) === compatibility(selected);
}

function authorization({ selection, grant, qualified }: Binding) {
  if (!same(grant, selection)) return "permission";
  return same(qualified, selection) ? null : "unqualified";
}

function packageCheck(entry: ExtensionManifest, selection: Selection) {
  const module = entry.artifacts.find(file => file.role === "module");
  const data = entry.artifacts.filter(file => file.role === "data");
  const expected = hash(new TextEncoder().encode(compatibility(selection)));
  const includes = (name: string, sha256: string) => data.some(file => file.name === name && file.sha256 === sha256);
  const bytes = entry.artifacts.reduce((total, file) => total + file.bytes, 0);
  return module?.sha256 === engine && bytes <= envelope.packageBytes && entry.permissions.length === 2
    && data.length === 2 && includes("compatibility.json", expected) && includes("inventory.json", selection.inventorySha256)
    ? null : "incompatible";
}

function activate(binding: Binding, signal: AbortSignal) {
  const { publicKey, catalog, selection, source } = binding;
  return verifier(publicKey, catalog, { assetBase: "/packages/", lifetime: signal },
    manifest => packageCheck(manifest, selection))(selection, policy, source);
}

/** A charge for release delivery and cache publication, not for evaluating an engine. */
export async function verifySolid(binding: Binding) {
  const denied = authorization(binding);
  if (denied) return denied;
  const booked = await withCadReservation(envelope.verificationBytes, async () => {
    const result = await activate(binding, AbortSignal.timeout(limits.timeoutMs));
    return { value: result.status === "verified" ? "verified" : result.reason, retainedBytes: envelope.verificationBytes };
  });
  return booked.status === "settled" ? booked.value : booked.status;
}

function readyMessage(value: unknown, job: Identity) {
  return fields(value, ["status", "id", "recipeSha256"]) && value["status"] === "loaded"
    && value["id"] === job.id && value["recipeSha256"] === job.recipeSha256;
}

function gatedAdapter(recipe: Recipe, wasm: Blob, activity: Activity): Adapter {
  let identity: Identity | undefined;
  const adapter = solidcoreAdapter(recipe.pins, () => {
    const worker = new Worker("/solidcore-worker.js", { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<unknown>) => {
      if (!identity || !readyMessage(event.data, identity)) return; // SDK checks terminal reply identity.
      event.stopImmediatePropagation();
      const permit = identity;
      void activity.loaded().then(() => {
        if (!activity.fence()) worker.postMessage(permit);
      }).catch(activity.cancel);
    });
    worker.postMessage(wasm);
    return worker;
  });
  return {
    ...adapter,
    open(budget) {
      const session = adapter.open(budget);
      return { dispose: () => session.dispose(), run(job) {
        identity = { id: job.id, recipeSha256: job.recipeSha256 };
        return session.run(job);
      } };
    },
  };
}

async function output(result: Result) {
  if (!result.ok) return result;
  const [port] = result.outputs;
  if (!port || result.outputs.length !== 1) return no("invalid-result");
  return { ok: true as const, id: port.id, representation: port.representation, outputSha256: port.sha256,
    bytes: port.bytes, recipeSha256: result.provenance.recipeSha256 };
}

interface Activity {
  readonly signal: AbortSignal;
  readonly loaded: () => Promise<void>;
  readonly cancel: () => void;
  readonly verified: (value: Verified) => void;
  readonly fence: Fence;
  readonly read: () => Blob[];
  readonly beforeDelivery: () => void;
}

function reserve(job: Job, json: string, activity: Activity) {
  return withCadReservation(envelope.invocationBytes, async () => {
    const approved = await activate(job, activity.signal);
    const retainedBytes = envelope.invocationBytes;
    if (approved.status !== "verified") return { value: no(approved.reason), retainedBytes };
    activity.verified(approved);
    const denied = activity.fence();
    if (denied) return { value: no(denied), retainedBytes };
    const client = bindAdapter(gatedAdapter(job.recipe, approved.module, activity), limits, activity.signal);
    const value = await output(await client.evaluate(json, activity.read()));
    activity.beforeDelivery();
    return { value, retainedBytes };
  });
}

function preflight(job: Job) {
  const denied = authorization(job);
  if (denied) return denied;
  if (!checkRecipe(job.recipe, job.selection)) return "unsupported";
  const adapter = solidcoreAdapter(job.recipe.pins, () => { throw Error("Metadata only"); });
  const need = adapter.requirements(job.recipe);
  if (!need) return "unsupported";
  return need === "limit" || need.workingBytes > limits.maxWorkingBytes ? "limit" : null;
}

function lifecycle(job: Job, start: number) {
  const cancel = new AbortController(), timeout = AbortSignal.timeout(limits.timeoutMs);
  const grant = new AbortController();
  let current: Verified | undefined;
  let stale = false, reads = 0, starts = 0;
  const fence = () => {
    if (performance.now() - start >= limits.timeoutMs) return "timeout";
    if (cancel.signal.aborted) return "cancelled";
    return current?.current() ?? (stale ? "stale" : null);
  };
  const activity: Activity = {
    signal: AbortSignal.any([cancel.signal, grant.signal, timeout]), fence,
    cancel: () => cancel.abort(),
    async loaded() {
      starts++;
      if (job.mode === "cancel") cancel.abort();
      if (job.mode === "timeout" && !timeout.aborted) {
        await new Promise<void>(resolve => timeout.addEventListener("abort", () => resolve(), { once: true }));
      }
      if (job.mode !== "withdraw") return;
      if (await refreshCatalog(job.publicKey, job.withdrawal, grant.signal)) throw Error("Withdrawal failed");
      grant.abort();
    },
    verified(value) { current = value; },
    read() { return job.recipe.inputs.map(() => { reads++; return new Blob([Uint8Array.from(job.stock)]); }); },
    beforeDelivery() { stale = job.mode === "stale"; },
  };
  return { activity, stats: () => ({ reads, starts, elapsedMs: performance.now() - start }) };
}

export async function solidCase(job: Job) {
  const start = performance.now();
  const denied = preflight(job);
  if (denied) return { result: no(denied), reads: 0, starts: 0, elapsedMs: 0 };
  const { activity, stats } = lifecycle(job, start);
  const booked = await reserve(job, JSON.stringify(job.recipe), activity);
  const changed = activity.fence();
  return { result: changed ? no(changed) : booked.status === "settled" ? booked.value : no(booked.status), ...stats() };
}
