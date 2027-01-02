# Precision-solid admission preflight

Run `bun run test:extensions --solid-preflight` on Linux ARM64 with Docker,
or `bun run test:extensions --solid-preflight-local` with installed Chromium.
This is negative evidence for [Extensions #20](https://github.com/prism3d-app/prism3d-extensions/issues/20),
not a production grant or a replacement for the
[native solid controls](../../../../engines/solidcore/README.md).

| Candidate | Refusal at the current signed CAD limits |
| --- | --- |
| Solidcore `solid.bracket/1` and `solid.holes/1` | Both valid metadata fixtures request **1 GiB** from the packed SDK. The real CAD ledger has **832 MiB** free after the resident charge, even before artifact copies or retained work. Both reserve attempts return `limit` before a package fetch, source read, or worker startup. An empty mesh-sized control reservation succeeds first, so the refusal isn't a missing ledger. |
| OpenCascade `occt-wasm` 5.29.0 | On the exact locked browser artifact, static inspection verifies **53 function imports** and a **4 GiB** declared WASM maximum, above the SDK's **1 GiB** working reservation. No package glue is loaded and the module is never instantiated. A small peak from a standalone run does not make these declarations bounded for this host. |

The preflight changes neither adapter's resource declaration, neither
engine's lock, nor the existing CAD envelope. It stages no Solidcore body or
module and cannot produce geometry. The standalone CAD fixtures still own
geometry measurement and kernel behavior.

For a positive Solidcore trial, prefer a **separately budgeted disposable
host** that can cover the unchanged SDK reservation, browser and package
costs, and retirement. If a hard 1 GiB deployment cap is required instead,
qualify a smaller operation-specific reservation first; do not substitute
the 64 MiB Wasm ceiling for the SDK working bound. For OpenCascade,
qualify a bounded build and audit its host-only glue and import surface
before attempting signed execution. Neither candidate is enabled by this check.
