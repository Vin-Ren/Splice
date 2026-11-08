# Media transformations in Splice: research and implementation plan

Researched against the working tree on 2026-11-08. Option A is implemented in the working tree and covered by focused unit, browser, worker, playback, and export checks. This document retains the research and acceptance contract used to guide the implementation. Browser/library behavior below is supported by linked primary sources. Architecture choices and performance thresholds are recommendations; representative-device latency and sustained-memory benchmarks remain outstanding.

## 0.1.8 release checkpoint

Version 0.1.8 includes custom SVG controls, numeric transforms and presets, shared preview/export geometry, timeline images, custom canvas dimensions, and schema 5 persistence. Graphics and text remain the next milestone.

The final review fixes scale percentage conversion, frontmost selection through an overlapping selected hitbox, undo during pointer gestures, identity clicks consuming undo, image bitmap cleanup on project changes, and browser assertions that previously tested unresolved promises. Browser fixtures now match current transport controls, marker colors, waveform quantization, audio relinking, and export destination behavior. The full browser command includes transform, export-pipeline, slow-audio and marker-loop coverage; CI also runs the focused transform and export-pipeline checks.

Representative hardware, mobile/Safari/Firefox coverage, long-duration memory and latency measurements remain outside this automated Chromium checkpoint.

## Recommendation

Option A is now selected by the user. The [custom-controls implementation research](custom-transform-controls.md) specifies the geometry, pointer lifecycle, snapping, worker backpressure and source-code lessons from Moveable/Konva. Alternative options below remain background tradeoffs.

Latest scope clarification: implement media transforms first; text and graphics editing are a later milestone. The user expressed interest in graphics editing but explicitly prioritized transforms. Keep the transform/document model independent of the interaction library so future graphics can use the same geometry, history, timeline, and compositor contracts. Do not add Konva/Fabric solely in anticipation of that milestone.

Keep Svelte 5, Mediabunny, and the worker-owned Canvas 2D preview. Add a small, renderer-independent transform module, a custom SVG interaction overlay, and shared drawing logic used by preview and both export compositors. Use transient gesture state and commit one immutable document update per completed gesture.

Ship position, uniform/independent scale, arbitrary rotation, and reset for both video and image clips. Include numeric controls and keyboard nudging. Add explicit flip buttons cheaply if desired. Start with a fixed center pivot. Defer crop, skew, perspective, keyframes, editable pivots, and group transforms.

The costly work is integrating images, frame reuse, and export eligibility correctly. Affine matrix arithmetic itself is small. A renderer rewrite is not justified by this feature alone.

## 1. What the app actually does

| Area               | Current implementation                                                                                                                               | Consequence                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Framework          | `package.json`: Svelte 5.57.3; TypeScript; Vite; Mediabunny 1.46.0 in the lockfile                                                                   | No React state layer or new rendering framework needed.                                                             |
| Preview            | `src/components/Preview.svelte` transfers its canvas to `src/engine/worker.ts`                                                                       | Interaction belongs on the main thread; pixels stay in the worker.                                                  |
| Rendering          | Worker uses `VideoSampleSink`, `VideoSample.draw()`, and a contain rectangle                                                                         | Apply a matrix around the existing draw operation.                                                                  |
| Preview resolution | Worker caps the largest backing-store dimension at 1600                                                                                              | Preserve project dimensions separately from backing-store dimensions.                                               |
| Frame scheduling   | Worker has a dirty flag and serializes async renders                                                                                                 | Retain this; do not add an HTML-video callback loop.                                                                |
| Playback decode    | One active video gets a sequential reader with retained `shown` frame; overlapping videos use random-access `getSample()` and close frames afterward | Single-video frame reuse mostly exists. Paused multilayer transform editing needs bounded per-clip frame retention. |
| Images             | `App.svelte` loads image metadata and an object URL; `Preview.svelte` draws one HTML image overlay                                                   | Timeline images must join the worker compositor for correct mixed-layer transformations.                            |
| Stack order        | Worker and export paint largest track index first; track 0 is in front                                                                               | Hit testing must traverse in the opposite order.                                                                    |
| Selection          | `document.svelte.ts` has primary and multiple selected IDs; `getPreviewFrame()` returns one frontmost timeline clip                                  | Primary selection can drive handles, but `getPreviewFrame()` is insufficient for scene hit testing.                 |
| Clip schema        | `src/utils/helpers.ts` defines `Clip`; no spatial fields                                                                                             | Add an optional immutable transform with identity defaults.                                                         |
| Undo               | `dispatch()` supports `BEGIN`, non-history continuous edits, and specialized trim/marker transactions                                                | A single final transform commit is simpler than dispatching document mutations on every movement.                   |
| Preview messages   | `App.svelte` serializes the complete edit list to the worker                                                                                         | Keep committed state on this path; send compact transient transform messages during gestures.                       |
| Export snapshot    | `buildExportClips()` in `src/editor/exportController.svelte.ts` explicitly enumerates fields                                                         | Adding `Clip.transform` alone will not propagate it to export.                                                      |
| Export planning    | `src/engine/exportPlan.ts` selects copy, direct frames, or composite                                                                                 | Both copy and direct frames must reject nonidentity transforms.                                                     |
| Export pixels      | Native compositor in `nativeExport.ts`; software compositor in `Exporter.ts`                                                                         | Both need the same matrix and fitting semantics.                                                                    |
| Project size       | `projectDimensions()` derives dimensions from resolution, custom settings, and a base/first available asset                                          | Canonical project pixels are currently coupled to output settings. Decide coordinate semantics explicitly.          |
| Persistence        | Schema 4, localStorage, `.splice` JSON, metadata-only assets, media relinking                                                                        | Validation and migration must cover both storage and portable import.                                               |
| Shortcuts          | `src/editor/keyboard.ts` uses arrow keys for frame stepping                                                                                          | Nudge only when the transform surface is focused; respect handled events.                                           |

