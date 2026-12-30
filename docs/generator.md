# Configure a model (generator protocol 1)

A command describes controls and the operations it needs. A preview produces
ordinary [evaluation recipes](evaluation.md), not geometry or a document.
The host can inspect, edit, evaluate and save those recipes without rerunning
the generator. Preserve the declaration, values, named relationships and pin
for future regeneration. Expansion alone says nothing about geometric validity.

## Declare a command

```ts
import { discover, Generator, type Declaration } from "@prism3d/cad/generator";

const json = JSON.stringify({
  protocol: 1, command: "fixture.panel", version: 2,
  parameters: [
    { id: "width", kind: "length", min: 5, max: 100, default: 40 },
    { id: "lip", kind: "toggle", default: false },
  ],
  dependencies: [{
    operation: "fixture.board", version: 1, toleranceMm: 0.01,
    inputs: [], output: { id: "base", representation: "board" },
  }],
  expansion: [{
    outputId: "base",
    parameters: { widthMm: { parameter: "width" }, lip: { parameter: "lip" }, thicknessMm: 2 },
  }],
} satisfies Declaration);

const info = await discover(json);
if (!info.ok) throw Error(info.reason);
const values = Object.fromEntries(info.declaration.parameters.map(p => [p.id, p.default]));
```

Call `discover` once per command. It parses data without running a generator
or checking availability. Use exactly these fields, unique JSON keys and
[protocol-1 identifiers and numbers](evaluation.md#recipe). Command version
and operation versions are independent positive safe integers. No script,
markup, URL, expression language, callback or custom control is part of the
declaration. Treat IDs as data, never executable content.

- `length` uses mm, `angle` degrees, `real` is dimensionless and `count`
  uses nonnegative safe integers. Numeric ranges include both ends. `toggle`
  has only a boolean default. Pass every evaluated value by ID on each edit;
  the host owns display units, formula text and evaluation. No coercion or
  implicit defaults on reopen.
- V1 describes independent operations on one selected provider, **one named
  output per recipe**. `inputs` lists ordered `{id, representation}` ports.
  If present, supply their exact external `Source` descriptors as a JSON
  array in the third argument to `preview`. The SDK binds by occurrence ID.
  Supply the matching blobs separately to the evaluator in recipe order.
  The host resolves intermediate geometry and downstream references; no graph
  walker or hidden cutter is included.
- The data-only expansion maps each output ID to numeric constants or direct
  parameter bindings (`false` → 0, `true` → 1). There is no executor call.
  Alternatively set `expansion: "executor"` for bounded computation.
  Both paths use only declared operations, versions, tolerances and ports.
  Operation-specific parameter semantics remain the adapter's responsibility.

## Select and preview

```ts
// The host supplies a currently usable selection or undefined.
const client = new Generator(current, {
  maxSteps: 4, maxOutputBytes: 8192, timeoutMs: 1000,
}, execute); // omit execute for a data-only command
const result = await client.preview(json, { ...values, width: 52 });
if (result.ok) {
  const base = result.recipes.find(r => r.outputs[0]!.id === "base");
  // Recheck the current design, selection, access and purpose before adoption.
  console.log(base, result.provenance);
}
```

`current()` is a synchronous host callback returning `{pin, provider}` or
`undefined`. `pin` includes `command`, `version`, `declarationSha256` (the
original UTF-8 bytes, including whitespace), `packageSha256` and `buildSha256`
for the selected generator. These are lowercase SHA-256 digests, not labels.
`provider` is the evaluator's `Description`, including separate geometry
build pins and exact ordered signatures. Match discovery against an
independently selected pin; hashing bytes does not approve a package.

`execute(job)` is an optional trusted host function returning a promise of
`{id, requestSha256, json}`. The job contains those two invocation fields,
`pin`, geometry `pins`, `values` and an `AbortSignal` (`signal`), not the
source descriptors or model. Echo the fresh ID and digest for **this**
invocation. The digest binds the exact declaration via its pin, selected
builds, evaluated values and source JSON. Success provenance is the job
without its signal. The SDK checks the current selection and capabilities
before dispatch and again before returning recipes. The host must still
check freshness at commit; it owns design generation, access and history.

Reply `json` is either an array of numeric steps or a field diagnosis:

```json
[{"outputId":"base","parameters":{"widthMm":52,"lip":0,"thicknessMm":2}}]
```

```json
{"invalidCombination":["width","lip"]}
```

Every declared output must appear exactly once. Reordering is harmless;
renamed, duplicate, missing or extra outputs are invalid. Match by ID, not
index. A changed declaration needs a new exact pin. If a new revision loses
a referenced ID, require explicit repair, never positional rebinding.

`invalid-parameter` and `invalid-combination` carry `fields` (distinct
declared IDs). Other refusals: `invalid-declaration`, `invalid-input`,
`unsupported` (revision or signature), `unavailable` (pin, selection or
executor), `invalid-result`, `limit`, `failed`, `stale`, `timeout` or
`cancelled`. No failure returns partial recipes or changes an adopted result.
Retry explicitly; never select a replacement automatically.

## Limits and evidence

- 65,536 UTF-8 bytes each for declaration, source array and individual recipe.
  At most 64 controls, 64 distinct source occurrences, 64 dependencies.
  `maxSteps` is 1–64; `maxOutputBytes` is 1–4,194,304, applied separately
  to reply JSON and the sum of compact serialized recipes. All limits are
  positive safe integers; `timeoutMs` ≤ 2,147,483,647.
- One pending preview per instance. Another call (even invalid), `cancel()`
  or timeout aborts and stops waiting. On withdrawal the host must invalidate
  the selection, cancel immediately and terminate isolated work. Enforce
  limits during production too. A timer cannot interrupt synchronous code.
  The SDK is not a sandbox, loader, verifier, permission system or store.
  See [ARCH-0003](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/adr/0003-hybrid-cad.md).
- Follow [Build and test](../README.md#build-and-test). `bun test packages/generator`
  runs the [public tests](../packages/generator/__tests__/generator.test.ts);
  `bun run test:browser` packs the SDK and runs the [offline shelf fixture](../browser/consumer.ts).
  Two 2 mm walls leave no span in 4 mm and 48 mm in 52 mm. These synthetic
  operations are neither a qualified provider nor authorization to distribute
  or enable packages.
