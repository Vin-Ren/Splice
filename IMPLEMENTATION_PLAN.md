# Agreed UX and functionality-check implementation plan

Based on `RESEARCH.md` and Vincent's approval of its recommendations on 2026-11-07. This plan defines implementation scope; it does not change application behavior.

## Decisions

- A conversational **check** means a focused functionality check. Preserve `pnpm check` as Svelte/TypeScript diagnostics.
- Keep theme global and project/export settings per project, using the existing storage schema.
- Project name opens project management. A distinct Project settings action opens only current-project configuration.
- More becomes a disclosure popover with normal tab navigation and a labelled appearance radio group. Remove application-menu roles rather than retaining incomplete menu semantics.
- Add About Splice inside More, with version and a portfolio link to `https://vinren.id/` in a new tab.
- Use the installed Lucide Svelte package for interface icons, including onboarding and status feedback.
- Protect refresh/close/navigation during active exports; disable project-replacing actions while an export is running. Cancellation remains available in the export dialog.
- Keep edits in export setup applied to the project's export defaults, matching existing behavior. Explain this in the UI.

## Phase 1 — Establish a fast functionality workflow

Files: `package.json`, `scripts/check-*.mjs`, new browser harness/fixture helpers under `scripts/`, `README.md`.

1. Add setup/scenario timing to the browser harness so slow steps are identifiable. Capture a one-time baseline of the existing suites sequentially.
2. Extract reusable Vite startup, Chromium resolution, browser cleanup and isolated-context setup. Use the configured browser path or Playwright's installed browser instead of a personal absolute fallback.
3. Generate a tiny deterministic media fixture once per run and reuse it across compatible scenarios.
4. Add `pnpm test:smoke`: app startup, fixture import, clip insertion, play/pause, split, undo/redo, project controls and export setup. Prefer visible controls and accessible locators; store injection remains available for targeted regression setup.
5. Make the synthetic export fixture the default everywhere. Use `SPLICE_TEST_MEDIA` only for explicit large-media checks, with a clear error if the requested file is missing. Remove filename-specific expectations from the general export suite.
6. Add `pnpm test:full` as the explicit sequential browser-suite entry point. Reuse infrastructure where compatible and isolate storage between suites. Preserve development serving for tests importing `/src` modules.
7. Replace fixed waits when a meaningful observable condition exists. Retain waits that deliberately test time-dependent gestures or behavior, with a comment explaining them.
8. Document change-to-suite selection and print timings/coverage. Target smoke at 15–30 seconds on the reference machine; report actual results instead of enforcing a brittle timing assertion.

Acceptance: smoke is deterministic without personal Downloads files; failures identify the scenario; cleanup runs after failures; existing browser commands remain usable; full browser checks stay sequential until cache/state contention is resolved.

Validation: run the baseline once, then the new smoke and any suites changed by harness migration. Re-run only affected cases after fixes.

## Phase 2 — Protect exports and flush pending project saves

Files: `src/App.svelte`, `src/state/document.svelte.ts`, `src/state/ui.svelte.ts`, `src/components/ExportDialog.svelte`, project-management actions, targeted browser regression script.

1. Expose a synchronous project-save flush that clears its pending debounce and reports success/failure without throwing into unload handling.
2. Flush on appropriate lifecycle signals, including hidden visibility and pagehide. Flush before starting export so the timeline is saved before the long operation begins. Avoid adding a permanent beforeunload listener for autosave.
3. Reactively attach a native beforeunload handler only while the export status is running; detach on every terminal state and component teardown.
4. Add progress copy: “Keep this tab open. Refreshing or leaving stops the export. Your media will need to be re-imported after a reload.” Do not claim a successful save when storage failed.
5. Disable new/open/import/delete project actions while rendering, including project-file input handlers and alternate UI entry points. Leave export cancellation available; project actions re-enable once cancellation finishes.

Acceptance: dismissing the browser refresh prompt keeps the session/export intact; accepting it leaves; setup and terminal states do not trigger the export warning; project changes cannot accidentally cancel a running export; source media still requires relinking after reload.

Validation: use controlled running/terminal states for reliable lifecycle coverage and a real user gesture before invoking reload. Assert native dialog type rather than its browser-owned text. Check stay/leave, cleanup after success/error/cancel, blocked project actions and persistence flush. Include one short real encode to validate the integrated lifecycle. Exercise the save-failure result with a focused storage failure case.

## Phase 3 — Separate project management, settings and properties

Files: `src/components/ProjectSettings.svelte`, new `src/components/ProjectManager.svelte`, shared export-control component(s), `src/components/Topbar.svelte`, `src/components/Properties.svelte`, `src/components/ExportDialog.svelte`, `src/App.svelte`, `src/state/ui.svelte.ts`.

