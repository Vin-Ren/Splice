# Export performance recheck

Run: 2026-11-08, headless Chromium 151, Linux SwiftShader, synthetic 8 second timeline, 640×360, 30 fps, WebM/VP8. Each variant had one warmup and three measured runs; medians below. This isolates route and audio-window effects, not the user's machine or media.

| Video route                                 | Audio window | Median elapsed |
| ------------------------------------------- | -----------: | -------------: |
| Canvas composite                            |          1 s |       402.2 ms |
| Canvas composite                            |          4 s |       386.3 ms |
| Direct samples across four sequential clips |          1 s |       291.2 ms |
| Direct samples across four sequential clips |          4 s |       298.2 ms |

The direct route was 27.6% faster than compositing with the same one-second audio window. Decoded sample checks found a mean pixel difference of 1.36 on an 8-bit channel scale; decoded audio matched exactly across window sizes. Both routes produced 240 frames at 8 seconds. Direct output was 1.2% smaller in this fixture.

Four-second audio windows did not produce a consistent speedup: they were slightly faster with composition and slightly slower with direct frames. The production default stays at one second, which also keeps the active stereo mix near 0.37 MiB instead of 1.46 MiB.

The planner now selects direct samples for contiguous, gapless, non-overlapping video segments when every source matches output dimensions, decoder configuration, orientation, pixel aspect, and standard color. Layered clips, gaps, images, and mismatched sources still use canvas compositing.

See [export-performance-recheck.json](./export-performance-recheck.json) for raw trials, stage timings, environment details, and the rest of the Chromium research run.
