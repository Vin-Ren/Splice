# Splice UX and functionality-check research

Date: 2026-11-07. Scope: research for Vincent's six requests before implementation. Application code is unchanged. Findings combine repository inspection, a small measured baseline, and official documentation. Proposed design decisions below are recommendations, not results of user testing.

## 1. Make “check” a focused functionality check

The user's “check” means checking functionality. `pnpm check` currently means Svelte/TypeScript diagnostics only; preserve that command and document a separate functionality workflow to avoid ambiguity.

Measured once on this machine:

| Existing command   | Result                            | Wall time |
| ------------------ | --------------------------------- | --------- |
| `pnpm test`        | 218 tests passed across 13 files  | 3.90 s    |
| `pnpm check`       | Zero errors and warnings          | 3.01 s    |
| `pnpm test:editor` | Existing editor assertions passed | 4.51 s    |

The editor suite initially could not launch Chromium under sandbox restrictions. The measurement above comes from a successful run outside that sandbox. These are individual observations, not a full-suite profile or a speed guarantee; the unit and static checks overlapped other research work.

Repository evidence:

- Six browser scripts independently create Vite servers and launch browsers. They use raw Playwright rather than the Playwright Test runner.
- The timeline script is 1,044 lines with 29 `waitForTimeout` calls totaling 2.65 seconds per complete pass; visuals has five totaling 2 seconds; regressions has one totaling 0.1 seconds. Fixed waits alone do not explain a very long run.
- `check-export.mjs` changes behavior if a particular video exists in Downloads, assumes its name/dimensions/duration, and samples ten seconds of it. It also sets a 60-second default timeout. This makes coverage and runtime machine-dependent. A timeout is an upper bound, not necessarily time spent.
- `check-audio.mjs` exercises real audio/encoding; export and visuals also do real media work. Keep that coverage, but select it deliberately.
- `REVIEW.md` says browser suites currently share Vite's dependency-optimization cache and must run sequentially. Do not simply launch all six concurrently.
- CI currently runs static checks, lint, unit tests and build, without browser suites.

Recommended workflow:

1. Treat a conversational “check” as a short browser smoke test plus checks relevant to the changed behavior. Report the exact coverage and any omitted areas.
2. Add an explicitly named smoke command: open app, import a tiny deterministic fixture, add a clip, play/pause, split, undo/redo, open project controls and export setup. Exercise visible controls rather than injecting all interactions through stores.
3. Route changes: navigation/theme/settings/icons → UI smoke; editing → editor and relevant timeline cases; persistence → project regression cases; audio/media engine → relevant audio/visual cases; encoding → real short export plus decoded-output validation.
4. Make full regression checking explicit, with all suites and production checks. Do not repeat successful checks without a new change or unresolved concern.
5. Record setup and scenario timings before redesigning the runner. Reuse one server/browser with isolated contexts where compatible; keep a development-server path for existing tests that import `/src` modules. A production-build server cannot directly replace that path.
6. Prefer condition-based waits and short deterministic fixtures. Make large personal-media checks opt-in via an explicit path; missing requested media should be reported, not silently substituted.
7. After smoke scenarios are defined, aim for roughly 15–30 seconds on the reference machine and measure it. This is a proposed budget, not a measured current result. Keep heavier media checks outside that budget.

