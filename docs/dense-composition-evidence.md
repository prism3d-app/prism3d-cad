# Dense composition qualification

This is the offline SDK evidence for
[#91](https://github.com/prism3d-app/prism3d-cad/issues/91) and
[#161](https://github.com/prism3d-app/prism3d-cad/issues/161). It covers
one authored figure and measured filleted mount with the locked
OpenCascade conversion and Manifold bridge. It does not qualify arbitrary
mesh joins, rotated B-rep conversion, protected topology changes or a
new engine. The original solid and figure remain independent sources.

## Reproduce the matrix

Follow the [hybrid build prerequisites](../engines/hybrid/README.md)
from repository root on Linux ARM64:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:manifold
bun run test:hybrid
bun run test:hybrid --join
bun run test:hybrid --rotated
bun run test:hybrid --reuse
```

Each arm of the matrix runs against the installed SDK tarball, in its
own 1 GiB no-swap container and two fresh offline Chromium contexts.
Pin digests, browser version, source/output identities, work and
observed memory are in the JSON reports. A standalone `node` runner
without `--isolated` is a development check, not isolated peak-memory
evidence. The workflow asserts the cap and absence of OOM events.

| Question | Control and acceptance |
| --- | --- |
| Can a dense figure join a curved mount? | [`--join`](dense-join.md) certifies overlap before the union, restores the exact collar and checks one outward shell, landmarks and an independent volume. It rejects gaps, all three touch-only cases, an extra shell, stale data and a wrong final volume. A one-byte-short operand admission refuses before dispatch; cancellation and a fresh retry reproduce the output. |
| Can the pieces remain separate? | `test:hybrid` preserves the [#157](https://github.com/prism3d-app/prism3d-cad/pull/157) baseline. `--rotated` checks opposed magnet openings and the pin and socket after an exact quarter-turn. It measures floor depth, minimum opening, radial and end clearance, remaining wall and assembled landmarks; checks all retained triangles; and rejects off-seat contact, obstruction, invalid fit and reordered stale or incomplete roles. |
| Can inputs change independently? | Widening the mount from 20 to 22 mm changes only its detachable output. A checked tip edit changes only the figure output. Changing insert size or clearance independently changes both local features; neither edit replaces the retained sources. |
| Is local rebuild reuse exact? | [`--reuse`](dense-reuse.md) compares complete joined, magnet and pin outputs and full validation work by role against independent cold conversions/rebuilds. Replay matches bytes, not just summaries. The joined hit makes zero Boolean calls and still rejects a stale landmark on the edited remote detail. |

The fixture deliberately rejects nonempty or unknown protection
requirements instead of treating a topology-changing operation as a
protected edit. The caller owns result currency and authority; the
result does not grant manufacturing, runtime or release approval.

## Timing and accounting

Use the `dense-reuse` report from `--reuse`. It includes **both** browser
contexts rather than selecting the faster one. Each sample times the same
edited figure and mount twice: cold local union and a hit using the
already checked conversion and local result. Both paths check the full
source and restored shell before returning. A separately converted,
identical mount is used for the cold control; previous retention and
conversion costs are not charged to the affected edit.

- `engineMs` is the actual synchronous Wasm `combine` call, including the
  bridge's internal overlap and union. `inputMs`, `setupMs` and `copyMs`
  observe operand reads, engine/module preparation and the linear-memory
  transfers plus result Blob creation. These are subsets of the local
  evaluation, not extra intervals to add to it.
- `throughBooleanMs` is the **2 s hypothesis comparison**: fresh measured
  mount conversion (worker launch, conversion, result transfer and
  binding), locked Manifold asset fetch, browser join worker overhead
  and join-worker time through Boolean completion. Join-worker time up
  to that point includes operand preparation and source inspection.
  Worker overhead includes startup and messaging in both directions; it
  is not a pure copy timer.
- `fullCheckedMs` replaces the through-Boolean worker interval with the
  full worker round trip, including stitching, complete stored-shell
  inspection, digest/evidence and return. No time spent generating the
  fixture B-rep, editing the tip or cold browser launch is ascribed to a
  join. The affected edit has no new conversion or Boolean duration;
  report the prior conversion separately, not as a zero-cost conversion.

The payload report has the exact B-rep, converted mount and figure byte
sizes, both local operand sizes, authored collar and temporary cap, the
local result and full output, and the prior and replacement retained
blob sizes. Admission covers actual input lengths and worst-case output
storage, and the combined full-source/restored inspection counts both
projected and candidate pairs. The local ABI remains 64 KiB **per
operand**, 256 KiB result and 32 MiB working memory; payload counts do
not stand in for the measured process peak. All per-stage checks enforce
ordering and consistent accounting. **Missing 2 s is reported, not a
qualification failure.**

See the [#161 evidence](https://github.com/prism3d-app/prism3d-cad/issues/161)
for the pinned runs and sample values.
