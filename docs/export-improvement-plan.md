# Export experiments and implementation plan

Research date: 2026-11-08. Status: production pipeline implemented; automated validation recorded below. Physical-device release validation remains outstanding.

## Confirmed release decisions and implementation

The implementation handoff supersedes conflicting suggestions below. Fast Remux is an explicitly labeled **source-preserving mode**: copied video keeps its codec, cadence and quality, bypassing selected frame rate and quality. Resolution changes require encoding. With source preservation disabled, the selected output settings are honored. The existing decoded source-audio cache is **retained for this release**; streaming import decoding and cache redesign are deferred.

`exportPlan.ts` captures immutable document/settings/range/File identities and chooses independent video/audio routes. Runtime objects remain job-owned. Source metadata is cached by File identity. Real configuration probes are keyed by dimensions, fps, bitrate, codec, hardware preference, execution global and Mediabunny version, in session memory. Recheck Performance clears both main-thread probes and the reusable native worker. Normal exports keep concurrency at one; internal trial options support bounded levels of two and four without enabling automatic escalation. There is no device-based codec reranking.

`exportPipeline.ts` executes copy/copy, copy/process, encode/copy, or encode/process into one muxer. Packet cuts require exact starts/ends and compatible decoder configurations. Reordered video, AVC/HEVC trims, uncertain dependencies, missing final durations, and variable or mismatched source cadence conservatively encode. Source clock quantization is accounted for without snapping cuts to a different packet. Rotation, non-square pixels, unknown color behavior, scaling and layered spans select compositing. Eligible direct frames receive fresh output timestamps and durations, including duplicated source frames.

`exportDestinations.ts` owns positional transactions. Muxer close/cancel only closes a wrapper; finalization and output-size checks precede explicit file close. Same-container codec retries abort and reopen the selected handle; permission, quota, write and size failures never trigger codec retries. Explicit MP4 cannot become WebM: the dialog offers a separate WebM choice. Picker dismissal returns to export setup; other picker errors continue through buffered download. Completion means commit succeeded; cancellation is disabled during Saving. Buffered output uses positional 1 MiB pages and a Blob, with a conservative 4 GiB capacity ceiling and encoded-payload/container headroom guards. The 1 GiB/2 GiB UI thresholds are memory warnings, not browser support guarantees. Disk MP4 uses regular seekable output with `fastStart: false`.

Native video processing and muxing use the main-thread adapter by default because local comparisons showed lower total time for short synthetic exports. Callers can opt into the session-reusable worker to preserve responsiveness; worker startup/capability failure uses the main-thread adapter. The worker kept timer responsiveness higher, so this is a responsiveness tradeoff, not a throughput claim. Disk chunks and one-second stereo PCM windows cross with explicit ownership and acknowledgments. OfflineAudioContext orchestration stays on the main thread. Audio and video advance in one-second rolling windows, within the two-second horizon. Each clip owns a persistent playback tempo processor, flushed at its actual end. Current processed windows replace a full-length master/processed buffer on native paths. Source PCM remains retained and its byte count is logged.

Application frame prefetch uses a 128 MiB budget shared across overlapping layers, separately from compositor surfaces and native decoder allocations. Bounded timestamp batches can repeat GOP decoding; representative long/high-resolution performance testing is still needed. At least one required frame is admitted even if it exceeds the budget. Image bitmaps are created for active spans and released when no longer needed.

The software video dependency is **minih264**, not OpenH264. It stays on the main thread and retains a full encoded MP4 intermediate; processed software audio still uses the full reference mix. Final remuxing supports transactional destinations and unchanged copied audio. Its internal WASM accumulation is not observable before `finish()`; the intermediate is capacity-checked before remux, but this does not prevent earlier WASM memory exhaustion. This is a disclosed memory-heavy fallback, not a streaming encoder. Native AVC configuration repair occurs in the encoded-packet callback before muxing, avoiding a whole-output repair pass.

### Automated validation of the implementation

Run `pnpm test:export:pipeline [optional-results-path]` (or the script directly with that argument) in an environment with Playwright Chromium. Use `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` for an existing browser. The production-adapter checks cover both native execution globals, copied video packet hashes, exact packet-aligned copied audio, direct-frame duplication/retiming, regular disk MP4/WebM, sentinel preservation on cancellation, software MP4 with copied audio, and worker startup failure.

