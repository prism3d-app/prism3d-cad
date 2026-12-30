import { bindAdapter, brepFormat, solidcoreAdapter } from "./solidcore.js";
import { digest, edited, initial, moved, pocket, precisionCaller } from "./precision.js";

async function input(data, reference = "stock/top") {
  return {
    id: "stock", representation: brepFormat, references: [reference], space: "design", units: "mm",
    bytes: data.size, sha256: await digest(data), data,
  };
}

async function evaluate(call, parameters, stock) {
  const start = performance.now();
  const result = stock ? await call("holes", parameters, [stock]) : await call("bracket", parameters, [], ["bracket"]);
  const elapsedMs = performance.now() - start;
  if (!result.ok) throw new Error(result.reason);
  const [body] = result.outputs;
  if (body.id !== (stock ? "stock" : "bracket") || body.units !== "mm" || body.space !== "design") throw new Error("Lost body");
  return { ...result.provenance, data: body.data, bytes: body.bytes, sha256: body.sha256, elapsedMs };
}

async function recover(call, source) {
  const run = mode => source
    ? call("holes", pocket, [source], ["stock"], mode)
    : call("bracket", initial, [], ["bracket"], mode);
  return { refused: await run("limit"), timedOut: await run("timeout"), stopped: await run("cancel") };
}

export async function exercise(pins) {
  const [engine, file, ambiguous] = document.querySelector("input").files;
  const call = precisionCaller({ bindAdapter, brepFormat, factory: solidcoreAdapter, pins, engine });
  const stock = await input(file);
  const unsupported = await call("enclosure", { lengthMm: 40, widthMm: 24, heightMm: 20, wallMm: 2 });
  const bracketRecovery = await recover(call);
  const first = await evaluate(call, initial);
  const parts = [first, await evaluate(call, { ...initial, depthMm: 2 }),
    await evaluate(call, edited), await evaluate(call, { ...edited, depthMm: 2 })];
  const missing = await call("holes", pocket, [await input(file, "unknown")]);
  const multiple = await call("holes", pocket, [await input(ambiguous)]);
  const invalid = await call("holes", { ...pocket, radiusMm: 12 }, [stock]);
  const holeRecovery = await recover(call, stock);
  const drilled = await evaluate(call, pocket, stock);
  const changed = await evaluate(call, moved, stock);
  const preserved = first.sha256 === await digest(first.data) && stock.sha256 === await digest(file)
    && drilled.sha256 === await digest(drilled.data);
  return { bracketRecovery, holeRecovery, unsupported, parts, missing, multiple, invalid, drilled, changed, preserved };
}
