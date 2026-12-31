# Repeat, reflect, join and split placed bodies

These opt-in `@prism3d/cad/occt` operations implement the bounded
occurrence row of [#110](https://github.com/prism3d-app/prism3d-cad/issues/110).
Existing `solid.pattern`, `solid.pair` and `solid.difference` are unchanged.
No assembly, body history, default provider or saved format change.

Use [protocol 1](../../docs/evaluation.md), version 1 and
`solid.occt.binary.v4` on every port. Use already placed design mm with
no references or additional transforms. Keep the exact recipe bytes,
ordered source digests, complete build pins, invocation and current
revision through adoption. The host, not the evaluator, checks the
grant, feature namespace and collisions across the entire design.

## Naming and placement

The caller supplies an independent, single-component feature name
through the requested output IDs. It must differ from the seed's first
component. Every full ID must fit the protocol's 128-character limit.
Require exactly the specified set of outputs, in any order. Names below
are **wire keys**, not a new syntax for stored body IDs. The host can
map slots and sides to numeric children of its producing step. It must
reserve omitted keys and keep other bodies separately, without
reserializing them or automatically switching a downstream reference.

- `solid.linear-members`: `{count, pitchMm, omitMask}`. Count includes
  the original slot 0 and ranges from 2 to 8. Translate each copy once
  along design +X by `slot × pitchMm` (pitch 0.01–1,000 mm). Bit `i` in
  the nonnegative integer mask omits slot `i`. Reject bit 0, bits at or
  above count, and omission of every copy. Keep the original seed ID and
  `<feature>/copy/<i>` for each surviving slot. For example, seed `pad/1`,
  count 4 and mask 4 give `pad/1`, `row/copy/1`, `row/copy/3`. Restoring
  slot 2 does not move 3 into another slot. No grid, circle or repeated
  feature cuts.
- `solid.mirror-body`: `{planeXMm}` in [−1,000, 1,000]. Reflect the
  placed seed through the plane X = `planeXMm` and return the original
  ID plus `<feature>/mirror`. This reverses geometric parity; it does
  not admit a left-handed placement transform.

Both validate the seed as a solid and return its **original verified
Blob**. Round-tripping a B-rep through the kernel can change the bytes.
Copies need not be disjoint. No implicit Boolean is performed.

## Material operations

- `solid.join-overlap`: `{}` and two ordered solids, target then tool.
  Require a single positive-volume intersection. Reject a separated
  pair (`disjoint` for a measured gap ≥0.001 mm), `contact-only`, or
  ambiguous proximity. Reject containment, coincidence or slivers when
  the intersection or either unique volume is ≤0.001 mm³, or any
  intersection box span is below 0.001 mm. Require one valid solid and
  check volume balance to 0.000001 mm³. This is not a general proof of
  minimum join thickness. Return **only** a new solid with the target
  ID. As for `solid.difference`, the original tool remains with the
  caller. The operation neither deletes it nor adds it to printable
  outputs.
- `solid.split-x`: one axis-aligned rectangular blank, including
  translated stock, and `{planeXMm}` with the same signed range as
  mirror. Require at least 0.001 mm on either side. Resolve one solid
  per signed half by all six plane extents and analytic volume, not
  centroid or piece order. The outputs `<feature>/negative` and
  `<feature>/positive` are in assembled coordinates. Require atomic
  adoption of both. Unsupported shapes and ambiguous results refuse;
  do not pick the largest fragment.

## Verification

`bun run test:occt` runs the [offline occurrence batch](occurrence-run.mjs)
separately from the profile examples, then includes its ten B-reps in
the same independently compiled [native readback](readback.cpp).
Use the existing 1 GiB working reservation, 256 KiB per input and per
output, 15 s operation deadline and 60 s per browser batch. The packed
caller reserves three output bodies and refuses an eight-output request
before opening a worker. A caller needs a separate budget for more.

Two producers repeat the same seed with reversed order and omitted slots.
Change count, pitch and length, then cancel and retry a cold invocation.
Reflect a 270° sleeve and check the missing quadrant at two signed points.
Two 10 × 8 × 6 mm boxes with 8 mm displacement overlap by 96 mm³ and
join to 864 mm³. The same boxes at 10 and 11 mm must refuse. Reversing
the subtraction keeps volume but changes side. Splitting the translated
box at X=11 yields 144 and 336 mm³. The [controls](feature-checks.mjs)
measure matching extents and volumes independently of output ID order.
