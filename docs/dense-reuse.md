# Reuse a checked local CAD result

`joinDense` and `fitDense` normally run cold. To retain only the local
result, pass `DenseLocalOptions` as the last argument and set `binding`
to the caller's exact SHA-256 digests for the local builder, the named
selection and the independent protection/gauge record. This is not an
SDK cache or a new source format.

1. Run from both exact sources with `binding` and no `prior`. If the
   **complete** checked result passes, retain `retained.record`
   independently of `retained.outputs`. The outputs are immutable local
   blobs, not the complete restored part or a permission.
2. After an admitted remote edit, pass `prior.from` from the caller's
   current lineage (the former full figure identity), `prior.approved`
   from the retained checked record, and `prior.outputs` from its local
   blobs. The SDK requires a genuinely different revision and digest of
   the same figure. The caller must choose the predecessor; don't derive
   that choice from an untrusted file or cache.
3. Compare the fresh result with the current invocation and plan before
   adoption. A successful hit sets `retained.reusedFrom`; the returned
   record identifies the new full source. On mismatch or failure no
   output or replacement record is returned. Retry cold explicitly if
   the plan and input still warrant it.

The local identity covers the exact packed foot including its temporary
closure, the converted mount, oriented collar, bound conversion receipt
and pins, selection and protection digests, placement, output roles,
dimensions and tolerances. The full figure digest and the independent
full-shell volume/landmarks are not a local key. A remote edit can keep
the same key yet invalidate those final checks. Nonempty or unknown
required protection is still refused.

On a hit, skip the union or round-feature construction, **not** the
checks. Verify the retained sizes and digests by role against the
independently retained record. Remeasure the stored fits, including
walls and intended seat contact, and recheck the complete source and
restored shell, exact collar and any independent joined evidence.
Never return the predecessor's full result or reinterpret its geometry
as belonging to the new revision.

The current call charges actual prior blob bytes to the input budget and
reserves outgoing local blobs in the output budget. The caller owns
retention, expiry and worker disposal. Do not share these outputs
across trust contexts or use them to reauthorize an engine. No app or
GPU is involved.

## Reproduce

With the locked [hybrid test inputs](../engines/hybrid/README.md), run
`bun run test:hybrid --reuse`. The offline consumer raises a real
sculpt tip and compares affected-region and fresh cold outputs for a
joined shell, rotated magnets and rotated pin/socket, including complete
bytes, checked work and retained triangles. It rejects stale local
inputs and a remote edit whose old full-shell landmark no longer
matches, and retries after cancellation.