[Playwright best practices](https://playwright.dev/docs/best-practices) supports user-visible behavior, isolated tests, resilient locators and retrying assertions. Its parallelism guidance applies after shared state and cache contention are resolved.

## 2. Audit icons and standardize on Lucide

`@lucide/svelte` is already installed. `Preview.svelte` already imports individual icons from `@lucide/svelte/icons/...`; use that pattern consistently.

Audit inventory from source:

| Surface                | Current examples                                              | Suggested Lucide replacements                                                                               |
| ---------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Topbar                 | Settings gear, undo/redo arrows, caret, ellipsis, report flag | Settings, Undo2, Redo2, ChevronDown, Ellipsis, Flag                                                         |
| Dialogs                | Unicode close symbols throughout dialogs                      | X, with an accessible Close label on the button                                                             |
| Project controls       | Delete ×, plus, import/export arrows                          | Trash2, Plus, Upload, Download                                                                              |
| Export feedback        | Lightning, check, warning and failure glyphs                  | Zap, CircleCheck, TriangleAlert, CircleX                                                                    |
| Timeline and rail      | Collapse chevron, marker navigation, loop/clear, zoom signs   | ChevronLeft/Right, Repeat, X, ZoomIn/Out                                                                    |
| Welcome and onboarding | Emoji and string-valued step icons                            | Explicit component mapping, such as FolderOpen, Scissors, Timer, Search, MapPin, SlidersHorizontal, Package |
| CSS cursor             | Embedded scissors SVG in `global.css`                         | Derive a compatible cursor asset from the chosen Lucide glyph; verify hotspot and contrast                  |

Keep waveform SVGs, clip graphics and the onboarding spotlight mask as data/geometry rendering. Keep literal keyboard shortcut notation and mathematical dimensions as text. Review glyphs by purpose rather than replacing every non-ASCII character.

Use consistent sizes/stroke widths and `currentColor`. Icon-only controls need accessible button names; decorative icons beside text should remain hidden from assistive technology. Verify dark/light contrast, mobile targets, focus visibility and loading/status states. Lucide's [Svelte guide](https://lucide.dev/guide/svelte) documents component usage and tree shaking; its [accessibility guide](https://lucide.dev/how-to/accessibility) explains labels and consistent semantics.

## 3. About and portfolio backlink

The app manifest names `splice.vinren.id`. The live [Vincent portfolio](https://vinren.id/) identifies Vincent Valentino Oei and explicitly lists Splice, linking to that deployment. This supports `https://vinren.id/` as the intended destination without guessing an unrelated URL.

Recommendation: add **About Splice** to More. Show a concise purpose, current version and **Made by Vincent · Portfolio** link. Open the portfolio in a new tab with `rel="noopener noreferrer"` to preserve the editing session, and indicate that it opens a new tab. Keep attribution outside project settings. A compact About panel is sufficient; no separate route is needed.

## 4. Theme access and menu behavior

Theme is stored globally in `splice_theme` but changed inside `ProjectSettings.svelte` through a cycling SYS → DARK → LIGHT button. The More menu is already present on the topbar, including at narrow widths, so it is a reasonable access point. It saves opening a large settings dialog, though it still takes two interactions.

Recommendation: expose **Appearance → System / Light / Dark**, showing the selected option explicitly. Prefer a compact radio group in a disclosure popover if that is simpler than implementing a full application menu. Centralize applying and persisting the preference; switching projects must not change it. System mode should follow OS changes while open.

The current More control declares `role="menu"`/`menuitem`, but `Topbar.svelte` does not implement the associated keyboard/focus behavior. If retaining those roles, implement focus on open, arrow navigation, Escape, focus return and selected radio state. Do not embed ordinary tabbable form controls inside a partial ARIA menu. See the [W3C menu-button pattern](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/) and [menu pattern](https://www.w3.org/WAI/ARIA/apg/patterns/menubar/).

## 5. Separate settings by scope

`ProjectSettings.svelte` currently includes focused-asset metadata, a project registry/switcher, project name, global theme, render defaults, sequence length, and project file import/export. Its asset section varies with the last focused item. This confirms the scope confusion in the feedback.

Recommended information architecture:

| Entry point                      | Contents and scope                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Project name dropdown → Projects | Switch, create, open `.splice`, delete project; clearly mark current project                                        |
| Project settings                 | Current project name, sequence length, source/base dimensions and project export defaults; identify project by name |
| Properties panel                 | Selected clip/asset details and editable image default duration; keep these out of project settings                 |
| Export dialog                    | Final output options, estimates, range selection, progress and download                                             |
| More                             | Appearance, shortcuts, guide, changelog, bug report and About                                                       |

Retain the existing per-project export-settings model initially; label defaults clearly and share their controls with export setup to avoid divergent validation. Changing export setup currently changes `project.settings` immediately. Preserve and explain that behavior in the first rework; introducing temporary per-export overrides would be a separate product decision. Avoid adding an almost-empty global settings page when Appearance is its only current preference.

Acceptance: switching projects preserves each project's name/settings; global appearance stays constant; asset focus cannot change project-settings contents; project deletion remains confirmed; old `.splice` files still load. Keep `.splice` export clearly distinct from rendered video export. Update onboarding and README instructions with the new navigation.

## 6. Protect an active export from refresh or leaving

No `beforeunload` guard was found. `App.svelte` tracks export status as setup/running/done/error/canceled, keeps output as a Blob URL and revokes it when the dialog closes. `mediaStore.ts` retains source Files in memory. `document.svelte.ts` persists timeline, settings and media metadata to localStorage with a 350 ms debounce; source media bytes are not persisted, and storage write failures are swallowed.

Consequences: refresh stops the active export and discards in-memory sources/output. A successfully autosaved timeline should survive, but the user must relink media and restart export. Avoid saying all project data is lost. Very recent edits and failed saves need separate handling.

Recommendation:

- Attach `beforeunload` only while `ui.exportJob?.status === 'running'`. Call `preventDefault()` and set `returnValue` for legacy compatibility. Remove the listener on completion, error, cancellation and teardown.
- Put explicit text in export progress: **Keep this tab open. Refreshing or leaving stops the export. Your media will need to be re-imported after a reload.**
- Keep recent project state safe by exposing a synchronous save flush and using appropriate lifecycle signals; do not rely on awaiting async work during unload. Do not promise persistence when storage failed.
- Protect in-app actions that replace the project with a custom confirmation before mutation, or disable those actions during rendering. Those transitions do not trigger browser unload.
- Test refresh → stay with a genuine prior user interaction and an actual browser dialog; confirm the export continues. Test leave, terminal-state cleanup, project switching and export errors. Use controlled state for lifecycle coverage and one short real encoding case rather than repeated long renders.

[MDN's beforeunload documentation](https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeunload_event) establishes the limits: the browser supplies the dialog wording, prior user interaction is required, and mobile termination is not reliably covered. A custom Svelte confirmation cannot replace the native refresh prompt. Attach the handler only while needed, including to avoid Firefox back/forward-cache penalties. Consider protection for a completed but undownloaded output separately; current code does not track whether it was downloaded.

## Recommended implementation order and limits

1. Define smoke coverage and measure existing scenarios; document what “check” selects.
2. Add export refresh/in-app transition protection and lifecycle checks.
3. Separate project management and settings, add accessible appearance selection and About.
4. Complete the Lucide sweep, including onboarding, statuses and cursor assets; verify desktop/mobile in both themes.
5. Run relevant browser scenarios, unit/static checks and a build once; use the full media regression pass for the combined release.

Research did not time all six browser suites, benchmark export codecs, or perform a complete visual/accessibility audit. No measured claim about the dominant full-suite bottleneck is justified yet. No application functionality was changed during this research.
