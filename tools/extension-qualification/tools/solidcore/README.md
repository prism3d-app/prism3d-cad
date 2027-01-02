# Signed Solidcore qualification

Run `bun run test:solidcore --signed` from the CAD root on Linux ARM64 with
Docker, cgroup v2 and `zip`. The existing Solidcore CI workflow runs this
on the standard GitHub-hosted runner. It builds the locked native reader
and Wasm once, runs the existing 1 GiB geometry and paired checks, then
passes those exact outputs to a separate, network-disabled **2 GiB
no-swap** test container. No self-managed runner or deployment is involved.

The test pins the packed SDK caller, worker and Solidcore bridge, checks
the import-free bounded ABI, and binds `solid.bracket/1` and `solid.holes/1`
as separate signed profiles. The test package attaches the bridge/build
sources and locked notices and records the full upstream build input
digests. Serve the large package over private loopback within the
network-disabled container. This is ephemeral test material, not a
distribution bundle.

The 2 GiB ledger retains the 1 GiB SDK working requirement and accounts for
192 MiB resident and 384 MiB delivery/verification bytes. A verify-only
cache warmup is charged separately. A terminated worker's charge is never
refunded by assumption: a second full evaluation in its old partition
refuses, and a fresh partition with an explicit grant can verify the same
pin and execute from cache. [The 1 GiB negative preflight](../solid-preflight/README.md)
remains in the other qualification job.

Compare the original and edited bracket and both named stock cuts
byte-for-byte with the native B-rep outputs, preserving the original
stock and the Solidcore representation. Check separate grants,
unsupported enclosure requests, missing and ambiguous references,
cancellation and timeout after load, signed withdrawal, stale delivery, and recovery.
The JSON evidence includes digests, native measurements, latency, and
whole-container peak. It covers only the pinned fixture subset, not an
OpenCascade binding, production grants, or a runtime memory promise.

`bun run test:extensions --solidcore-bundles` checks the bundled host without
compiling the kernel. `bun run test:extensions --solidcore-local /absolute/path/to/build`
uses local Chromium and a matching developer build directory (compiler inputs,
notices and `out/` reference artifacts), without ARM64 or cgroup claims.
