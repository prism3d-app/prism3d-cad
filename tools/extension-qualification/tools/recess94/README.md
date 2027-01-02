# Offline organizer recess (CAD #94)

`bun run test:extensions` includes this ephemeral integration test in the same
offline Chromium runner as the signed Manifold trial. It needs no app checkout,
live scanner, account, release, or production grants.

The caller is built against the packed CAD SDK at `6659164` and reuses that
commit's two-view tool fixture, measurement code, and protected-foot comparator.
A local signed catalog binds a test-only organizer package to this exact caller,
the existing declaration and worker, and the browser target. The existing
Manifold difference package, caller and worker stay pinned independently. The
stock builder is a separately authorized SDK callable, not code delivered in
either package.

- Discover the command from the declaration and signed metadata without
  fetching the package or starting a worker. Reject the one-column divider
  combination, then recover with a 3 × 2 bin. Change only the named `columns`
  control to 2 and regenerate the `bin` output in a fresh context. Chromium
  contexts share one admission ledger across the two pages within each case,
  but are disposed between cases rather than refunding retired worker charges.
- Cut with the admitted `mesh.difference` provider. An unsupported build must
  stop before reading operands. Check the 42 mm pitch, 29 mm height, lips,
  wall and magnets, plus at least 0.2 mm gauge clearance and 5.5 mm remaining
  floor. Both results must match the locked #167 geometry bytes. The cut can
  retriangulate the feet, but their exact oriented surface boundaries and
  the source operand bytes must stay unchanged.
- Carry only the ordinary stock and cut recipes into replay. With an empty
  organizer cache, regeneration refuses without fetching; an explicit request
  for the same signed build recovers it. After withdrawal, a previously cached
  organizer cannot regenerate. In both cases the saved recipes rebuild and cut
  byte-for-byte under their independent geometry grants without running the
  organizer.

`bun run test:extensions --bundle-check` checks the caller digest from a clean SDK
pack without native compilation. On a host with the matching Chromium revision,
`bun run test:extensions --recess-local /absolute/path/to/boolean.wasm` runs only
this scenario with the locked Wasm bytes. That developer replay does not measure
the cgroup peak; hosted ARM64 CI runs offline under the 1 GiB no-swap limit.
