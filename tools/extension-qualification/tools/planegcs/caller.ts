import type { Recipe, Result } from "@prism3d/cad";
import { bindAdapter, type Adapter } from "@prism3d/cad/adapter";
import { planeGcsAdapter } from "@prism3d/cad/planegcs";
import { verifier, type Activation, type Source } from "../../src/activation";
import { withCadReservation } from "../../src/cad-admission";
import { hash } from "../../src/cad-pin";
import { refreshCatalog, type SignedCatalog } from "../../src/catalog";
import { fields, type ExtensionManifest } from "../../src/manifest";
import { provisionTrialLedger } from "../manifold/admission-case";
import { envelope } from "../manifold/admission-limits";
import { compatibility, engine, limits, moduleBytes, policy, review, type Identity, type Selection } from "./profile";

export { provisionTrialLedger };

interface Trial {
  readonly publicKey: string;
  readonly catalog: SignedCatalog;
  readonly withdrawal: SignedCatalog;
  readonly selection: Selection;
  readonly grant: Selection | null;
  readonly qualified: Selection | null;
  readonly recipe: Recipe;
  readonly source: Source;
  readonly sketch: string;
  readonly mode: "ordinary" | "cancel" | "withdraw" | "timeout" | "stale";
}

declare global {
  interface Window {
    waitForSketchCancel(): Promise<void>;
  }
}

type Verified = Extract<Activation, { status: "verified" }>;
type Fence = () => string | null;
const no = (reason: string) => ({ ok: false as const, reason });
const sha256 = (text: string) => hash(new TextEncoder().encode(text));

function same(value: Selection | null, selected: Selection) {
  return value?.id === selected.id && value.version === selected.version && value.sha256 === selected.sha256
    && value.target === selected.target && value.adapter === selected.adapter && value.worker === selected.worker
    && value.inventorySha256 === selected.inventorySha256;
}

function packageCheck(entry: ExtensionManifest, selected: Selection) {
  const module = entry.artifacts.find(file => file.role === "module");
  const data = entry.artifacts.filter(file => file.role === "data");
  const has = (name: string, digest: string) => data.some(file => file.name === name && file.sha256 === digest);
  const bytes = entry.artifacts.reduce((sum, file) => sum + file.bytes, 0);
  return module?.sha256 === engine && module.bytes === moduleBytes && bytes <= envelope.packageBytes
    && entry.permissions.length === 2 && data.length === 2 && has("compatibility.json", sha256(compatibility(selected)))
    && has("inventory.json", selected.inventorySha256) ? null : "incompatible";
}

/** Wrap only startup permission; the public adapter still owns the SDK session and reply. */
function gatedAdapter(recipe: Recipe, wasm: Blob, fence: Fence, loaded: () => Promise<boolean>, cancel: () => void): Adapter {
  let identity: Identity | undefined;
  const adapter = planeGcsAdapter(recipe.pins, () => {
    const worker = new Worker("/planegcs-worker.js", { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (!fields(message, ["status", "id", "recipeSha256"]) || message["status"] !== "loaded") return;
      event.stopImmediatePropagation();
      if (!identity || message["id"] !== identity.id || message["recipeSha256"] !== identity.recipeSha256) {
        cancel();
        return;
      }
      const permit = identity;
      void loaded().then(proceed => {
        if (proceed && !fence()) worker.postMessage(permit);
      }).catch(cancel);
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

async function rendered(result: Result) {
  if (!result.ok) return result;
  const [output] = result.outputs;
  if (!output || result.outputs.length !== 1) return no("invalid-result");
  return { ok: true as const, solution: JSON.parse(await output.data.text()), outputBytes: output.bytes,
    outputSha256: output.sha256, recipeSha256: result.provenance.recipeSha256 };
}

interface Lifecycle {
  readonly lifetime: AbortSignal;
  readonly signal: AbortSignal;
  readonly fence: Fence;
  readonly loaded: () => Promise<boolean>;
  readonly cancel: () => void;
  readonly verified: (assets: Verified) => void;
  readonly read: () => Blob;
  readonly beforeDelivery: () => void;
}

function reserveSketch(job: Trial, json: string, run: Lifecycle) {
  const { selection, recipe, source } = job;
  const verify = verifier(job.publicKey, job.catalog, { assetBase: "/packages/", lifetime: run.lifetime },
    entry => packageCheck(entry, selection));
  return withCadReservation(envelope.invocationBytes, async () => {
    const approved = await verify(selection, policy, source, run.signal);
    const retainedBytes = envelope.invocationBytes;
    if (approved.status !== "verified") return { value: no(approved.reason), retainedBytes };
    run.verified(approved);
    const before = run.fence();
    if (before) return { value: no(before), retainedBytes };
    const adapter = gatedAdapter(recipe, approved.module, run.fence, run.loaded, run.cancel);
    const client = bindAdapter(adapter, limits, run.signal);
    const value = await rendered(await client.evaluate(json, [run.read()]));
    run.beforeDelivery();
    return { value, retainedBytes };
  });
}

function preflight(job: Trial) {
  if (!same(job.grant, job.selection)) return "permission";
  if (!same(job.qualified, job.selection)) return "unqualified";
  return review(job.recipe, job.selection);
}

function fenceReason(timeout: AbortSignal, cancel: AbortSignal, deadline: number, assets: Verified | undefined, stale: boolean) {
  if (timeout.aborted || performance.now() >= deadline) return "timeout";
  if (cancel.aborted) return "cancelled";
  return assets?.current() ?? (stale ? "stale" : null);
}

export async function sketchCase(job: Trial) {
  const { recipe, mode } = job;
  const start = performance.now();
  const deadline = start + limits.timeoutMs;
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  const cancel = new AbortController();
  const lifetime = new AbortController();
  const signal = AbortSignal.any([timeout, cancel.signal, lifetime.signal]);
  let reads = 0, starts = 0, permits = 0, stale = false;
  const report = (result: Awaited<ReturnType<typeof rendered>>) =>
    ({ result, reads, starts, permits, elapsedMs: performance.now() - start });
  const denied = preflight(job);
  if (denied) return report(no(denied));
  const json = JSON.stringify(recipe);
  if (new TextEncoder().encode(json).length > 65536) return report(no("limit"));

  let assets: Verified | undefined;
  const fence = () => fenceReason(timeout, cancel.signal, deadline, assets, stale);
  async function loaded() {
    starts++;
    if (mode === "cancel") {
      await window.waitForSketchCancel();
      cancel.abort();
    }
    if (mode === "withdraw") {
      if (await refreshCatalog(job.publicKey, job.withdrawal, lifetime.signal)) throw Error("Withdrawal failed");
      lifetime.abort();
    }
    if (mode === "timeout" || fence()) return false;
    permits++;
    return true;
  }

  const booked = await reserveSketch(job, json, {
    signal, lifetime: lifetime.signal, fence, loaded, cancel: () => cancel.abort(),
    verified(value) { assets = value; },
    read() { reads++; return new Blob([job.sketch]); },
    beforeDelivery() { stale = mode === "stale"; },
  });
  const changed = fence();
  return report(changed ? no(changed) : booked.status === "settled" ? booked.value : no(booked.status));
}