Two existing implementation details need adjustment as part of this feature:

- Worker and software export draw lists currently retain frames without their owning clip. Transform drawing requires `{ clip, sample/bitmap }`, especially when another clip fails to decode; array-position matching is unsafe.
- Portable project import currently overwrites the incoming schema with the current version before parsing. A versioned transform format needs actual version checking and migration instead.

## 2. Distinct implementation options

| Option                                         | Integration                                                                                            | Benefits                                                                                                    | Costs and limits                                                                                                     | Decision                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **A. Custom SVG overlay + existing Canvas 2D** | Pure geometry module; Svelte overlay; worker transform messages; shared export drawing                 | No new runtime dependency; exact control over history, coordinates, and styling; preserves current pipeline | Own rotated resize math, snapping, pointer lifecycle, and accessibility                                              | **Recommended for the requested scope.**                                             |
| **B. Moveable overlay + existing Canvas 2D**   | Attach Moveable to a transparent DOM proxy for the selected clip; adapt events to canonical transforms | Drag, scale, rotation, snapping, and gesture features already available                                     | Still need all image/export/cache work; reconcile CSS coordinates and library matrices; dependency and styling costs | Good if rich snapping, pinch gestures, or group controls are near-term requirements. |
| **C. Konva/Fabric scene graph**                | Introduce an object model and synchronize it with timeline clips and decoded media                     | Broad graphics editing/control systems                                                                      | Adds another scene model; ownership and worker integration work; export adapter still required                       | Consider if text, vector shapes, masks, and design tools become a core direction.    |
| **D. WebGL2 compositor + custom overlay**      | Replace the pixel backend; retain the same transform/interaction model                                 | Potential benefits for many simultaneous layers and GPU effects                                             | Texture uploads, resource lifecycle, color/alpha behavior, context loss, and parity testing                          | Future measured optimization; disproportionate for basic transforms.                 |

Options A and B share most of the engineering. A handle library does not solve frame ownership or export correctness. A CSS transform on the current output canvas would move the entire composition, so it cannot implement per-clip editing. A DOM/CSS media renderer would be a separate preview architecture with extra synchronization work.

Moveable's official documentation lists scale, rotate, snapping, pinch and group facilities, and the project provides a Svelte wrapper. Validate Svelte 5 compatibility in a small spike; documentation alone is not evidence that the current wrapper integrates cleanly with this app. If adopting it, use one proxy for the selected clip and translate its events into document values; never persist CSS transform strings. Measure the actual production bundle delta rather than quoting package unpacked size. [Moveable documentation](https://daybrush.com/moveable/release/latest/doc/), [Svelte wrapper](https://github.com/daybrush/moveable/blob/master/packages/svelte-moveable/README.md).

Konva's Transformer changes scale rather than source dimensions. That is a suitable data model, but introducing its scene graph solely for manipulation controls buys relatively little here. [Konva Transformer](https://konvajs.org/docs/select_and_transform/Basic_demo.html).

### Why this ranking fits Splice