In the local Chromium run, half-gain hybrid audio decoded at RMS 0.0704585 versus the expected approximately 0.07071. Both globals copied all video payload hashes unchanged. Direct encoding produced 60 advancing output frames over two seconds from a 30-frame, 15 fps source. One-second audio windows produced exactly 192,000 output samples over four seconds and matched full-render references with RMS differences of 4.44e-10 (mono 44.1 kHz, negative start), zero (stereo 48 kHz, 2× speed and +7 semitones), and 0.000251 (surround 44.1 kHz, 0.75× speed and −3 semitones). These are short-fixture correctness observations, not long-duration drift, fidelity or peak-memory claims.

The final required checks passed: 251 unit tests across 16 files, Svelte checks, production build, lint (six pre-existing `any` warnings in LeftRail/Timeline), and the existing playback/export/audio browser suites. Captured production-adapter observations are in [`research/export-pipeline-validation.json`](research/export-pipeline-validation.json). The export dialog tests also exercise mocked picker dismissal/permission rejection and settings changes during an active job.

Unit checks cover immutable settings and File replacement, canceled preparation, packet/dependency rejection, format boundaries, positional rewrites, fresh retry transactions, disk/commit failure propagation, injected small byte limits, warning thresholds, and the cancellation/commit boundary. Existing export, audio and playback suites remain part of the completion checks.

Physical GPU behavior, headed save-picker/permission interactions, actual Safari, Firefox, Android/iOS, long/large files, independent players, HDR fidelity, process/native peak memory and background suspension remain **unverified release work**. Foreground export is the supported baseline. OPFS is used only by the test fixture; it is not a production fallback.

## Recommendation

Implement a shared export plan with independent video/audio routes and an explicit destination lifecycle. Prioritize safe disk streaming and video copying when only audio changes. Add direct-frame encoding for eligible single-video spans. Move native video work to a worker for responsiveness, while measuring its startup cost. Select concurrency through bounded experiments rather than assuming more parallel work is faster.

Do not promise a universal maximum file size, guaranteed hardware acceleration, or export completion after the browser is closed. Treat the current software H.264 path as an explicitly memory-heavy fallback until it can be replaced or adapted.

## Evidence and reproduction

- Runner: [`scripts/research-export.mjs`](../scripts/research-export.mjs).
- Browser experiments: [`scripts/research-export-browser.mjs`](../scripts/research-export-browser.mjs).
- Captured observations: [`research/export-experiments.json`](research/export-experiments.json).
- Run: `node scripts/research-export.mjs /tmp/splice-export-experiments.json`.
- When using a separately installed Chromium, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its executable before running. Install Playwright's matching browsers to expand coverage.

The recorded run used Chromium 151.0.7922.34, Playwright 1.64.1, Mediabunny 1.46.0, and Linux headless execution with SwiftShader. There was no exposed physical GPU. Firefox and WebKit were not installed; their download host was blocked by the environment. The runner records missing browsers as unavailable, not passing tests.

Fixtures are generated locally: a two-second 640×360, 30 fps animated VP8/Opus clip with a stereo 440 Hz tone; worker comparisons use three seconds of 1280×720 VP8. Routing and throughput measurements have three trials with alternating order; decode/encode variants are warmed first. The final captured timing run was executed without another test suite running alongside it. Codec probes are short functional probes, not statistically established codec rankings.

Validation reopens completed outputs and decodes every video frame, checking frame count, increasing timestamps, width, and approximate duration. Copy routes additionally compare SHA-256 hashes of every video packet. Audio gain is checked using decoded RMS. These checks do not establish visual quality, HDR fidelity, arbitrary input support, or long-duration A/V drift.

### Observed results