1. Extract project listing/switch/create/delete and `.splice` opening into ProjectManager, opened from the project-name control. Include clearly labelled project-file download access there.
2. Limit Project settings to the named current project: name, sequence length, source/base dimensions and export defaults.
3. Remove focused-asset content from Project settings. Ensure the Properties panel owns asset metadata and editable image default duration.
4. Share resolution/base-dimensions, frame-rate, quality and format controls where applicable between Project settings and export setup. Keep estimates, range selection and progress specific to export. Preserve existing values and format compatibility behavior.
5. Label the scope of controls and distinguish “Download project (.splice)” from rendered-video export. Include the existing explanation that project files do not contain source media.
6. Update UI state and callbacks so each entry point opens the intended surface. Preserve project transition cleanup and existing file validation.

Acceptance: project settings never change their contents because an asset was last focused; project A/B retain independent names and export settings; project deletion confirmation and legacy `.splice` imports still work; image default duration remains editable without affecting existing clips.

Validation: extend focused project regression coverage for A/B isolation, import/export compatibility and asset focus. Run editor checks if Properties interactions change. Verify mobile access to project management and Project settings.

## Phase 4 — Accessible More, appearance and About

Files: `src/components/Topbar.svelte`, optional extracted More popover, new `src/components/AboutDialog.svelte`, `src/state/ui.svelte.ts`, `src/App.svelte`, `src/styles/global.css`.

1. Centralize theme selection, DOM application and localStorage persistence in the UI state module. Keep the existing `splice_theme` values compatible.
2. Add labelled System / Light / Dark radio choices to More. Keep the popover open when changing appearance, so users can compare choices.
3. Use a labelled disclosure button with expanded state and a controlled popover id. Support Tab/Shift+Tab, Escape, outside dismissal and sensible focus return. Outside-click dismissal should not steal focus from its clicked target.
4. Preserve shortcuts, guide, changelog and report actions. Close the popover before opening a dialog; restore focus to More after that dialog closes.
5. Add About Splice with app purpose, existing version constant, creator attribution and a “Portfolio (opens in a new tab)” link using `noopener noreferrer`.
6. Apply existing dialog conventions while verifying accessible names, initial focus, Escape and return focus for the new/extracted dialogs.

Acceptance: theme persists through reload and project changes; System follows OS appearance changes; More and About work with keyboard and touch; no nested/incomplete ARIA menu semantics; portfolio navigation preserves the editor tab.

Validation: extend UI smoke for appearance persistence, emulated OS changes, More keyboard interaction, About and link attributes. Check desktop and narrow mobile layouts in both themes.

## Phase 5 — Complete the Lucide icon audit

Files: UI components throughout `src/components/`, icon-related styles in `src/styles/global.css`, cursor asset under `public/` if needed.

1. Replace symbolic controls/status glyphs with explicit individual imports from `@lucide/svelte/icons/...`, following Preview's existing pattern. Use a consistent size/stroke convention and `currentColor`.
2. Sweep topbar, project controls, timeline, rail, Properties, export feedback and all dialog close buttons.
3. Replace string/emoji onboarding and welcome icons with typed component references or an explicit mapping.
4. Replace the embedded scissors cursor artwork with Lucide-derived artwork and verify hotspot, fallback and dark/light visibility.
5. Name icon-only buttons accessibly; hide decorative icons alongside text. Preserve useful visible labels, shortcut notation and mathematical text. Keep data-rendering SVGs and spotlight geometry.

Acceptance: no remaining emoji/Unicode stand-ins for interface icons; all icon-only actions have meaningful accessible names; icons do not clip or distort; keyboard shortcuts and media graphics remain correct.

Validation: source inventory plus visual inspection of desktop/mobile, light/dark, disabled controls, selected tools, export status and onboarding states. Use the smoke flow to check controls still activate; avoid tests that merely assert a particular SVG implementation.

## Phase 6 — Documentation and integrated verification

Files: `README.md`, `src/components/OnboardingGuide.svelte`, `.github/workflows/ci.yml`, changed browser scenarios.

1. Update navigation instructions and onboarding targets for Projects, Project settings, More/Appearance and export refresh behavior.
2. Add the short deterministic smoke to CI after Chromium installation. Keep existing unit/static/lint/build checks; leave heavyweight media suites behind explicit full checking rather than expanding every routine CI run.
3. Run the changed UI/project/export regression cases as their phases land. After the combined change, run unit tests, Svelte diagnostics, lint and build once, plus one complete sequential browser regression pass.
4. Resolve failures, rerunning affected checks. Record measured smoke/full times, covered features and any browser-specific limitations in the final implementation report.

Done when: all six approved requests are implemented; legacy projects still load; native export refresh protection is exercised; both themes and narrow layouts are reviewed; checks pass and their scope/timing is documented.

## Boundaries

- No project schema migration, media persistence, resumable/background export or temporary per-export settings in this change.
- Native refresh dialog wording and mobile termination remain browser limitations, as documented in the research.
- Completed-but-undownloaded output protection is deferred because download state is not currently tracked.
- No new testing framework is required for this iteration. Reconsider Playwright Test migration only if measured harness complexity or runtime justifies it.
