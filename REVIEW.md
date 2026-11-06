# Recent-commit review — 2026-11-06

Reviewed the five most recent commits (`112f954` through `469764d`), with detailed review of the two newest commits' timeline, audio, import, and export changes. Also inspected project-file parsing, browser rendering sinks, and dependency advisories. This is a focused review, not an exhaustive security assessment.

## Findings and fixes

| Priority | Finding                                               | Reproduction and impact                                                                                                                                                                                                                                    | Fix                                                                                                                                                                                                            |
| -------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1       | Still-image clips prevent playback                    | Add an image to a video track and play. `buildAudioClips()` included images, but the new mixer requires every audible asset to have a decoded buffer or an explicitly silent audio decode. Images use neither path, so playback stops with an audio error. | Exclude images from the preview audio descriptors, as export already does.                                                                                                                                     |
| P1       | Trim cleanup restores the outgoing project's timeline | Begin trimming a clip, then switch to a new project. Component destruction cancels the trim using a module-level snapshot from the previous project. Browser reproduction showed one old clip in the new project instead of zero.                          | Cancel the trim before saving/switching the outgoing project, and clear its snapshot before activating another project. Covers new, opened, and imported projects.                                             |
| P2       | Canceled scrubs freeze the playback clock             | Start a touch/pen scrub on the timeline ruler or preview bar, then send `pointercancel`. Only `pointerup` cleared `ui.scrubbing`, leaving audio paused and the playhead clock suspended.                                                                   | Handle cancellation and remove its listener alongside the existing pointer listeners in both controls.                                                                                                         |
| P2       | Malformed project files can crash rendering           | Import JSON with duplicate clip IDs, invalid asset/track structures, non-finite timing, zero speed, or invalid render settings. Parsing previously accepted these values into reactive state and media code.                                               | Validate project data before activation, reject invalid files without changing the active project, and normalize stale primary selections. Existing files without pitch or optional settings remain supported. |

The image-playback and project-isolation regressions are associated with the two newest commits. Scrub cancellation and incomplete import validation predate them.

## Dependency security

`pnpm audit` initially reported **46 advisories: 3 critical, 22 high, 18 moderate, and 3 low**. Updated the development toolchain, including Vite 6.4.5, its compatible Svelte plugin 5.1.1, and Vitest 4.1.12. Refreshed dependencies and overrode vulnerable minimatch 10 with 11.0.5. Kept mediabunny and its AAC encoder at their original installed versions. The updated toolchain is documented as requiring Node 22 or 24+; CI uses Node 22.

The final audit reports **one low advisory**, with **zero critical, high, or moderate advisories**:

- [GHSA-gcqx-w48m-w2h4 / CVE-2026-93753](https://github.com/advisories/GHSA-gcqx-w48m-w2h4): prototype poisoning in `deepmerge` 4.3.1, brought in by `@sveltejs/vite-plugin-svelte`. GitHub reports no first patched version, and npm has no release newer than 4.3.1. The plugin uses it to merge build configuration; no path from imported project files or media to that merge was found. It remains unresolved pending an upstream fix. No advisory was suppressed.

No raw HTML rendering, `eval`, or dynamic function-construction sink was found in application source. Svelte renders project/asset names as text. This does not establish that every possible injection or resource-exhaustion path is absent.

## Verification

- `pnpm test`: **136 tests passed**, including 21 new project-validation cases.
- `pnpm check`: passed, zero errors or warnings.
- `pnpm lint`: passed, with six existing `no-explicit-any` warnings.
- `pnpm build`: passed; the existing large-bundle warning remains.
- Chromium: `pnpm test:audio`, `pnpm test:editor`, `pnpm test:timeline`, and `pnpm test:regressions` passed. Audio checks include actual MP4/WebM encoding and decoded-output inspection; timeline checks include a mobile viewport.
- `git diff --check`: passed.

The new browser suite checks image-only playback, cancellation on both scrub controls, malformed-import rejection without project replacement, and project isolation during trim cleanup. Run browser suites sequentially because they share Vite's dependency-optimization cache. Install Chromium using `pnpm exec playwright install chromium`, or supply `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`.

The pre-existing deletion of `CLAUDE.md` was left untouched.
