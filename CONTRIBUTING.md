# Contributing to Prism CAD

Start from `origin/main` and open a PR against `main`. Use an issue on the
[Prism3D Project](https://github.com/orgs/prism3d-app/projects/1). Check its
**Blocked by** links, including other repositories, before implementation.
Follow [ecosystem review](https://github.com/prism3d-app/prism3d-architecture/blob/main/CONTRIBUTING.md#architecture-review)
before changing public operations, ownership, permissions or execution.

Run the [checks](README.md#build-and-test) with a frozen lockfile. Commit
`bun.lock` with dependency changes. Pin CI actions and build inputs by
immutable identity. Omit agent signatures from commits and PR descriptions.

Headless CAD, packed mesh inspection, and the Solidcore reference run on
pull requests, not after merge. They do not share engine build outputs
across runs. The Semgrep GitHub App provides the separate required
`semgrep-cloud-platform/scan` check without running an Actions job.

Test the package through its exported entry points. Use original or
redistributable fixtures with expected dimensions computed independently
of the implementation under test. Include refusal and recovery. For an
adapter, report exact build, required capabilities, browser, resource use
and tolerances. A successful build, signed package or test fixture is not
production qualification.

Keep editor history, credentials, executable package loading and printer
access outside the SDK. Do not copy application code under different
license terms. Contributions to this project are under [Apache-2.0](LICENSE).