The ranking favors delivering the requested transforms while preserving the decoding, worker rendering, timeline state, and export infrastructure already in place. It is an architectural assessment, not a measured comparison of bundle size, implementation time, or rendering throughput.

| Option                 | Reason for its ranking                                                                                                                                                                                                                                          | Evidence that would change the recommendation                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Custom SVG controls | The requested controls manipulate rectangular media using a small affine geometry model. A focused overlay can consume the same calculations as preview and export without introducing another scene model or a DOM-to-canvas library adapter.                  | Required interaction behavior expands enough that maintaining custom gestures costs more than integrating a library.                                                 |
| B. Moveable controls   | A strong alternative that keeps the renderer intact. Its existing interaction features become more valuable as pinch gestures, advanced snapping, and group manipulation enter scope. It still requires a DOM proxy and translation into canonical clip values. | A Svelte 5 integration spike demonstrates simpler implementation and satisfactory bundle, coordinate, cancellation, and history behavior for the agreed feature set. |
| C. Konva/Fabric        | Their wider object-editing capabilities exceed the immediate transform requirement. Synchronizing another scene representation with timeline clips and worker-owned media adds work.                                                                            | Text, vector shapes, editable paths, and other design tools become a substantial part of the roadmap.                                                                |
| D. WebGL2              | Changes the pixel backend while leaving interaction controls, document state, persistence, and export integration to implement. Basic transforms are already expressible in the existing Canvas backend.                                                        | Profiling isolates composition as the bottleneck after repeated decoding, frame reuse, and message/update overhead have been addressed.                              |

Option A has the lowest architectural overhead for the current scope; it may not have the lowest initial development effort. Rotated resizing, snapping, cancellation, and accessible controls require deliberate implementation and geometry tests. If advanced snapping, pinch interaction, and group transforms become committed near-term requirements, reassess B before implementing custom gesture handling.

Keeping Canvas also preserves existing worker execution, the preview resolution cap, and dirty-driven redraw scheduling. A GPU compositor would not automatically fix repeated decoding, worker message buildup, or excessive document updates. Measure these separately before choosing a renderer migration.

### Session handoff

Research and the option-ranking rationale are recorded in this document. The user requested these findings be retained after reviewing the recommendation. Current status: research and planning complete; application code unchanged. For implementation, start with the sequence and acceptance criteria below. Treat library adoption, fixed composition dimensions, and advanced gestures as alternatives or scope decisions rather than completed decisions.

## 3. Coordinate and data contract

### Recommended lightweight representation

Because output dimensions currently change with project render settings, store normalized center position and scale relative to the existing contain fit:

```ts
interface MediaTransform {
  x: number; // center as fraction of project width; default 0.5
  y: number; // center as fraction of project height; default 0.5
  scaleX: number; // multiplier on contain-fit size; default 1
  scaleY: number; // multiplier on contain-fit size; default 1
  rotation: number; // clockwise degrees; default 0
  flipX: boolean; // default false
  flipY: boolean; // default false
}
// Clip.transform?: Readonly<MediaTransform>
```

Missing transform means identity. Position may lie outside `[0,1]`; offscreen placement is valid. Inspector X/Y values can be displayed in project pixels (`x * W`, `y * H`). Display scale as a percentage of fitted size, with a label explaining that 100% means Fit. Do not describe this as native-pixel scale.

This slightly differs from the supplied research's native-source scale model. It preserves Splice's existing automatic fitting and keeps composition stable when choosing 720p versus 1080p with the same aspect ratio. Identity must reproduce existing contain rendering.

Changing aspect ratio intentionally reframes: centers retain their fractional placement and fitted sizes are recomputed. Relinking to a different-aspect source likewise recomputes fit. Make these behaviors explicit. Source-dependent project dimensions may still change when the base asset changes; normalized transforms avoid stale pixel positions but cannot guarantee identical framing across different aspect ratios.

Alternative for a more professional sequence model: introduce fixed persisted `compositionWidth/Height`, distinct from export resolution. Then use canonical composition-pixel positions, and map the composition into each export target. This offers stable guides and pixel nudges independent of export settings, but requires new project settings, migrations, and a policy for exporting to a different aspect ratio. Prefer this if sequence-format controls are already planned. Do not introduce native-pixel transforms without resolving that distinction.

### Matrix

Let source display dimensions be `sw, sh`, project dimensions `W, H`, and:

