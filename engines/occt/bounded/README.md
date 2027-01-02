# Bounded OpenCascade candidate

Build evidence for [CAD #178](https://github.com/prism3d-app/prism3d-cad/issues/178).
This is a disposable worker candidate, not a signed provider or an app binding.
The existing OpenCascade release and its standalone fixtures stay pinned and
unchanged.

Run `bun run test:occt-bounded` from the root with Docker and cgroup v2 on
Linux x86-64. It links twice in the digest-pinned upstream builder and compares
the Wasm and generated glue byte-for-byte. The build checks the baked OCCT
sources against the locked source archive, verifies the license and exception,
then compiles the pinned facade without network access. The standard hosted
runner uses the builder's x86-64 image; signed ARM64 qualification comes later.

## Boundary

- One private **256 MiB** fixed wasm32 memory, a fixed 16,286-entry function
  table, no start section, and no generated JavaScript evaluation. The build
  targets a worker, not Node or a page. The fixed memory is not an SDK working
  reservation or a promise for arbitrary bodies.
- The generated glue and wrapper are **host assets**, not package JavaScript.
  The host supplies the verified Wasm bytes, constructs the instance with only
  the [listed imports](imports.json), and disables the wrapper's automatic
  loader. Forwarded functions cover Embind, local timing, and process-local
  error handling. Environment queries return an empty environment; the only
  permitted global lookup is the `Uint8Array` constructor used to copy B-reps.
  Filesystem, descriptors, name lookup, and heap growth imports fail closed.
  The worker's CSP also disallows network connections and dynamic JavaScript.
- The candidate worker exposes only `solid.bracket/1`, `solid.extrude/1`,
  `solid.shell/1`, and `solid.holes/1` from the packed CAD SDK. STEP and the
  upstream wrapper's broader capabilities are outside this slice.

The Chromium check uses the existing independent measurements for two
brackets and the edited shell. It also cuts one named stock at both bore
positions, reads the binary B-reps in fresh workers, and rejects a missing
reference without changing the original stock. It verifies the exact output
artifact digests and records the whole 1 GiB no-swap container peak.

`bun run test:occt-bounded --replay /absolute/path/to/build` checks an existing
locked build in the same browser container. `--local` uses installed Chromium
without claiming a cgroup peak. To build a local artifact directory, use
`sh engines/occt/bounded/build.sh /absolute/path/to/build`.

Still open under #178: signed release and cache admission, withdrawal and
recovery, and evidence on the locked ARM64 browser target. No starter data,
provider installation, package publication or production authorization.
