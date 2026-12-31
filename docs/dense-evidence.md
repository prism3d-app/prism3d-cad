# Dense editing: offline rehearsal

**Neither interactive hypothesis held.** On the measured Apple M5 Pro,
a single draw preview took 6,421.8 ms at p95 against the proposed 33 ms.
Simplifying 100 local fans took 6,310.3 ms at p95 against 100 ms. Those
are preview times, before an independent cold rebuild. The in-job edits
alone took 5.3 ms and 24.3 ms at p95 respectively, but each invocation
first validates the full source and builds a fresh index.

Treat these as cancellable, seconds-scale geometry jobs, not a live
gesture loop. Investigate full validation and index construction before
optimizing copies. Reusing state across invocations would need a separate
architecture and cancellation decision. No threshold is approved here;
repeat the measurements on intended hosts and seek owner review before
claiming interactive support.

## Measurements

One complete five-round rehearsal, milliseconds **median / p95**.
Draw and batch each rebuild the selected draw independently. Values
below clock resolution can display as zero. The last column is a maximum
in bytes, not a time.

| Operation | Host wall | Worker | Host copy | Transfer and startup | Max reply |
| --- | ---: | ---: | ---: | ---: | ---: |
| Single draw preview | 6168.7 / 6421.8 | 6157.8 / 6411.3 | 0.2 / 0.4 | 8.7 / 9.5 | 1,565 |
| Cold draw | 11069.6 / 12070.3 | 11056.1 / 12050.4 | 0.1 / 0.2 | 4.9 / 10.8 | 1,801,666 |
| Eight alternatives | 6169.2 / 6415.8 | 6159.4 / 6407.5 | 0.3 / 2.7 | 6.7 / 7.1 | 6,503 |
| Cold draw after batch | 11123.4 / 11535.7 | 11110.2 / 11518.7 | 0.2 / 0.2 | 4.8 / 6.7 | 1,801,665 |
| Split and adaptive previews | 6195.1 / 6732.6 | 6188.1 / 6726.1 | 0.2 / 0.3 | 5.7 / 7.7 | 38,937 |
| Cold adaptive | 11158.1 / 11425.1 | 11140.4 / 11407.3 | 0.1 / 0.3 | 5.1 / 5.1 | 2,020,122 |
| Simplify preview | 6187.5 / 6310.3 | 6181.1 / 6304.6 | 0.1 / 0.2 | 4.8 / 5.3 | 20,310 |
| Cold simplify | 11199.4 / 13528.5 | 11192.4 / 13520.7 | 0.1 / 0.2 | 4.9 / 5.2 | 2,016,504 |
| Protected retry | 4386.2 / 4833.8 | 4380.3 / 4826.7 | 0.2 / 0.2 | 5.0 / 5.7 | 489,988 |

| Operation | Source validation | Index | Prepared edit or cold computation | Cold reinspection |
| --- | ---: | ---: | ---: | ---: |
| Single draw preview | 5621.1 / 5871.6 | 528.9 / 603.2 | 4.8 / 5.3 | — |
| Cold draw | 5539.9 / 6037.8 | — | 9.7 / 13.1 | 5509.6 / 5994.4 |
| Eight alternatives | 5638.4 / 5798.6 | 526.7 / 580.1 | 22.2 / 23.1 | — |
| Cold draw after batch | 5475.3 / 5752.9 | — | 9.1 / 10.0 | 5620.5 / 5749.8 |
| Split and adaptive previews | 5539.0 / 5953.7 | 520.3 / 636.8 | 126.0 / 131.0 | — |
| Cold adaptive | 5575.6 / 5689.0 | — | 27.9 / 30.3 | 5522.9 / 5726.5 |
| Simplify preview | 5595.3 / 5705.2 | 557.5 / 585.4 | 24.2 / 24.3 | — |
| Cold simplify | 5620.1 / 5859.9 | — | 18.7 / 30.0 | 5546.9 / 7625.0 |
| Protected retry | 1334.8 / 1409.8 | — | 6.4 / 7.0 | 1325.5 / 1568.9 |

