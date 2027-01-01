# Join a dense sculpt and a curved mount

`joinDense` in `@prism3d/cad/attachments` is the joined counterpart to
[`fitDense`](dense-fit.md). Run it as an offline SDK operation with both
editable sources intact. It is not a general dense Boolean or authority
to adopt the result.

## What the caller supplies

Use the exact original B-rep, its host-selected measured tessellation,
and the full figure already placed in design millimetres. `DenseJoinPlan`
names and binds both sources, the conversion invocation, measured error,
exact recipe/pins, oriented collar, selected union provider and the
single final output ID. The expected volume, volume tolerance and three
stored pose landmarks are independent caller controls, not values to
copy from the returned mesh.

The plan also supplies the centre and positive radius of a witness ball
shared by both parts. The SDK verifies that the ball fits strictly inside
the inner half-spaces of **every** oriented local face of both already
checked shells. The vertex-plane predicates are exact; the check expands
the ball for conversion and union allowances. This is a sufficient
interior witness, not an inference from surface contact or unsigned
clearance. Concave overlap without such a witness is unsupported.
Every mount vertex must also stay strictly below the collar with
allowance. Gap, face-, edge- or point-only contact is refused before the
Boolean goes to the provider.

Supply the authorized evaluator as a callback over the exact
`mesh.union/1` recipe, local operands and abort signal; for example, use
the evaluator from a host per-operation `bindAdapter` binding. The SDK
does not start a provider, choose an engine, infer placement or issue a
grant. The caller owns worker disposal and rechecks current revisions
and authority before adopting a complete output.

## What the result proves

Only the closed foot and the checked converted mount go to the existing
Boolean bridge. Verify the local result's recipe and port, byte count
and digest. Validate the local shell, remove only the temporary cap,
and restore the retained surface at the original directed collar edges
without welding. Check the complete stored shell, landmarks and volume
before returning its single named output. Local invocation evidence does
not attest to the restored mesh on its own. No cutter, cap or partial
result is exposed. Nonempty or unknown protection requirements are
refused; protected topology changes stay unsupported. Callers can opt
into [checked local reuse](dense-reuse.md) for an admitted remote edit.

`denseJoinLimits` retains the 64 KiB per-operand, 256 KiB result and
32 MiB local bridge caps. Full source and rebuilt-shell inspections share
pair budgets. The SDK additionally keeps the mount, capped foot and
returned local shell within its existing 1,024-face bound. A small
operand isn't a bound on the size of the full restored shell or on
browser memory.

## Reproduce

Run [`bun run test:hybrid --join`](../engines/hybrid/README.md) with
the locked hybrid tools. The fixture sinks the straight foot of a dense
figure by 1 mm into a measured filleted mount. An independent reader
checks the expected volume from the source and mount minus the
prismatic overlap, both mount widths, and every retained triangle.
The failure cases include stale sources and local result, insufficient
budget, gap and touch-only contact, a reversed collar, an injected
extra shell, wrong final volume and a terminated in-flight Worker.
A fresh retry and a separate cold browser must return identical part
bytes.