| Experiment                                              | Result                                                                                                                   | Decision                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| AVC, VP8, VP9, AV1 at 640×360                           | Default/software preferences encoded and decoded successfully; all hardware-preferred configurations rejected            | Probe exact configurations; do not infer physical GPU behavior from these results |
| Native audio                                            | Opus worked; AAC rejected                                                                                                | Preserve the real AAC encode probe and software fallback                          |
| WebM, regular MP4, fragmented MP4 streamed through OPFS | All reopened and decoded 60 frames; chunk sizes stayed at or below the configured 64 KiB                                 | Implement a positional disk destination; do not make fragmented MP4 the default   |
| Cancellation with direct file-stream wiring             | Existing eight-byte sentinel was replaced by a 39-byte partial file                                                      | Never let muxer close automatically commit the user file                          |
| Managed destination cancellation                        | Original sentinel preserved after abort                                                                                  | Separate muxer finish from file commit/abort                                      |
| Injected write quota error                              | Reached caller as `QuotaExceededError`                                                                                   | Classify destination failures separately from codec failures                      |
| Copy both streams                                       | Median 3.6 ms                                                                                                            | Retain existing remux route                                                       |
| Copy video, re-encode audio at half gain                | Median 21.4 ms; all video hashes preserved; decoded gain approximately 0.5                                               | Highest-priority new route                                                        |
| Current full exporter with half gain                    | Median 189.8 ms                                                                                                          | Avoid full video encoding for audio-only edits                                    |
| One-layer canvas vs direct-frame encoding               | Medians 101.3 vs 91.4 ms                                                                                                 | Add a guarded direct-frame route; validate retiming                               |
| Two layers, sequential vs parallel decode               | Medians 149.2 vs 155.6 ms                                                                                                | Parallelism did not help this case                                                |
| Four layers, sequential vs parallel decode              | Medians 266.4 vs 252.6 ms                                                                                                | Small local benefit; no universal concurrency default justified                   |
| Main vs worker video encode                             | Medians 241.5 vs 263.3 ms; cold worker end-to-end path also slower                                                       | Worker value here is responsiveness, not demonstrated throughput improvement      |
| Main vs worker timer responsiveness                     | Median of per-run worst 10 ms timer intervals: 16.0 vs 10.2 ms                                                           | Worker reduced timer stalls in this synthetic case                                |
| Slow output sink                                        | Adding 2 ms per write increased total time from 85.9 to 258.6 ms; max simultaneous sink writes remained one              | Respect backpressure; tune disk chunking separately                               |
| Forced software MP4                                     | Produced MP4 with 60 readable frames and approximately two seconds duration; export cancellation also rejected correctly | Keep fallback, but do not call it a streaming encoder                             |
| Headless background/freeze                              | Second page did not hide the original page; requested freeze produced no observed freeze event                           | Inconclusive; no background survival claim                                        |

The hybrid route avoided video encoding entirely. Its approximately ninefold local timing difference from the existing exporter is not a general speedup forecast: the full exporter selects VP9 while the copied fixture is VP8, output sizes differ, and the fixture is short and synthetic. Direct/canvas comparisons use the same VP8 encoder and input. Worker timer measurements include main-thread output validation; they are scheduling observations, not an INP measurement.

The first direct-frame prototype failed timestamp validation. Sparse decode returns source timestamps and may return the same source frame for adjacent requested output times. Explicitly assigning output timestamps and frame durations made the comparison pass. Keep source-time selection separate from output-time assignment.

No browser was deliberately driven out of memory or disk space. Quota failure was injected. JS heap readings exclude native codec/GPU allocations. These experiments establish neither a safe peak memory budget nor maximum-duration support. OPFS round-tripping a small disk-backed File through an object URL is not proof that multi-gigabyte downloads work on every browser.

## Platform constraints that affect the design

