# Reference organizer

`@prism3d/cad/organizer` is a small generator authoring example for the
[public command contract](generator.md), not an editor tool. It generates
one open-top bin with individual feet, not a flattened import. The example
uses a Gridfinity-compatible **grid and base footprint subset**; it does
not claim stackability or physical qualification.

```ts
import { Evaluator } from "@prism3d/cad";
import { discover, Generator } from "@prism3d/cad/generator";
import {
  evaluateOrganizer, expandOrganizer, organizerDescription, organizerJson,
} from "@prism3d/cad/organizer";

const info = await discover(organizerJson);
if (!info.ok) throw Error(info.reason);
const defaults = Object.fromEntries(info.declaration.parameters.map(p => [p.id, p.default]));
// Supply the exact generator pin and evaluator pins from the host.
const provider = organizerDescription(pins);
const client = new Generator(() => ({ pin, provider }), {
  maxSteps: 1, maxOutputBytes: 2048, timeoutMs: 1000,
}, expandOrganizer);
const candidate = await client.preview(organizerJson, { ...defaults, magnets: true });
if (!candidate.ok) throw Error(candidate.reason);
const recipe = candidate.recipes.find(r => r.outputs.some(p => p.id === "bin"));
if (!recipe) throw Error("Missing bin");
const evaluator = new Evaluator(provider, {
  maxInputBytes: 1, maxOutputBytes: 20000, timeoutMs: 1000,
}, evaluateOrganizer);
const built = await evaluator.rebuild("bin", JSON.stringify(recipe), []);
```

See the [complete offline consumer](../browser/organizer.ts) for synthetic
pins, refusal and retry. Do not treat its placeholder digests as approvals.
The application owns adoption, source retention, formulas and undo. The
fixture does not load or authorize any package.

## Dimensions and limits

Command `organizer` v1 emits `fixture.organizer` v1. Its seven numeric
recipe keys retain the control IDs; toggles become 0/1. No external input
is required. Reopening a saved recipe still requires the selected operation
to evaluate it, but not the expansion callback.

| Control | Default | Range and meaning |
| --- | --- | --- |
| `columns`, `rows` | 3, 2 | Integer counts 1–3 in X, 1–2 in Y; first cell centred at (0, 0) mm |
| `heightUnits` | 4 | 2–8 whole 7 mm units above Z = 0, before optional lip |
| `wallMm` | 3 | 2.5–5 mm straight wall and divider thickness; corners are chamfered |
| `dividers` | false | One compartment per column. Requires at least two columns. |
| `lip` | false | 1 mm raised retaining bevel, projects 1 mm inward per edge. Not a stacking lip. |
| `magnets` | false | Four blind underside pockets, at the outermost corners only |

The fixture reserves at least 32 mm clear opening in each direction.
E.g. a single row, 4 mm walls and a lip would leave only 31.5 mm.
Correct the named fields before retrying. Divider thickness is shared
across each column boundary. The floor is at Z = 7 mm. Grid, lip and
divider limits keep even the largest case within the [analysis](analysis.md)
budget of 1,024 triangles. The surface is emitted as little-endian
`mesh.xyz32.tri32.v1` in design mm. The 0.001 mm recipe tolerance covers
float32 rounding of this faceted design, **not** deviation from a round
profile, physical shrinkage or scan error.

## References and departures

- [Unofficial Gridfinity specification, block and baseplate](https://github.com/gridfinity-unofficial/specification/tree/ea7b4f8db05c5060e0cfe683c1e11fe4b3af395d):
  42 mm pitch, 7 mm height unit, 41.5 mm single-cell body and 6 × 2 mm
  magnets. Body spans are multiples of 42 minus 0.5 mm **overall**, leaving
  0.25 mm per edge or 0.5 mm between adjacent centred bins.
- [Gridfinity Rebuilt dimensional reference](https://github.com/kennetek/gridfinity-rebuilt-openscad/blob/910e22d8607fd7f5f51ad5e5cbc5287a76810bfd/src/core/standard.scad):
  4.75 mm foot (0.8 mm ramp, 1.8 mm straight, 2.15 mm ramp), nominal
  top corner radius 3.75 mm, 8 mm magnet offset from a grid edge.
  Here the foot is inset a further 0.25 mm per side and all corners use
  straight chords. At heights 0, 0.8, 2.6 and 4.75 mm the foot widths
  are 35.1, 36.7, 36.7 and 41 mm. No screw holes or threaded hardware.
  Pocket centres are 13 mm from both cell axes, depth 2.3 mm. A regular
  12-gon of diameter 6.5 mm across vertices admits a centred round insert
  up to about 6.2785 mm across flats. No retention or adhesive claim.
- All source, geometry, synthetic observations and test assets here are
  original contributions under [Apache-2.0](../LICENSE). Only dimensional
  facts were consulted. No external code, drawings, models, logos or scans
  are bundled. Gridfinity is used descriptively; no affiliation or endorsement.

## Reproduce

Follow [Build and test](../README.md#build-and-test). `bun test packages/organizer`
checks independently specified cross sections through the six feet, wall
and lip positions, floor and magnet clearances, and closed-shell topology.
`bun run test:browser` packs the public SDK, measures a 125.5 × 83.5 × 28 mm
bin, changes it to 83.5 × 83.5 × 35 mm, rejects a missing operation version
and zero wall, and reuses the last successful rebuild without changing IDs.

The additional [Manifold consumer](../engines/manifold/boolean-run.mjs)
in `bun run test:manifold` uses `bin` from **both** sizes as the first
operand of `mesh.difference`. Its separate cutter comes from a synthetic
[handle observation](scan.md) with eight sectors, three stations and
inferred end caps. The 5 mm radius octagonal tool cuts 1.5 mm into the
first cell floor. Require a connected, closed result and removal of
$75\sqrt{2}$ mm³ within 0.001 mm³. No live scanner, printer, account or
application checkout is required. This downstream check does not establish
fit on real tools, qualify a provider or authorize enabling or distributing
packages.
