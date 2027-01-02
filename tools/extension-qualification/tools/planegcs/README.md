# Signed PlaneGCS qualification

This is an ephemeral CAD host binding for `sketch.solve/1`, not an installed
provider. From the CAD root on Linux ARM64 with Docker, cgroup v2 and `zip`:

```sh
bun run test:planegcs
bun run test:extensions --planegcs
```

The first command builds the locked native stream and solver Wasm and runs
CAD's existing geometry conformance. The second packs the CAD SDK, pins its
browser caller and worker, and stages the same locked solver and reference.
It assembles a test package from the verified compiler inputs and license
texts, not from a released engine bundle. The manifest and compatibility
metadata bind the exact build, ABI, target, and separately checked grant and
qualification. The host attests no imports or start, fixed private 32 MiB
memory, the fixed 408-entry function table, and the full export signatures.

The signed slice reuses independent native rectangle fixtures for a named
dimension edit, a projected drag, anchored and underconstrained results,
redundant constraints, and a conflict whose response contains IDs but no
geometry. The rest of the sketch matrix stays in the standalone SDK suite.
Bad capabilities, bounds, compatibility, expiry, and corrupt delivery are
refused before geometry reads or worker creation. The worker pauses with
the exact solver bytes loaded but not instantiated. The host refuses a
competing tab, cancels or withdraws without sending a permit, and suppresses
late results. An explicit, freshly admitted cache retry under a valid grant
reproduces the result. Retired work stays charged within each partition.

The `signed-planegcs-trial` record includes native and engine digests,
package inventory, latency, the 32 KiB input and 8 KiB output bounds,
and the whole-container peak under the same offline 1 GiB no-swap limit
as the other signed CAD checks. The 10 s deadline is not an interactive
latency claim. The package's inputs and notices do not grant distribution
rights or app integration.

`bun run test:extensions --planegcs-bundles` checks the host digests
without Wasm or native compilation. `bun run test:extensions --planegcs-local
/absolute/path/to/artifacts` uses installed Chromium and the given build's
locked solver, native reference and `material/` directory. A local run
records the reference digest but does not claim ARM64 parity or cgroup
measurements.
