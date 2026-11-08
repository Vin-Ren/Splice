# Export performance handoff to Luna

Prepared 2026-11-08. Repository: `/home/ren/git/Personal/Splice`.

## Objective and working state

Continue improving export speed using the latest measurements. Preserve output correctness, bounded memory, cancellation, and saving behavior. The user requested a handoff; this document is the next agent's starting point.

The working tree contains substantial modified and untracked work from this session, including unrelated editor changes. Nothing has been committed for this handoff. Preserve existing changes and inspect the diff before editing. Shell commands must use the `rtk` prefix; follow repository instructions. Use CodeGraph first if a `.codegraph/` directory exists at the time of continuation.

## Luna execution results (2026-11-08)

The continuation run is documented in [export-performance-luna.md](export-performance-luna.md), with raw browser trials in [export-performance-luna.json](export-performance-luna.json). No original user project or media was available, so the MP4 baseline uses a synthetic 2-second 640×360 fixture and must not be treated as a substitute for the user's earlier AVC export.

- Chromium 151 and Firefox 157 completed the research suite. Chromium direct frames were faster than canvas composition on the 8-second synthetic route fixture, while Firefox direct frames were slower. Keep the existing conservative compatibility checks; do not generalize the speed result across browsers from this fixture.
- Five-trial MP4 output runs compared buffered results with committed OPFS files. Output validation passed, but timings overlapped and OPFS used one write for the small fixture. No batching change is supported.
- Five-trial selective decode runs did not show a stable parallel-decoding win. Workers increased total elapsed time in both browsers while modestly reducing heartbeat stalls. Keep current defaults.
- The one-second audio window remains the production default. WebKit files downloaded, but WebKit could not launch because host libraries are missing and the environment cannot authenticate `sudo`; Safari save behavior remains untested.
- Fresh `pnpm run check` and `pnpm test` passed (zero diagnostics; 16 files and 251 tests). Research script Prettier, targeted ESLint, and whitespace checks passed.

## User preferences to preserve

- Automatically attempt source copying when eligible; no fast remux toggle or explanatory section.
- Automatically recheck encoder capabilities when the export dialog opens; no recheck button.
- Export logs must be selectable and copyable.
- Support saving across Chromium, Firefox, and Safari with appropriate fallbacks. A browser-storage file is not proof that a user-visible download succeeded.
- Keep diagnostic console logging removed. Export stage timings belong in the export log.
- Show estimated export time as well as estimated size.

## Completed work

- Removed small decoder batches that restarted decoding repeatedly within GOPs. The native export now keeps a lazy `samplesAtTimestamps()` iterator per clip; Mediabunny bounds its decoded queue.
- Expanded direct frame routing to contiguous, gapless, non-overlapping video sequences whose dimensions, decoder configuration, orientation, pixel aspect, and standard color match the output. Images, gaps, overlapping layers, and incompatible sources use composition.
- Added stage timings for audio preparation, audio admission, decode waits, canvas composition, video admission, and mux finalization. These include waits and backpressure; they are not isolated CPU measurements.
- Added an internal benchmark audio-window parameter. Production retains one-second windows.
- Added route/window benchmarks, sequential direct-export integration coverage, and audio-window continuity coverage.

The user's earlier project logs improved from about 60.2 seconds to 39.5 seconds during the preceding work. Those logs are observational and do not constitute a controlled attribution of the entire improvement to one change. The latest direct-sequence optimization has not been measured on that actual project.

## Evidence to read

- [Latest complete results](export-performance-luna.json): authoritative raw trials, validations, environment, limitations, and unavailable browsers.
- [Latest benchmark summary](export-performance-luna.md).
- [Pipeline validation artifact](export-pipeline-validation.json): check its timestamp before treating it as the latest validation; the final validation run also wrote to `/tmp/splice-pipeline-validation-final.json`.
- `export-experiments.json` is an earlier research run; do not substitute its numbers for the latest report.

Latest environment: headless Chromium 151 on Linux using SwiftShader. Hardware encoding was unavailable for the probed configurations. Firefox and WebKit binaries were missing, so neither was tested. The route/window fixture is eight seconds, 640×360, 30 fps, WebM/VP8, with four sequential segments, one warmup, and three measured trials. Timings exclude planner setup and output inspection.

| Experiment                                    | Latest result                                | Interpretation                                                                    |
| --------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------- |
| Full pipeline: composite, 1 s audio           | Median 402.2 ms                              | Comparison baseline                                                               |
| Full pipeline: direct, 1 s audio              | Median 291.2 ms                              | 27.6% faster for this fixture                                                     |
| Full pipeline: composite, 4 s audio           | Median 386.3 ms                              | Small improvement in this route                                                   |
| Full pipeline: direct, 4 s audio              | Median 298.2 ms                              | Slight regression; keep 1 s default                                               |
| Routing fixture: remux / hybrid / full encode | Medians 4.0 / 21.5 / 188.7 ms                | Copy eligibility offers the largest potential savings; this is a separate fixture |
| Worker comparison, total elapsed              | Main median 417.6 ms; worker 502.2 ms        | Worker improved heartbeat stalls but increased elapsed time                       |
| Two-layer parallel decoding                   | Median 235.8 ms vs serial 210.5 ms           | No support for enabling globally                                                  |
| Four-layer parallel decoding                  | Median 332.9 ms vs serial 400.8 ms           | Candidate for further controlled measurement; raw trials vary                     |
| Injected slow sink                            | 80.7 ms → 264.3 ms with 2 ms delay per write | Demonstrates backpressure sensitivity, not an observed real-disk regression       |