```text
f = min(W / sw, H / sh)
M = T(x W, y H) · R(rotation) · S(f scaleX signX, f scaleY signY)
    · T(-sw/2, -sh/2)
signX = flipX ? -1 : 1
signY = flipY ? -1 : 1
```

Points are column vectors; rightmost operation runs first. Screen coordinates have Y downward, so positive Canvas rotation appears clockwise.

Use a six-number affine representation with pure multiply, inverse, point, and bounds functions. This is easy to unit-test without a browser and structured-clone across workers. DOMMatrix is a valid browser implementation too; account for noninvertible matrices. [Canvas setTransform](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/setTransform), [DOMMatrix inverse](https://developer.mozilla.org/en-US/docs/Web/API/DOMMatrixReadOnly/inverse).

There are four relevant spaces, not just three: oriented source pixels, project coordinates, preview backing pixels, and CSS interaction pixels. The preview cap makes backing size different from project size; device pixel ratio does not belong in saved clip data.

For worker backing size `Bw,Bh`, use `B = S(Bw/W, Bh/H)`. For the visible output rectangle at CSS offset `left,top` and size `Vw,Vh`, use `V = T(left,top) · S(Vw/W,Vh/H)`. Rendering uses `B·M`; handles use `V·M`; hit testing uses `(V·M)^-1`.

Measure the actual output rectangle, excluding panel borders and any letterboxing. Observe layout changes, fullscreen, panel resizing, and viewport zoom. Keep handles in CSS-pixel coordinates rather than scaling their size with the SVG media group.

### Drawing integration

Add one shared draw wrapper accepting an oriented-media size and draw callback:

```ts
ctx.save();
ctx.setTransform(...multiply(backingMatrix, mediaMatrix));
drawOrientedSource(ctx, 0, 0, sw, sh);
ctx.restore();
```

For video, call the existing `sample.draw(ctx, 0, 0, sw, sh)` inside that wrapper. For images use `ctx.drawImage(bitmap, 0, 0, sw, sh)`. Clear the whole output with identity transform, opaque black background, and a known alpha/compositing mode before drawing the scene.

Use `VideoSample.displayWidth/displayHeight`, not coded dimensions. Installed Mediabunny 1.46.0's `sample.ts` confirms `draw()` composes its metadata rotation using save/translate/rotate/restore, preserving an outer user transform. Do not apply container rotation again. Current online docs can describe capabilities newer than the pinned package; verify metadata behavior against the installed source and fixtures. [VideoSample API](https://mediabunny.dev/api/VideoSample).

## 4. Interaction specification

Follow the established selection-box plus numeric-inspector pattern. Apple documents proportional corner resize, independent side resize, rotation, and overscan; Adobe documents monitor manipulation and Motion properties. These support the broad pattern; modifier choices below are Splice recommendations. [Final Cut Pro controls](https://support.apple.com/en-il/guide/final-cut-pro/verfc8a4713/mac), [Premiere Motion](https://helpx.adobe.com/ph_en/premiere/desktop/add-video-effects/commonly-used-effects/apply-motion-effect.html).

- Manipulation is available in PROGRAM/timeline mode for an online video/image clip active at the playhead. SOURCE mode shows raw media without clip controls. Selecting an inactive clip does not silently move the playhead; inspector editing remains available.
- Click selects the frontmost hit clip; drag its interior to move. Give handles priority over clip hit testing. Rectangular inverse-matrix hit tests are sufficient initially; do not read alpha pixels during movement. Select covered clips through the timeline. Transparent image areas therefore count as part of its rectangular selection.
- Four corner handles scale proportionally by default. Side handles change one axis when aspect lock is disabled. Inspector has a persistent aspect-lock control, so essential behavior does not depend on modifiers or a physical keyboard.
- Opposite corner/edge stays fixed while resizing. Alt/Option switches to scaling around center. Prevent crossing through zero; use explicit Flip buttons instead of accidental inversion.
- Rotation handle uses the center pivot. Shift snaps to 15-degree increments. Include numeric rotation and 90-degree buttons. Unwrap angle differences across ±180 degrees during a gesture to avoid jumps.
- Arrow keys nudge by one currently displayed project pixel, Shift by ten, while the transform surface has focus. Group held-key repeats as one edit. Elsewhere preserve timeline frame stepping. Global keyboard handler must return on `defaultPrevented`.
- Snap movement to project center and edges using a CSS-pixel threshold, initially 6 px with 9 px release hysteresis. Convert corrections to project coordinates. Use transformed corners/bounds, not unrotated dimensions. Start with movement snapping; scaling-to-guides is additional scope.
- Visible handles can be 8–10 CSS px with larger invisible hit regions; aim for at least 24 px targets and larger touch targets, accounting for overlap at tiny scales. Provide inspector fields, steppers, Center, Fit, Fill, and Reset as alternatives to dragging. [WCAG dragging and target-size guidance](https://www.w3.org/TR/wcag/).
- Fit centers, sets both scales to 1, clears rotation/flips. Fill does the same but sets both scales to `max(W/sw,H/sh)/min(W/sw,H/sh)`. These are one-shot presets rather than new persistent fitting modes. Reset equals Fit for v1.
- Output remains clipped to the project rectangle. Permit offscreen positions and let the selection outline extend into the surrounding panel space. Full overscan imagery and viewport pan/zoom are separate additions; provide Center/Reset recovery immediately.
- v1 edits only the primary selected clip, even if timeline multi-selection exists. State this in the inspector. Group transforms need a separate pivot/selection design.

### Resize math that avoids rotated-handle drift

At pointerdown save the full initial transform, oriented source dimensions, center `c0`, rotation `R`, fixed opposite source point `q`, and dragged source point `h`. Work from that snapshot throughout the gesture.

For each pointer in project space `p`, compute `d = R^-1(p - F)`, where `F = M0(q)` is the fixed opposite point. With source vectors measured relative to the source center, solve signed source-to-project scales from `d = S(h-q)`. For a uniform corner resize, project `d` onto the initial rotated-back diagonal: `k = dot(d,d0)/dot(d0,d0)` and multiply both initial scales by `k`. Clamp the scalar before recomputing position. For independent axes, solve each nonzero component separately. Then set the new center to `F - R S q`.

For side handles change only the selected axis. For center scaling hold the center fixed and use the center-to-handle vector instead. Handle flips through their signs; retain positive stored scale magnitudes. Tests must verify that the fixed point remains fixed after rotated resizing. Simple horizontal screen displacement divided by width is wrong once media is rotated.

## 5. Gesture state, undo, and worker protocol

Use local Svelte `$state` for a draft transform and a shared transient interaction store so the inspector and overlay agree. The document remains unchanged until commit.

1. On primary pointerdown, resolve clip ID, pause playback, capture pointer, record initial document revision and geometry, and create a gesture ID.
2. Pointermove computes from initial state plus total displacement. Update local handles immediately and coalesce worker updates to at most one per animation frame.
3. Send `preview_transform { gestureId, clipId, transform, revision }`. Worker overrides that clip's committed transform and marks the scene dirty. Keep only the newest pending state; use acknowledgments if slow-worker profiling shows message buildup.
4. On pointerup flush the final pointer position, then dispatch one `SET_TRANSFORM { clipId, transform }` action only if changed. This ordinary history action creates exactly one undo step; do not combine it with an extra `BEGIN` step.
5. Reconcile the final committed edit list and clear the override atomically in the worker. Do not clear first and briefly redraw the old document. A matching revision/commit message or clearing when the matching committed transform arrives prevents this flicker.
6. Escape, pointercancel, unexpected lost capture, clip deletion, project switch, resize invalidating the gesture geometry, or source replacement cancels and restores committed rendering. Undo/redo while a draft exists first cancels it. Do not resume playback automatically.

Export during a gesture should use committed state, or finish the gesture explicitly before opening export; choose the latter for less surprising behavior. Numeric inspector edits use the same pure transform helpers and one commit on change/blur/Enter. Keep partial text such as `-` local until valid. Reject NaN/Infinity and nonpositive scales. Use documented finite bounds for scale/position as product limits; never size intermediate canvases from transformed bounding boxes.

Pointer capture keeps events routed to the active element when the pointer leaves it. Apply `touch-action: none` to the manipulation surface rather than the whole application. [Pointer capture](https://developer.mozilla.org/en-US/docs/Web/API/Element/setPointerCapture).

## 6. Performance plan specific to Splice

**Reuse frames during spatial edits.** A transform-only update changes no source time. The single-video sequential reader already retains `shown`; do not close it or seek again. For overlapping media retain one current sample per active clip, keyed by clip ID, source generation, and source time/frame interval. Two clips can reference the same asset at different times, so asset ID alone is insufficient.

For paused transform editing, cache the required active frames and redraw them with new matrices. Invalidate on seek, trim/speed edit affecting source time, media replacement, or active-set change. Close samples on replacement, clip removal, source release, project switch, and shutdown. Bound retained frames by active scene size and a memory budget. Release inactive entries; do not grow a timeline-wide frame cache. Images use one reusable bitmap per needed source with explicit close/reload ownership.

**Preserve worker scheduling.** Snapshot time, clip list, and render revision before awaiting decodes. Pair every draw with its clip. If a newer seek/project/source revision arrives while decoding, discard stale results and render the latest scene. Transform-only changes can reuse decoded data with the latest matrix if source keys still match. Rendering should never combine transforms from one revision with stale source ownership from another.

**Avoid hot document work.** Main-thread pointer movement should not stringify the entire project, schedule saves, rebuild audio descriptors, or create history entries. Final immutable commit follows the existing edit-list update path. BuildAudioClips already enumerates audio-only fields; preserve its stable-value behavior so transforms do not restart audio.

**Keep preview resolution policy.** The 1600 cap is already a useful baseline. Do not allocate a huge canvas when a user scales media to 500%. Canvas clips to the output; draw directly into it. An adaptive CSS-size/DPR cap is optional after profiling, with a quality ceiling and stable resize policy.

**No new video callback mechanism.** `requestVideoFrameCallback()` is an HTMLVideoElement API. Splice explicitly decodes media through Mediabunny, so retain its dirty-driven worker loop. [API scope](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback). OffscreenCanvas already supplies the relevant 2D transform facilities. [Offscreen 2D context](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvasRenderingContext2D).

If multilayer playback remains slow, replace random-access decoding with bounded per-clip sequential readers in a subsequent optimization. That is more targeted than changing the compositor first. Profile decode and draw separately before deciding between this and WebGL2.

## 7. Images, export, and persistence

### Images

Extend worker source loading with image decoding via `createImageBitmap(file)` and a discriminated video/audio/image source type. Reuse the existing request-generation guards. Close stale bitmaps when asynchronous loads finish after replacement. App loading/relinking must send image media to the worker as well as maintaining metadata.

Remove the HTML image overlay for timeline mode once worker image rendering is active. Keep it for raw SOURCE image preview if useful. One worker scene must compose video and images in the same stack order, including transparent PNGs. Test an image between two video layers; the current single-overlay approach cannot represent that scene reliably.

### Export

- Add transform to `ExportClip`, explicitly include it in `buildExportClips()`, and preserve it through range trimming and sampled estimate clips.
- Clone and freeze nested transforms when capturing/preparing the export plan. Existing shallow clip freezes do not freeze a nested object. In-progress editing must never mutate a captured plan.
- Introduce `isIdentityTransform()` with missing-field defaults and canonicalization. Nonidentity transform means `video='composite'`; reject it in both packet-copy eligibility and `directSequence()`. Direct frames encode original samples without applying a canvas matrix.
- Identity-only projects retain existing fast paths. Transformed video still permits independent audio copy when eligible. Give the planner a clear reason such as “Spatial transforms require video composition.”
- Both `nativeExport.ts` and the software `Exporter.ts` compositor call the shared transform draw wrapper and retain clip identity in draw records. Native worker execution imports nativeExport, so the same implementation covers that adapter.
- Audit compatibility entry points and `FastConcat.ts` callers; reject transforms in any independently callable stream-copy path. Do not assume the new planner is the only public entry point.
- Export full output resolution, not the preview backing dimensions. Matrix semantics must match; lossy codecs and scaling mean byte-identical pixels are not a valid parity requirement.

Mediabunny's convenience conversion rotation is limited to quarter turns. Arbitrary editor angles belong in Canvas composition; changing only sample/container rotation is insufficient for repositioning and layered output. [Conversion options](https://mediabunny.dev/guide/converting-media-files).

### Persistence and migration

Recommend schema 5 with an explicit schema-4-to-5 migration in the shared project loader. Optional missing transforms normalize to identity. Update the pre-multiproject migration and portable `.splice` import/export paths; reject unknown future versions instead of forcibly stamping them current. Preserve offline asset metadata and normalized transforms until relink.

A smaller additive schema-4 change is technically possible but old Splice versions would accept projects and silently ignore transforms. A schema bump makes incompatibility visible; it does not require changing existing localStorage keys.

Validation must check the whole transform object, all finite numbers, positive bounded scales, boolean flips, and a bounded rotation representation. Normalize rotation on commit, retaining unwrapped angles only during interaction. Immutable split/duplicate/paste can share a readonly transform; every subsequent update replaces it. Explicitly test that siblings never change together. A separated audio clip does not render spatial properties; clear its transform or deliberately ignore it.

## 8. Implementation sequence and file map

Each step has a concrete completion condition. Ship the feature after preview and both export paths agree.

| Step                     | Files to change/add                                                                                                                                                     | Work                                                                                               | Completion condition                                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1. Contract and geometry | `src/utils/mediaTransform.ts` (new), `src/utils/helpers.ts`, `src/utils/mediaTransform.test.ts` (new)                                                                   | Types/defaults, normalize, identity, matrices/inverse/corners, move/resize/rotate/presets          | Pure tests cover identity fit, rotation, flips, output-size changes, inverse round trips, and fixed resize anchors.     |
| 2. Document and storage  | `src/state/document.svelte.ts`, `src/utils/projectValidation.ts` and tests                                                                                              | One immutable SET_TRANSFORM action; migration; portable import checks                              | Undo/redo and save/load/relink preserve transforms; malformed objects rejected; split/copy/paste independence verified. |
| 3. Shared compositor     | `src/engine/drawMedia.ts` (new), `src/engine/worker.ts`, `src/App.svelte`                                                                                               | Matrix wrapper, image sources, clip-associated draw records, paused frame reuse, revision handling | Numeric transform can position/scale/rotate video and images without repeated decode at fixed time.                     |
| 4. Export parity         | `src/engine/Exporter.ts`, `src/engine/nativeExport.ts`, `src/engine/exportPlan.ts`, `src/editor/exportController.svelte.ts`, relevant tests; audit `FastConcat.ts`      | Snapshot propagation/freeze; copy/direct eligibility; both draws                                   | Transformed export is composited; identity still qualifies for fast paths where previously eligible.                    |
| 5. Inspector             | `src/components/TransformProperties.svelte` (new), `src/components/Properties.svelte`                                                                                   | X/Y, linked/unlinked scale, rotation, presets/reset, optional flips                                | Precise edits and accessible non-drag controls work for images and video, including inactive selected clips.            |
| 6. Direct manipulation   | `src/components/TransformOverlay.svelte`, `src/editor/transformInteraction.svelte.ts` (new), `Preview.svelte`, `bridge.ts`, `ui.svelte.ts`, `keyboard.ts`, `global.css` | Pointer capture, draft protocol, hit testing, resize/rotation, focus-aware nudging, cancel/commit  | One gesture equals one undo; no-op/cancel equals zero; layout/fullscreen mapping correct.                               |
| 7. Polish and profiling  | Overlay/helpers, browser check scripts and fixture media                                                                                                                | Center/edge snapping, hysteresis, touch hit areas, performance instrumentation                     | Acceptance scenarios below pass on supported browsers and representative devices.                                       |

Step 4 may follow step 3 immediately before building gestures; numeric-only edits are a useful vertical slice for validating the entire saved/exported model first. Avoid polishing handles while export still drops the new property.

Relative effort: overlay choice A is medium UI work; B can reduce gesture work but adds adapter validation. Shared image/export/cache integration is medium-to-high work for either. A renderer migration is substantially larger. Calendar estimates require agreement on supported browser/device coverage and whether snapping/flips are part of the first release.

## 9. Acceptance and verification

Use unit tests for math/state/planning and browser fixtures for actual rendered output. Existing source-text smoke checks alone cannot establish visual parity.

**Correctness fixtures**

- Landscape and portrait media, odd source dimensions, container-rotation phone video, EXIF-oriented JPEG, transparent PNG, and mixed-resolution overlapping layers.
- Identity output is visually equivalent to existing contain behavior; user rotation does not double-apply phone metadata rotation.
- Move, proportional corner resize, independent side resize, rotation across angle wrap, center scaling, flipping if included, and recovery of an entirely offscreen clip.
- Preview cap, narrow/wide panels, fullscreen, browser zoom and DPR 1/2, and touch. Handles stay the same CSS size and align with visible output.
- Each drag creates one undo record; Escape/pointercancel/lost capture creates none; undo/redo, reset, split, duplicate, paste, export-range selection, save/reload/relink all preserve the intended state.
- Start a slow seek, then a transform/project switch/source replacement: stale work must not repaint the new scene.
- An image behind, between, and in front of video layers matches export order. Missing media cannot shift another clip's transform onto the wrong frame.
- Native export, native worker adapter, and forced software H.264 all honor the same transforms. Decode selected exported frames and compare known marker positions against expected project geometry with an explicit codec/scaling tolerance.
- Any nonidentity transform forces composition, including scale-only and rotation-only cases; reset restores eligibility subject to existing conditions. Audio copy eligibility remains independent.
- Nested transform is frozen/copied in an export snapshot and changes invalidate prepared-plan matching.

**Proposed performance gates, to measure rather than assume**

- During paused dragging at fixed time, decoder calls stop after active frames are available; subsequent movement only recomposites.
- No per-pointer project serialization, localStorage writes, audio restart, or history growth.
- At 60 Hz on a declared reference desktop, target main-thread interaction work below 4 ms p95 and pointer-to-present latency below about 33 ms p95. Capture input time, message handling, draw completion and presentation evidence; a worker acknowledgment alone is not proof of display presentation.
- Measure 1/2/4 layers at 1080p and 4K source resolution with the existing 1600 preview cap. Record decode, composition, queue delay and dropped preview updates separately. Target no material playback regression for the same scene when adding a static transform; avoid promising universal 60 fps.
- Repeated gestures/seeks/project switches do not cause monotonic retained-frame/bitmap growth. Count allocations/closes and observe memory over a sustained session; do not assert a universal byte cost for browser-owned decoded frames.

**Local smoke benchmark (2026-11-08)**

`pnpm test:transform:worker` generated a 320×180, 15 fps WebM in Chromium, warmed each paused scene, then measured six sequential transform redraws at 1, 2, and 4 active video layers. The worker reported median / p95 render durations of 0.3 / 0.5 ms, 0.5 / 1.6 ms, and 0.6 / 1.4 ms respectively. No additional `getSample()` calls occurred after warmup; the multilayer scenes reused cached samples on all 12 and 24 layer redraws. The one-layer reader path also made no additional sample calls. These are worker render timings from a headless local run, not pointer-to-display latency or a representative 1080p/4K device benchmark. The 4 ms and 33 ms targets above still need measurement on supported hardware.

Run `pnpm check`, `pnpm test`, and `pnpm build`, then the relevant existing editor/visual/export browser checks. Add targeted browser checks for the scenarios above. Full suite runs are appropriate before release, after targeted failures are resolved.

## Decision to carry into implementation

Deliver **transforms first, then text and graphics**. A remains the recommended first implementation; B remains an alternative rather than a selected dependency. Evaluate C when the graphics milestone has concrete requirements, including whether its controls should replace or reuse the initial interaction layer. Avoid maintaining two competing transform systems.

Choose **A: custom SVG controls + existing worker Canvas**, normalized placement over the current contain fit, fixed center pivot, transient draft messages, and one document commit per gesture. Include timeline images and export correctness in the initial feature. Add snapping after the complete preview-to-export slice works.

Choose **B** if a small Svelte 5 spike demonstrates that Moveable meaningfully saves the desired pinch/group/snapping work. Keep the same canonical model and compositor either way. Choose a fixed composition-pixel model instead of normalized storage if decoupling sequence format from export resolution is part of this work. Reserve GPU migration for measurements showing a compositing bottleneck after frame reuse and decode access have been addressed.

For the later graphics milestone, preserve one canonical document and define timeline duration and stacking for generated graphics. Graphics must enter the actual compositor so they can appear between video tracks and export correctly; a permanently topmost preview overlay is insufficient. Prototype video plus editable text with shared controls, undo, arbitrary layer order, font readiness, and export parity before adopting a graphics scene graph broadly. Cached graphics bitmaps versus direct worker drawing remains an implementation tradeoff to evaluate then.

The browser primitive check is `pnpm test:graphics:feasibility` (`scripts/check-graphics-feasibility.mjs`). It checks transformed Canvas text and shapes, bitmap handoff, fallback-font readiness, and layer compositing. It passed in Chromium on 2026-11-09. By itself, this check does not prove timeline integration, worker font loading, or export parity.

An isolated interaction prototype is available at `/graphics-prototype.html` while running the Vite dev server. It demonstrates editable text and a shape on ordered timeline rows, pointer movement, numeric transforms, undo/redo, and PNG output from the same Canvas draw function. `pnpm test:graphics:prototype` passed in Chromium on 2026-11-09, covering text edits, timeline selection, undo/redo, shape insertion, and preview/export pixel parity (0 differing pixels, excluding the selection outline). It is a UI spike with a fixture backdrop, not a production timeline or the editor's worker/export pipeline; persistence, real media interleaving, font asset loading, and application history integration still need an in-app prototype.
