# Prism CAD

Copyright 2026 Prism3D contributors. Licensed under [Apache-2.0](LICENSE).

The Cloud Runner setup and CI configuration are adapted from
[Prism3D Architecture](https://github.com/prism3d-app/prism3d-architecture/tree/8d1a15f3ec0b12dea38d5ef38e73204bf4eba7e7)
for this repository and its Chromium checks. The attribution check and test
in `tools/` originate in [Prism3D Extensions](https://github.com/prism3d-app/prism3d-extensions/tree/cae32d270fa240511b1805ef3fd6d272bd0d22ed/tools),
copyright 2026 coffeehorn, Apache-2.0.

The [Cloud Runner notes](.agents/README.md) adapt [Prism3D contributors'
setup guide](https://github.com/prism3d-app/prism3d-architecture/blob/8d1a15f3ec0b12dea38d5ef38e73204bf4eba7e7/.agents/README.md)
to include Chromium installation and retain [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The SDK license does not relicense Prism3D, third-party adapters or geometry
engines. Review each build's license, notices and source obligations separately.

The [Manifold build probe](engines/manifold/README.md) downloads upstream
source solely for a local comparison. Neither that source nor its build
artifacts are included in the package. See the linked upstream notices there.

The [prismatic mesh check](engines/clipper2/README.md#selection-and-notices)
builds Clipper2 (copyright Angus Johnson, Boost Software License 1.0)
from a verified archive. Neither its source nor its native or WASM
binaries are included in this package.

The [PlaneGCS build probe](engines/planegcs/README.md#source-and-license-review)
uses a separate local build of PlaneGCS (FreeCAD contributors, GNU Library
GPL v2 or later), Eigen and Boost. The SDK does not include those sources,
headers or compiled artifacts. The linked review identifies the changes to
the solver and the terms to check before any distribution.

The [precision solid tests](engines/occt/README.md#inputs-and-notices) use
facilities of the Open CASCADE Technology software (LGPL-2.1-only with
OCCT exception 1.0), the `occt-wasm` wrapper (MIT or Apache-2.0) and
RapidJSON (see upstream notices). No third-party source, engine binary
or generated loader from those tests is included in the SDK.

The independent [Solidcore reference](engines/solidcore/README.md#source-and-notices)
builds Solidcore (Copyright 2026 The solidcore contributors), a Rust port
of SMLib and SM_API from USD BRep (Copyright 2020–2026 NVIDIA CORPORATION
& AFFILIATES), under Apache-2.0. Neither kernel nor dependencies are
included in this package. Preserve the upstream NOTICE with any copy.