Direct/composite validation: both produced 240 frames and eight seconds. Mean absolute pixel difference was 1.356 on an 8-bit channel scale, sampled at four frames. Audio-window comparison had zero decoded RMS difference over 769,296 samples. Direct output was about 1.2% smaller. These checks do not prove equivalence for all media.

Representative composite trial: composition 223 ms, decode waits 137 ms, audio preparation 15 ms, audio admission 3 ms, video admission 14 ms, mux finalization 3 ms, total 402 ms. The direct route shifts much of the waiting into video admission; do not compare stage labels as independent codec costs.

The remux fixture reported 1.98 seconds versus 2.00 seconds for encoded routes. Investigate timestamp/end-duration semantics before expanding copying eligibility. JS heap readings exclude native codec and GPU memory. Freeze testing was inconclusive; cancellation and injected quota checks do not prove OS sleep survival or real disk-full recovery.

## Prioritized next work

1. **Establish a representative MP4 baseline.** Reuse the user's original media/project if available; otherwise state that limitation and use a documented representative fixture. Fix settings, run one warmup and at least five measured trials, alternate comparison order, and record raw samples, median, range, selected route, rejection reasons, stages, and total time through saving. Compare changes within the same browser and machine. Do not extrapolate the VP8 synthetic gain to the user's 39.5-second AVC export.
2. **Audit route eligibility.** Determine why actual projects fall through source copy, video copy with audio encoding, or direct frames. Expand eligibility only with a demonstrated compatible case. Validate trims at keyframes and between keyframes, timestamp rebasing, sequential clip boundaries, duration, frame count, gain/mute behavior, and A/V synchronization. Preserve automatic fallbacks and the existing UI preferences.
3. **Profile remaining composition costs.** Start with workloads that actually select composition. Measure canvas work and decode waits on real hardware. Compare one change at a time, including any bounded prefetch or selective layer parallelism. Keep decoded-frame ownership, close behavior, memory bounds, and cancellation explicit. Treat the four-layer result as a hypothesis to validate.
4. **Measure real output destinations.** Compare memory, OPFS, and direct file output where supported using identical inputs. Record write count, chunk sizes, write waits, finalization, and time until the user receives the file. Experiment with bounded batching only if real measurements show write overhead. Check seek/overwrite semantics, cancellation, quota/write failures, and cleanup; verify the resulting file can be opened.
5. **Evaluate workers for responsiveness.** Use real hardware, longer media, and audio-bearing projects. Record UI heartbeat stalls and total time separately. The present data supports a responsiveness benefit, not a speed improvement. Do not make workers the default on this evidence alone.
6. **Close browser and correctness gaps.** Install/run missing Playwright browsers when the environment allows. Check Firefox and WebKit and perform an actual Safari save check when available; WebKit automation is not proof of all Safari behavior. Test MP4/WebM, 720p/1080p, longer timelines, images, gaps, overlaps, rotation, sample-rate/channel differences, speed/pitch edits, and fallback encoding.

For each adopted optimization, deliver the raw before/after results, exact workload/environment, output checks, and any memory or responsiveness tradeoff. Repeat measurements if the observed change is within trial variability. Retain the one-second audio default until a representative result justifies changing it.

## Code and harness entry points

| Location                                                                      | Responsibility                                                  |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `src/engine/exportPlan.ts`                                                    | Route selection and direct-sequence eligibility                 |
| `src/engine/nativeExport.ts`                                                  | Frame iteration, composition, encoding admission, stage timings |
| `src/engine/exportAudio.ts`                                                   | Audio-window preparation                                        |
| `src/engine/exportPipeline.ts`                                                | Pipeline orchestration                                          |
| `src/engine/exportWorker.ts`, `src/engine/exportNative.worker.ts`             | Worker routing and timing propagation                           |
| `src/engine/exportDestinations.ts`                                            | Output destinations and lifecycle                               |
| `src/engine/exportCapabilities.ts`                                            | Capability checks                                               |
| `src/editor/exportController.svelte.ts`, `src/components/ExportDialog.svelte` | Export UI and logging                                           |
| `scripts/research-export-browser.mjs`                                         | Research experiments, including `pipelineStrategyBenchmark`     |
| `scripts/research-export.mjs`                                                 | Browser research runner and JSON output                         |
| `scripts/check-export-pipeline.mjs`                                           | Browser pipeline validation                                     |

## Validation already completed

After the implementation work: Svelte/TypeScript check passed with zero errors/warnings; 16 test files and 251 tests passed; targeted ESLint, Prettier, and diff whitespace checks passed. Chromium pipeline integration and the research run passed. These are prior results, not fresh checks performed for this document.

Reproduction commands from the successful run (verify the executable path still exists):

```sh
rtk pnpm run check
rtk pnpm test
rtk env PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/home/ren/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome node scripts/check-export-pipeline.mjs /tmp/splice-pipeline-validation-next.json
rtk env PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/home/ren/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome node scripts/research-export.mjs /tmp/splice-export-research-next.json
```

The scripts manage their own check server. Chromium previously needed sandbox escalation because local IPC was denied in the restricted execution environment. Follow the current approval mechanism if this recurs. A successful research command can still report browsers as unavailable; inspect the JSON and experiment errors before claiming browser coverage. Write new measurements to new files so the current evidence remains available.