| Workflow | Full exercise | Cancel | Recovery after cancel | Undo bytes |
| --- | ---: | ---: | ---: | ---: |
| Draw | 17259.9 / 18585.0 | 59.5 / 59.8 | 6168.8 / 6422.0 | 2,000,040 |
| Eight alternatives | 17400.2 / 18040.9 | 58.4 / 58.9 | 6169.3 / 6416.0 | 2,000,040 |
| Detail round trip | 35097.0 / 37243.6 | — | — | 1,996,040 |
| Protected edit | 10122.7 / 12037.1 | 56.6 / 68.9 | 8567.0 / 10091.9 | 482,600 |

All 20 containers completed. Whole-container peaks by round, bytes:

| Workflow | 1 | 2 | 3 | 4 | 5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Draw | 1,053,978,624 | 698,421,248 | 693,059,584 | 766,742,528 | 697,909,248 |
| Batch | 696,410,112 | 697,323,520 | 697,663,488 | 725,946,368 | 697,094,144 |
| Detail | 502,792,192 | 491,937,792 | 500,977,664 | 554,483,712 | 594,583,552 |
| Protected | 548,409,344 | 519,073,792 | 504,307,712 | 568,766,464 | 519,761,920 |

The largest peak left **18.8 MiB** below the 1 GiB cap. That draw trial
started at 492,752,896 bytes; its four peers started at 137,781,248 to
171,700,224 bytes. A previous [brush correctness run](https://github.com/prism3d-app/prism3d-cad/pull/127)
also reached 1,047,994,368 bytes. Do not assume this margin is sufficient
on other machines or when multiple workers or deeper undo histories coexist.

## Reproduce

The measured machine was an Apple M5 Pro (18 CPU cores, 48 GiB RAM),
macOS 27.3.1, OrbStack Linux ARM64 (18 CPUs, 16,877,498,368 bytes
available to Docker, Docker 29.10.2). Host: Node 24.22.1 and Bun 1.4.4.
Use cgroup v2 and the [pinned Playwright image](../browser/dense.sh)
with Chromium 161.0.8219.4 already available.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check
mkdir -p target
bun run measure:dense > target/dense-evidence.jsonl
```

The [launcher](../browser/dense.sh) bundles the consumer against the
installed SDK tarball, not workspace code. Five rounds each run `draw`,
`brushes`, `detail` and `pocket` in that order. Each gets a fresh
container, browser and offline page, 1 GiB memory, no swap, 256 MiB
shared memory and no network. Every invocation uses a fresh worker,
including retries and cold rebuilds. The 90 s timeout is per worker,
not an accepted response time. There is no persistent warmed worker.
The longer rehearsal is opt-in; `bun run test:dense` retains the shorter
CI correctness suite and three isolated cold controls.

The [summary](../browser/dense-summary.mjs) writes one JSON line per
fixture with five raw `trials` and per-operation `jobs`. It checks
stable source, mask and candidate digests, work counters and input sizes
and requires every reply to fit its reservation. A failed process,
missing trial or failed geometry check is not a timing sample. Report
the middle and slowest of five observations (nearest-rank median and
p95). These describe five runs, not a population guarantee. Percentiles
are computed on actual samples, not sums of phase percentiles.

## What each clock measures

- `workflowMs`: Node wall clock around the full browser exercise,
  including fixture generation, retained undo copy, refusals, cancellation
  where applicable, retries, cold checks and harness assertions. Excludes
  the container launch, installation, browser start and page setup.
- `elapsedMs`: per-job host wall from preflight through copy, worker
  launch, transfer, digest verification, evaluation, encoded reply
  transfer and decoding, worker termination and host input and binding
  checks. Cold results also include output digest and patch comparisons.
  No UI, frame rendering, document save or hardware access.
- `copyMs`: making the private transferable inputs. `transferMs` is
  dispatch wall minus worker evaluation, **not** a pure link measurement:
  it includes startup, scheduling, serialization, transport, parsing and
  teardown. Neither is subtracted from host wall time.
- `inspectionMs`: worker evaluation including private snapshots and
  hashing. Within it `sourceMs` includes mask decoding, mesh expansion and
  initial inspection; `indexMs` is local index preparation; `editMs` is
  the whole prepared batch or cold geometry computation and serialization;
  `recheckMs` is full candidate reinspection. The protected worker also
  verifies baseline, original plans, continuity, clearance and output
  binding. Those costs are in worker and wall times, not in the sculpt
  phase counters. Timing metadata is never identity or authority.
- `cancelMs`: from admission to termination and source digest recheck.
  The host schedules interruption 50 ms after the worker's start message.
  This is neither instantaneous abort latency nor proof of which exact
  instruction was interrupted. `recoveryMs` starts after cancellation
  and includes an expected refusal and a successful fresh retry, through
  binding and source checks. The pocket retry includes the cold result.

## Fixtures and checks

- [Draw and batch](../browser/dense-brush.ts): one masked mirrored
  draw or eight independent alternatives on the 100,000-face miniature
  (50,002 vertices). Both first interrupt an eight-alternative invocation
  and refuse eight under a seven-alternative cap. Check all six modes
  and signed curved relief in the batch. The half-weight tip moves 0.01
  mm; the opposite tip moves 0.02 mm and the fixed neighbour stays put.
  Verify moved vertices 14402, 14502 and 14552 and independently scan
  the original index stream for affected face IDs. Rebuild the selected
  draw cold; check the whole binary candidate, including the exterior.
- [Detail](../browser/dense-detail.ts): refuse growth from 100,000
  faces, then compare 100 selected splits with one adaptive stroke on
  the 99,800-face variant. Rebuild the adaptive alternative to exactly
  100,000 faces. Check each fan's seam, weights, unchanged records and
  affected IDs. Simplify those 100 complete tail fans and require a cold
  rebuild matching the original mesh and mask digests. The adaptive and
  inverse two-way bounds must each fit 0.002 mm.
- [Pocket](../browser/dense-pocket.ts): a distinct 24,128-face original
  miniature leaves room for the complete protected proof. Keep the
  original plan independently, interrupt verification, reject a masked
  crossing and verify a remote adaptive stroke and its materialized
  preview. All 160 protected face IDs must survive. The 32-sided pocket's
  limiting diameter is `cos(π/32)` mm within 0.000001 mm, and the gauge
  clearance is 0.125 mm on the baseline, current and rebuilt shells.
  A 100k surface **plus** a gauge is outside the aggregate envelope.

## Resource accounting

Use the [sculpt budgets](packed-sculpt.md#limits-and-recovery) with
`maxMoveMm: 0.1`. At most eight alternatives and 4,096 selected faces
share 2,000,000 local node visits, 1,000,000 local collision candidates
and 2,400,000 reply bytes. A single shell still has the [inspection
ceilings](dense-inspection.md#per-invocation-limits) of 100,000 faces,
60,000 vertices, 1,920,008 bytes, 64 million projected pairs and 2 million
exact pairs. A standalone cold job can inspect twice. The [protected
job](packed-protection.md#aggregate-envelope-and-evidence) charges all
three shells, masks and gauge together against the smaller aggregate
budget. No cap was raised to fit a sample.

In addition to the caller's immutable inputs, the rehearsal keeps a
separate mesh and mask alive as one prior undo revision, rehashing it
at the end. The host makes a private copy of each sent binary view;
transfer detaches it. The worker makes its own verified snapshot.
`sentBytes` counts these input payloads once, not copies, control
objects or browser framing. `replyBytes` includes UTF-8 JSON metadata
and binary candidate and mask buffers where returned. Results coexist
with the original inputs while the host checks them.

Scratch includes decoded records, exact integer vectors and triangle
bounds, the sorted sweep projections, adjacency (at most 12 incident or
neighbour IDs per face), and a preview tree of at most `2F − 1` nodes
for `F` faces. A 100k preview thus budgets up to 1.2 million adjacency
IDs and 199,999 tree nodes. Detail also sorts three vertex ID lists for
extrema. The cold sculpt path does not build that preview tree. Protected
clearance builds a full-shell search tree and inspects at most 512
slab triangles per plan. These are counts, not heap-size estimates.
The observed `memory.peak` includes scratch, copies, retained and in-flight
data, Node, Chromium, workers and page cache. The pre-fixture
`memory.current` is reported separately; subtracting it does not isolate
worker heap or scratch.

### Charged work

The same operation must report the same charges in all five trials.
Input counts are binary bytes sent, before transfer, not the total
admission charge. For the protected job, the original, current, gauge,
mask and reserved output total 1,399,824 bytes and 72,398 faces. Local
counts include conservatively charged changed pairs, leaf candidates
and protected sweeps. A cold job with zero local visits still inspects
the entire input and candidate.

| Job | Sent bytes | Reply reservation | Selected faces | Local nodes / candidates | Full projected / candidate pairs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Draw preview | 2,000,040 | 10,336 | 20 | 1,314 / 531 | 29,900,000 / 664,431 |
| Eight alternatives | 2,000,040 | 74,176 | 160 | 6,682 / 2,903 | 29,900,000 / 664,431 |
| Cold draw, either workflow | 2,000,040 | 1,810,368 | 20 | 0 / 0 | 59,799,412 / 1,328,859 |
| Split and adaptive previews | 1,996,040 | 187,616 | 200 | 35,752 / 16,000 | 29,840,100 / 663,116 |
| Cold adaptive | 1,996,040 | 2,094,408 | 100 | 0 / 0 | 59,800,100 / 1,328,361 |
| Simplify preview | 2,000,040 | 94,272 | 100 | 6,856 / 3,265 | 29,960,000 / 665,245 |
| Cold simplify | 2,000,040 | 2,094,312 | 100 | 0 / 0 | 59,800,100 / 1,328,361 |
| Protected retry | 917,184 | 513,344 | 1 | 4,170 / 1,540 | 7,126,031 / 670,581 |

## Input and output identities

SHA-256 of the exact little-endian views. The two brush runs share the
same source, mask and selected cold result. Simplification restores the
original detail source and mask digests. The protected plan digest binds
the original generation, gauge digest and dimensions.

| View | SHA-256 |
| --- | --- |
| Draw / batch source | `f1891ee67d50e260f5a61cb4d488360126f47e3738ec1c711d750c863b0fd6cc` |
| Draw / batch mask | `f56a60e281cebdcdbe5402d33030ffb03a92949af2dee2b98d2b4694c2b4e52d` |
| Draw candidate | `a450badae139d42aa88975f8c9f86882085c62216d88079dceb2e9fe676f9b30` |
| Detail source | `132ab04cc18fdde48d7afe81edeccaf2d1e6a449e5381ef6f8be024d456ce82d` |
| Detail mask | `5aadefc0aec4fa3b21fa2ed5366461e16c33bab8926638a23ccac06e056a3880` |
| Adaptive candidate | `8382b2c826dc4180cee378ef46a0b4fc306d3c9c418838e3f4ea2126b0371b45` |
| Adaptive mask | `06292a651fccb200b1c430c2d67fae4049b1e6e4e6b6f607bd424aeb844ec579` |
| Pocket baseline / current | `36df933fa4c37ab52e951d6239dc4a4d46fcf06943ed11304d92548661f8f662` |
| Pocket mask | `7e9435b1bc08a6bb0a44fa7caf36db2c04cf41e673a2cee0a2cbfa5451c8352f` |
| Pocket plan | `b044935397c8a167f4f7a9a6a94087a105c2fed4dc6d66f89a45be7f8a7df743` |
| Protected candidate | `ad84c044c116d6550cbbd160906e6bfe3ac6ac78c3fc4d14a7cf0b331617cf17` |
| Protected candidate mask | `821bfc778ab2042792a30eb3ae9e925418fd31e6c630ea113bf867979735e0ed` |
