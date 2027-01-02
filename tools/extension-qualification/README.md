# Signed CAD qualification

CAD owns these provider and workflow checks. The suite uses the existing
Extensions verifier and admission ledger from a digest-locked public source
archive. It stages those sources, the public test signer and independent
test dependencies in a throwaway directory; it neither copies runtime code
into the CAD SDK nor requires another checkout. The historical packed CAD
inputs and relative build layout are retained so the reviewed bundle hashes
and prior evidence stay comparable.

From the CAD root, run `bun run test:extensions` with Bun 1.4.4, Node 24.22.1,
Linux ARM64 Docker and cgroup v2. The launcher acquires pinned build inputs;
the trials run in network-disabled Chromium containers under a 1 GiB no-swap
cap. No real signing key, workshop, application checkout, installation, or
production provider is involved.

- [Manifold](tools/manifold/README.md): package inventory, signed mesh
  operations, native agreement, aggregate admission, and refusal/recovery.
- [Clipper2](tools/clipper2/README.md): signed grid-prism operations and shared
  boundary comparison with Manifold.
- [Organizer](tools/organizer/README.md): scalar ABI, signed expansion,
  post-load faults, and replay under an independent geometry grant.
- [Organizer recess](tools/recess94/README.md): calibrated tool fit and
  reproducible cuts before and after regeneration or withdrawal.
- [PlaneGCS](tools/planegcs/README.md): separately run after `test:planegcs`
  to reuse its locked native and Wasm build rather than compile twice.
- [Precision solids](tools/solid-preflight/README.md): a separate negative
  preflight checks the Solidcore reservation and the pinned OpenCascade
  module's import and memory declarations, without running either provider.
- [Solidcore](tools/solidcore/README.md): signed execution with native
  comparison in its own 2 GiB offline container, using the existing Solidcore build.

`bun run test:extensions --bundle-check` checks package construction and
host bundle digests without Docker compilation. The per-suite notes describe
local developer replays. They do not replace isolated target evidence.

These test sources came from
[Extensions `8615cb6`](https://github.com/prism3d-app/prism3d-extensions/tree/8615cb642591adb0713686f48dba6caad9302208/tools)
under Apache-2.0. Provider inputs retain their separate licenses and notices.
Any new runtime authority or distribution requires its own decision.
