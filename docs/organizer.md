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

### Checked measured-tool recess

The [packed Manifold consumer](../engines/manifold/boolean-run.mjs) in
`bun run test:manifold` cuts a recess into `bin` by changing only the
named `columns` parameter from three to two. Both versions keep the same
output ID, 42 mm pitch, 3 mm wall, retaining lip and four blind magnet
sockets. The host checks these dimensions on both input and output meshes.

The [tool fixture](../browser/organizer-recess.ts) keeps two original
eight-sector, three-station [observations](scan.md) with opposed radial
noise. A rotated centimetre view recovers its scale from confirmed
anchors. All 48 samples survive; caps are inferred and missing side
coverage refuses rather than being filled. The test uses a declared
0.03 mm fixture allowance above the largest observed radius, then rounds
the conservative gauge and cutter up to 1/16 mm stations. This yields
a 5.0625 mm gauge radius and a 5.3125 mm cutter radius. The cutter removes
1.5 mm of material from the first cell floor.

Check the closed result, loss of volume against the regular octagon,
and a complete vertical section through the recess that leaves 5.5 mm
of floor at the measured line. The gauge sits 0.25 mm above the recess
floor; its boundary must clear the cut stock by more than 0.2 mm.
The section locates the gauge in the void, since unsigned clearance
alone would not distinguish a mislocated part. Recheck unaffected
horizontal sections and the original stock and cutter bytes. Below the
foot shoulder, compare each protected plane's exact oriented boundary
independent of triangulation. Manifold can retriangulate those unchanged
surfaces, so this is not a claim that all output triangle bytes are
preserved. An unsupported kernel pin returns no candidate, not an
alternative provider.

The JSON record `measured-organizer-recess` identifies both bin variants,
input and output digests, scan evidence, measurements and execution time.
With the packed `target/manifold` browser assets and digest-matching Wasm
already staged, `node engines/manifold/boolean-run.mjs --recess-only` runs
this control locally without a native comparison or cgroup claim.
This only verifies the modeled phantom and its conservative gauge, not
an unknown real tool or unmeasured scan surfaces. It still uses the CAD
fixture host. The separate signed generator/provider composition and
withdrawal/replay workflow run in the [signed CAD qualification suite](../tools/extension-qualification/tools/recess94/README.md).
No live scanner, printer, account, application checkout or provider
enablement is needed.