1. `hardwareAcceleration` is a hint, and codec resources are shared. Probe and measure instead of binding a browser name to a codec. The current WebCodecs draft protects active background encoders and associated decoders in the same global from codec reclamation, but this does not guarantee page or OS survival. [WebCodecs](https://www.w3.org/TR/webcodecs/)
2. File changes normally become visible when the writable stream closes. Successful muxer finalization and successful file commit must be distinct operations. The installed Mediabunny `Output.cancel()` closes targets, which explains the cancellation experiment. [Writable file semantics](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable)
3. Positional stream writes must respect byte offsets, including rewrites. Use seekable regular MP4 initially. `fastStart: 'in-memory'` retains media; `false` avoids that retention, while `reserve` needs packet bounds. Fragmented MP4 changes player compatibility. [Output targets](https://mediabunny.dev/guide/writing-media-files#output-targets), [MP4 modes](https://mediabunny.dev/guide/output-formats#mp4)
4. OPFS has origin storage quotas and can be evicted or cleared. Storage estimates are approximate. It is a possible staging destination, not an unlimited Downloads directory. [Storage quotas](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
5. The save picker requires user activation and is not universally available. Obtain the handle from the start/save interaction, before lengthy asynchronous work. [Save picker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker)
6. Preserve `await source.add(...)`. It carries encoder/writer backpressure. Independent track producers can run together while each respects its own bounded queue. [Media sources](https://mediabunny.dev/guide/media-sources#backpressure)
7. OfflineAudioContext was available on the main thread and absent in the tested worker. Initially keep its orchestration on the main thread; migrate PCM processing separately. WASM pthreads additionally need a compatible build and cross-origin isolation headers. [Web Audio](https://www.w3.org/TR/webaudio/), [Emscripten pthreads](https://emscripten.org/docs/porting/pthreads.html)
8. Logical core counts and device memory are incomplete hints. Calibration must remain useful after hardware or browser upgrades. [hardwareConcurrency](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency), [deviceMemory](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory)
9. Browser/OS lifecycle controls can suspend or discard a page. Keep foreground export as the supported baseline; service workers are not durable rendering processes. [Page Lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)

Live Mediabunny documentation already describes APIs beyond the installed version. Implement against 1.46.0's types and behavior; evaluate dependency upgrades as a separate change.

## Target pipeline and contracts

```text
Snapshot → Analyze → Plan → Probe → Acquire destination → Execute → Finalize → Commit → Deliver
                       ↑        ↓
                  reject/replan unsupported candidates

Execution:
video: copy OR decode → direct frame/composite → encode ┐
audio: copy OR decode → mix/process → encode           ├→ one muxer → destination
                                                      ┘
```

This is a reusable export pipeline with concrete stage adapters, not a new general-purpose workflow framework.

The immutable `ExportPlan` contains:

- Job ID and document/settings revision, selected marker range, frozen clip/settings/file snapshots.
- Requested container and resolved candidate, dimensions, exact frame rate, duration, quality and source-preservation policy.
- Independent video and audio routes, with eligibility/rejection reasons and source stream configurations.
- Destination requirements and whether a route still has an in-memory intermediate.
- Estimated output range, estimated PCM/frame working sets, byte budgets, concurrency limits, probe results, fallback candidates.

The estimator, dialog, executor, and log consume the same plan. A settings/file/range change invalidates it. Cache source metadata by File identity, not merely asset ID. Do not rerun full packet scans or source analysis independently in each consumer. Generate source timestamps lazily where possible instead of retaining an array for every output frame of every clip.

One job owns cancellation, diagnostics, source Inputs, sample iterators, codecs, and destination transactions. Remove module-global per-export timings and failure lists. A sample estimate must not mutate another job's fallback report or keep competing with a started export. Use a single AbortSignal through pending preparation, worker messages, sample production, and writes.

`ExportResult` distinguishes a downloadable Blob from an already-saved file. The UI must not require a full Blob/object URL after disk streaming. Explicit MP4 export may retry MP4 candidates but needs a user choice before changing to WebM; Auto can select a container during planning. A changed extension requires a suitable destination selection.

## Implementation sequence

### Phase 1 — Shared plan, diagnostics, cancellation, and size policy

Changes:

- Add `src/engine/exportPlan.ts` and `exportCapabilities.ts`; refactor `createExportController`, `Exporter`, `FastConcat`, and `exportEstimate` to consume common analysis.
- Preserve behavior while extracting adapters; introduce per-job timings for preparation, decode, composition, encoder admission, audio, mux/finalize, and destination commit. Encoder admission time is not pure hardware encode time.
- Probe real video frames and audio buffers at the selected settings before rendering a long sequence. Record the actual encoder config; never label a hardware preference as verified GPU use.
- Cancel previous estimation on settings changes/start; show the quick estimate immediately, refine in the background, and cancel refinement through audio preparation too.
- Dispose Inputs, iterators, bitmaps, codec attempts, and partial outputs on every failure/cancel path. Fix software encoder labels/comments to identify the actual minih264 dependency.
- Use MiB/GiB for binary units. Add a configurable initial buffered-output warning at 1 GiB and stronger warning at 2 GiB, described as memory risk, not a browser maximum. Include unknown-estimate messaging.
- Guard actual accumulated encoded bytes and destination high-water byte position, with container overhead/headroom. `fastStart` can delay target writes, so target callbacks alone cannot detect early memory growth. The installed BufferTarget caps at 4 GiB and grows geometrically; practical failure can occur earlier. Do not treat a sampled size estimate as an exact hard limit.

Exit criteria: existing export tests pass; plan invalidation, marker ranges, source-preservation semantics, cancellation during preparation, and failed-attempt cleanup are covered. Size warning boundaries do not require multi-gigabyte allocation tests. Add explicit tests that format fallback cannot silently change an MP4 request.

### Phase 2 — Transactional destinations and streaming

Changes:

- Add `src/engine/exportDestinations.ts` with `finishMuxing`, `commit`, and `abort` ownership. Expose a WritableStream adapter whose close does not commit the user file. Only the job commits after successful execution; on cancel/failure, abort the underlying writable.
- Feature-detect direct save support. Prepare/probe in the dialog; open the picker from a user action once the output container is known. If a plan is stale, prepare it before exposing the save/start action rather than losing user activation during a long click handler.
- Start with seekable regular MP4 and WebM. Remove MP4 in-memory Fast Start on disk routes. Consider `reserve` after proving packet bounds; keep fMP4 optional until player tests pass.
- Preserve buffered downloads for unsupported environments. Introduce OPFS staging only after quota, interrupted cleanup, and large final delivery tests pass.
- Apply the adapter to native encoding, remux, and repair paths. Software H.264 still buffers its intermediate; disclose and budget this route. Prefer correcting defective AVC configuration before muxing where possible instead of reading and remuxing a completed large Blob.
- Lightweight invariants and probe validation happen before commit; full read-back of a user file is only possible after close exposes the new contents. If full validation before replacing an existing file is required, stage into OPFS first and then copy, accepting extra I/O/storage. Do not claim that direct-file output is fully decoded before commit.

Exit criteria: original contents survive cancellation and injected codec/write errors; success awaits final file close; retry opens a fresh transaction; no truncated file is reported as complete. Rewrites and MP4 metadata positioning work. Test permission denial, disk failure, multiple exports, and cancel during finalize/commit. User-facing save picker behavior still needs headed-browser tests.

### Phase 3 — Independent video/audio routing

Changes:

- Extract video-copy and audio-copy eligibility from the current all-or-nothing `analyzeFastConcat`.
- Implement copy-video plus mix/encode-audio first, covering mute, gain, stereo balance, pitch, and added audio without forcing video re-encoding.
- Add encode-video plus copy-audio only when exact output timing, codec/container compatibility, and unchanged audio permit it.
- Keep full processing when transformations require it. Copy only if it satisfies the plan's explicit output or preserve-source policy; explain settings ignored under a declared preserve-source mode.
- Validate decoder configuration compatibility beyond codec name and dimensions: AVC parameter sets/profile, audio channels/rate/configuration, and changes between segments.
- Enforce exact trim and dependency rules. Keyframe-aligned starts alone do not prove a copied end boundary is safe for streams with reordered/reference frames. Reject uncertain cases and preserve the existing exact-cut fallback.

Exit criteria: packet hashes prove copied streams are unchanged; decoded audio verifies edits; audio/video timestamps and duration agree over multiple clips, gaps, negative starts, marker ranges, and long sequences. Unaligned cuts and mismatched configurations choose a correct processing route.

### Phase 4 — Direct frames and worker execution

Changes:

- Add a direct VideoSampleSource adapter for spans with one visible video and no required canvas operation. Preserve rotation, aspect ratio, color interpretation, frame selection, timestamps, and durations; fall back to canvas when uncertain.
- Add `src/engine/export.worker.ts` for native video/mux work. Keep OfflineAudioContext orchestration on the main thread initially; feed audio data in bounded messages. Keep the existing main-thread adapter as a compatibility fallback.
- Transfer ownership rather than cloning large pixel buffers unnecessarily. Avoid per-frame main/worker round trips. Batch progress updates.
- Reuse a worker within a session where measurement justifies it; account for worker startup when comparing short exports. The current software encoder loads a DOM script, so it needs a distinct loader adaptation before it can run in a worker.

Exit criteria: the same jobs validate in both execution contexts; direct-frame timestamps match the timeline; no open frame resources remain after cancel/failure. Report worker startup and total time separately. Require improved responsiveness without making an unsupported throughput promise.

### Phase 5 — Bounded audio/video production and adaptive tuning

Changes:

- Feed audio and video concurrently into one muxer with roughly aligned time horizons. Concurrency must not let one complete track accumulate behind an unfinished peer.
- Replace full-timeline PCM mixing with bounded chunks for long exports, including source audio decoding/cache behavior. Chunking only the final mixed buffer leaves imported source PCM unbounded.
- Preserve speed/pitch processor state across chunks and test overlap/continuity; independently rendering each chunk would create boundary artifacts.
- Start decoder prefetch conservatively. Raise concurrency only when measured throughput improves inside frame/PCM byte budgets; reduce it on stalls or pressure. Close every successful parallel decode result even if a sibling fails.
- Calibration keys include codec configuration, resolution, fps, execution path, and software package version. Recheck capabilities each session, warm promising candidates, and expire persisted measurements. Reconsider previously failed hardware paths in new sessions. Provide a manual recheck action.
- Hardware metadata provides initial hints only. Hardware upgrades need no fingerprint detection because fresh probes and calibration reconsider choices. Retune cautiously for transient competing workloads rather than interpreting every slowdown as a machine change.
- Compare codec candidates without changing the selected quality target silently. Candidate benchmarks need representative scenes, not only twelve-frame capability probes.

Exit criteria: long-running audio/frame working sets plateau instead of growing with duration; compare native/process memory as well as JS heap. Verify no audio clicks or A/V drift at chunk boundaries. Keep sequential operation when parallel trials fail to show a repeatable benefit.

### Phase 6 — Compatibility and release gates

Run a headed physical-device matrix before enabling aggressive defaults:

| Coverage                                                       | Required cases                                                                                       |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Windows/macOS/Linux Chromium; Firefox; actual Safari           | Actual codec combinations, software fallbacks, video/audio copy routes                               |
| Integrated and discrete GPUs, then upgraded machine/session    | Hardware/default preferences, competing codec workloads, fresh calibration                           |
| iOS Safari and Android Chrome                                  | Memory pressure, available destinations, app backgrounding/screen lock                               |
| 1080p/4K, low/high-motion, images and layered clips            | Direct/composite correctness, CFR/VFR sources, rotation, visual quality                              |
| Long and high-bitrate sequences                                | Process/native memory, outputs around warning thresholds, disk space and final download              |
| Foreground, hidden, minimized, forced discard, sleep           | Failure reporting, project persistence, temporary cleanup; no guaranteed background completion claim |
| H.264 with B-frames, codec-config changes, AAC/Opus boundaries | Accurate trims, packet-copy validity, A/V drift, playback in independent players                     |
| SDR and phone HDR/wide-gamut media                             | Detect unsupported fidelity paths; make conversion behavior explicit                                 |

Compare medians and dispersion after warmup with otherwise idle devices. Record startup, preparation, rendering, admission/backpressure, finalize, commit, memory, and UI responsiveness separately. Compare output correctness/quality before accepting speed changes. Do not aggregate incompatible codec/quality comparisons into one headline speedup.

Promote the research cases into stable checks as each production adapter is implemented. The existing `scripts/check-export.mjs` passed against the current application during this research. Changed research scripts pass ESLint; formatting is checked separately. The optional harness is not added to the default CI until browser/runtime expectations are made explicit.

## Deferred work

Partial-GOP smart rendering, resumable export checkpoints, a new threaded WASM encoder, and a WebGPU compositor are separate follow-ups. The current results do not justify selecting them ahead of transactional output, independent stream routing, and direct-frame encoding. A PWA install or service worker must not be presented as a guarantee that export continues after the app closes.
