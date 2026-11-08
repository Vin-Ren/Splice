# Export performance continuation results

Run: 2026-11-08. Raw trials and browser details: [export-performance-luna.json](./export-performance-luna.json).

## Scope and environment

The user's original project/media was not present in the repository, so this run uses documented synthetic fixtures. No result here is an estimate of the user's earlier 39.5-second AVC export.

The research harness ran all experiments in headless Chromium 151 and Firefox 157. Chromium used SwiftShader software graphics. Firefox reported an NVIDIA GeForce GTX 980 or similar renderer. Neither MP4 benchmark selected hardware encoding. WebKit 27.2 downloaded but could not launch because host libraries were missing; `playwright install-deps webkit` could not install them because `sudo` required an interactive terminal. Safari itself is not available in this Linux environment.

## Representative MP4 output baseline

The fixture is a synthetic 2-second, 640×360, 30 fps WebM/VP8 clip with Opus audio. The export produced MP4/AVC with AAC audio. The planner selected direct frames plus audio encoding. Each destination had one warmup and five measured trials, alternating memory and OPFS order. Timings end at destination commit; media validation occurs afterward.

| Browser  | Destination              | Median through commit |          Range | Output writes |
| -------- | ------------------------ | --------------------: | -------------: | ------------: |
| Chromium | Buffered download result |              147.6 ms | 144.1–152.6 ms |           n/a |
| Chromium | OPFS committed file      |              149.4 ms | 145.1–173.6 ms |             1 |
| Firefox  | Buffered download result |                565 ms |     550–604 ms |           n/a |
| Firefox  | OPFS committed file      |                592 ms |     555–630 ms |             1 |

All four representative outputs decoded to 60 frames, 640-pixel width, 2.0267 seconds, and non-silent audio (RMS 0.1403). Destination timing ranges overlap in both browsers, so the run does not support a batching or destination-specific speed change. OPFS is browser storage and this does not prove a user-visible download succeeded.

## Route, composition, and window results

The route benchmark is an 8-second synthetic WebM/VP8 timeline with four consecutive segments and audio, measured three times per route/window. It shows a browser-dependent result:

| Browser  |     Canvas, 1 s window |     Direct, 1 s window |     Canvas, 4 s window |     Direct, 4 s window |
| -------- | ---------------------: | ---------------------: | ---------------------: | ---------------------: |
| Chromium | 447.6 ms (363.1–626.9) | 292.5 ms (276.9–340.3) | 406.3 ms (403.8–518.8) | 292.6 ms (292.0–335.1) |
| Firefox  |    1397 ms (1380–1424) |    1618 ms (1582–1645) |    1411 ms (1386–1501) |    1598 ms (1553–1661) |

Direct frames reduced elapsed time in this Chromium run and increased it in Firefox. Direct routing remains limited by the existing compatibility checks. No browser-specific policy was added from a single synthetic fixture. The one-second audio window remains the production default; four-second windows did not provide a repeatable cross-browser gain.

The selective decode/encode benchmark used 640×360, 60-frame fixtures and five measured trials per variant. Parallel decoding did not give a stable win:

| Browser  | Layers |  Serial median (range) | Parallel median (range) |
| -------- | -----: | ---------------------: | ----------------------: |
| Chromium |      2 | 159.1 ms (154.2–187.8) |  167.8 ms (161.2–210.4) |
| Chromium |      4 | 281.7 ms (276.1–338.7) |    276 ms (256.4–413.3) |
| Firefox  |      2 |       430 ms (419–467) |        435 ms (418–454) |
| Firefox  |      4 |       561 ms (549–620) |        571 ms (565–595) |

The four-layer Chromium medians differ by only 2%, with wide overlapping ranges. Keep serial decoding as the default.

## Destinations, workers, and backpressure

- The MP4 OPFS benchmark completed in one write for these small fixtures. Buffered and OPFS commit timing ranges overlap; no batching change is justified.
- The 720p worker comparison still took longer in the worker. Chromium median total was 342.5 ms on the main thread and 376 ms in a worker; Firefox was 829 ms and 969 ms. Median maximum heartbeat intervals improved slightly in workers (16.3 to 10.2 ms in Chromium; 14 to 12 ms in Firefox), supporting a responsiveness tradeoff rather than a speed claim.
- An injected 2 ms delay per write increased Chromium's synthetic WebM run from 77.6 ms to 260.2 ms. Firefox's corresponding run was 317 ms without the delay and 335 ms with it. This is a backpressure sensitivity probe, not evidence of a real-disk bottleneck.

## Correctness and validation

Both browsers completed codec, destination, routing, throughput, route/window, MP4, worker, backpressure, and software/cancellation experiments without a harness-level error. Route output validation confirmed 240 frames and 8 seconds. The direct/composite sampled video mean absolute pixel difference was 1.36 on an 8-bit channel scale; audio-window decoded RMS difference was zero. The MP4 fixture outputs were checked for frame count, dimensions, duration, and audible audio.

Fresh repository checks passed: `pnpm run check` reported zero errors and warnings; `pnpm test` passed all 16 files and 251 tests. Prettier, targeted ESLint, and `git diff --check` passed for the research changes.

## Remaining limits

The actual user project and media were unavailable. This run does not cover 720p/1080p production timelines, long clips, complex layered audio, image/gap/overlap/rotation cases, all source codecs, or real disk-full recovery. WebKit and Safari save behavior remain untested because the host lacks WebKit dependencies and cannot run `sudo` interactively. The OPFS test validates a committed browser-storage file, not a user-visible download.
