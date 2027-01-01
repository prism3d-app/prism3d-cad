# Fit a detailed sculpt to a dimensioned mount

`fitDense` in `@prism3d/cad/attachments` is the detachable slice of
[#91](https://github.com/prism3d-app/prism3d-cad/issues/91). Cut opposed
magnet recesses or an integral pin and socket without simplifying the
figure or replacing the original B-rep. It is a bounded, offline SDK
operation, not an editor or a manufacturing receipt.

## Inputs and outputs

Run once in a host-owned disposable worker. Use the exact original mount
B-rep, its completed [measured conversion](tessellation.md), and the full
packed figure in a common **design-millimetre** frame. `DenseFitPlan` names
the mount and figure and binds their revisions, figure digest, conversion
invocation, exact conversion recipe/build pins, measured error, and
independently selected output identity, mesh digest and pose landmarks.
The original mount bytes must still match the conversion recipe.

By default the common frame is already assembled. To rotate it, set
`assemblyAxes` to a right-handed signed permutation: `[3, 2, -1]` maps
`(x, y, z)` to `(z, y, -x)`, a +90° turn about Y. Convert first in a frame
supported by #90 (design mm or translation-only local mm). Keep the
conversion receipt and its landmarks in that frame. `fitDense` checks the
sources and receipt there, then rotates only the private packed snapshots,
once. This permutation adds no float32 rounding. No arbitrary angles,
reflections, extra translation, or inferred alignment are accepted.
Declare the seat and collar in **assembled design millimetres**, even
when the input geometry is not yet in that frame.

Supply the oriented seat through the attachment plan and the authored
ordered collar as `seam`. The collar is above the attachment, in the
same axis direction, and its order is outward for the temporary foot
closure. Every source vertex on that plane must be on the named ring.
It must be a single exact loop; moved or subdivided rings, extra contact
on the seat, insufficient fit and crossed seams are refused. The mount
must admit the existing convex-seat construction. The fit reserves room
for float32 rounding and subtracts measured conversion error from the
retained mount wall. The highest retained part of the socket sits below
the collar, which bounds its distance to the untouched detail.

The operation removes the temporary closure, restores the original
triangles above the collar, and inspects the complete stored shell.
Success returns exactly two parts, identified by the plan's mount and
figure IDs, with stored mesh bytes/digests and measured fit. For a pin,
the mount owns the integral projection and the figure owns the socket.
Resolve both IDs against the retained plan, not by enumeration order.
The result echoes the snapshotted plan. No cutter, cap or partial result is returned.
The host must recheck the current sources, authority and plan before
adopting both parts together. The worker cannot make that decision.

## Limits and refusal

`denseFitLimits` bounds combined input byte length, worst-case output
storage and source plus rebuild face counts. Full source and restored
shell inspections share the projected and candidate pair limits. The
converted mount, closed local foot and local fit still use the existing
1,024-face ceiling; no larger Boolean operand or attachment engine is
enabled. The local stock must be within ±1,024 mm for the storage reserve.
These counters bound work and payloads, not full process memory.

A nonempty or unknown protection set cannot use this path. No body
acquires authority from the existence of a fit result. Joined dense
composition, reusable local results, general alignments, protected
topology changes and the trusted native manufacturing handoff remain
separate work. The low-face manufacturing validator checks the converted
mount only; it does not validate the pin/socket assembly or certify the
dense restored mesh for Slicer.

To produce one connected part instead of a detachable pair, see
[joining a dense sculpt](dense-join.md).

## Reproduce

The [packed hybrid check](../engines/hybrid/README.md) uses a 16-sided,
150-band figure on an OCCT filleted mount. It checks the opposed floors
and minimum inscribed openings from stored triangles, compares every
remote triangle to the input, and reproduces all output bytes in a fresh
browser. Raising one tip with a checked sculpt command leaves the mount
output byte-identical. Widening the B-rep mount from 20 to 22 mm leaves the
figure output byte-identical. Changing the fit allowance updates both
parts. Stale input, a reversed collar, protection, one-byte-over budget
and cancellation are checked before a fresh retry.

The same unmodified sources also exercise a quarter-turn with opposed
magnet pockets and with an integral mount pin. The independent reader
checks stored landmarks and every retained triangle, each opening along its
whole profile, blind depth, remaining wall, and radial and pin-end
clearance. The wall bound includes measured mount conversion error; the
stored geometry bounds include float32 allowance. Insert diameter and
radial allowance change independently. An off-seat tangent and an
obstruction are refused, as are insufficient wall and an aggregate
inspection budget one pair short. After cancellation, fresh results match
all bytes and measurements by role, including when both declarations and
result enumeration are reordered. The packed caller rejects missing,
duplicate, swapped and stale role bindings without adopting a partial pair.
