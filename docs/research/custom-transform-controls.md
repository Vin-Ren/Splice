# Option A: custom transform controls for Splice

Research follow-up, 2026-11-08. The user selected option A, with media transforms before text/graphics. The implementation now lives in `src/utils/mediaTransform.ts`, `src/utils/transformGesture.ts`, `src/utils/transformSnap.ts`, `src/components/TransformOverlay.svelte`, and the existing document, preview worker, inspector, and export paths. The [overall integration plan](media-transformations-plan.md) records the storage, image, and export contract. Performance targets below remain design expectations; no representative-device benchmark has been recorded.

## Recommended implementation

Build a small pure TypeScript geometry engine, a Svelte gesture controller, and a CSS-pixel SVG overlay. Keep decoding and final pixel composition in the existing worker. Store only completed edits in the document. Reuse these same geometry functions for the inspector, worker rendering, export, and future graphics.

Study Moveable's algorithms and edge cases without adopting its CSS parsing, arbitrary DOM hierarchy handling, 3D transforms, or framework adapters. Splice knows its coordinate spaces and owns its transforms, so it can use a much narrower implementation.

## 1. Source findings and what to adopt

The sources below are upstream branch snapshots fetched through web tooling, not an installed or commit-pinned dependency. Recheck and pin any source before copying code. Some resize source URLs could not be fetched; no claims here depend on having inspected those unavailable files.

| Inspected source                                                     | Finding                                                                                                                                 | Splice design                                                                                                    |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Moveable `GestoUtils.ts`, `setDragStart` and `calculatePointerDist`  | Saves starting transforms/inverses and maps pointer displacement between coordinate spaces.                                             | Capture geometry at gesture start; compute movement in project coordinates. Avoid reading CSS transform strings. |
| Same file, `getTranslateDist`                                        | Compensates translation using the difference between a saved fixed point and its newly transformed position.                            | After changing scale, solve the center position so the opposite corner stays fixed.                              |
| Moveable `Rotatable.tsx`, `setRotateStartInfo` and `getAbsoluteDist` | Records the origin/start angle and tracks full turns across wrap boundaries.                                                            | Keep an unwrapped gesture angle; normalize only the final persisted rotation.                                    |
| Moveable `snappable/snap.ts`, `checkSnap`                            | Filters candidates by threshold and ranks them by distance, separately by axis.                                                         | Use a pure nearest-guide calculation, then apply a correction and draw guides.                                   |
| Moveable `Snappable.tsx`                                             | Separates guideline preparation, geometry checks, and guide rendering.                                                                  | Cache canvas guides, evaluate snapping independently of SVG rendering.                                           |
| Konva `Transformer.ts`                                               | Tracks the initiating pointer and handle grab offset; rejects singular sizes and suppresses redundant update fan-out during transforms. | Preserve grab offset, ignore other pointers, clamp scale, and batch draft updates.                               |

Primary source links: [Moveable geometry](https://raw.githubusercontent.com/daybrush/moveable/master/packages/react-moveable/src/gesto/GestoUtils.ts), [rotation](https://raw.githubusercontent.com/daybrush/moveable/master/packages/react-moveable/src/ables/Rotatable.tsx), [snap solver](https://raw.githubusercontent.com/daybrush/moveable/master/packages/react-moveable/src/ables/snappable/snap.ts), [snap orchestration](https://raw.githubusercontent.com/daybrush/moveable/master/packages/react-moveable/src/ables/Snappable.tsx), [Konva Transformer](https://raw.githubusercontent.com/konvajs/konva/master/src/shapes/Transformer.ts).

These findings support the structure, not every product choice below. In particular, 6/9 px snap hysteresis, gesture thresholds, the fixed center pivot, and commit-on-release are proposed Splice behavior. Moveable's full-turn tracking does not imply its exact implementation must be copied.

Moveable is MIT-licensed. Prefer independently written algorithms adapted to this specification. If code is copied or substantially adapted, retain the applicable copyright and license notice and record the exact upstream revision. [Moveable license](https://raw.githubusercontent.com/daybrush/moveable/master/LICENSE).

## 2. Module boundaries

| Module                                  | Responsibility                                                                       | Must not own                        |
| --------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------- |
| `utils/mediaTransform.ts`               | Transform defaults, affine operations, points, inverse hit tests, corners and bounds | DOM, Svelte, media handles          |
| `utils/transformGesture.ts`             | Pure move/resize/rotation solvers using a captured snapshot                          | History, worker messages            |
| `utils/transformSnap.ts`                | Snap candidates, corrections, hysteresis state                                       | SVG elements                        |
| `editor/transformInteraction.svelte.ts` | Pointer lifecycle, draft state, commit/cancel, keyboard sessions, scheduling         | Decoding or pixel drawing           |
| `components/TransformOverlay.svelte`    | SVG outline, guides, handles, focus and input forwarding                             | Independent copies of clip geometry |
| `components/TransformProperties.svelte` | Numeric input drafts, aspect lock, presets                                           | Separate transform mathematics      |
| `engine/drawMedia.ts`                   | Apply evaluated matrices around oriented video/image drawing                         | Gesture state or selection          |
| Preview worker                          | Frame ownership/cache, draft overrides, revision handling, composition               | Undo history                        |

A single `TransformTarget` adapter should expose ID, oriented local bounds, evaluated transform and editability. Initially it resolves video/image clips. Future graphics can supply local bounds and content through the same contract; text wrapping and path editing remain separate operations.

## 3. Coordinate contract and SVG layout

Keep the normalized position / contain-relative scale contract in the overall plan. Let `M` map oriented source coordinates into project coordinates. Keep two independent mappings:

- `B`: project to worker backing pixels, including the existing 1600-dimension cap.
- `V`: project to visible CSS pixels, including the actual output rectangle and future viewport pan/zoom.

Worker draws with `B M`. Overlay corners use `V M`. Pointer hit tests use `(V M)^-1`. Pointer interaction uses `clientX/clientY`, so include the overlay element's viewport offset once, consistently.

The SVG covers the editing surface. Give it a viewBox matching that surface's CSS width/height. Calculate outline points and handle centers in CSS pixels. Do not put fixed-size handles inside a scaled media group. Render eight small visual handles, a rotation handle with a short connector, and larger transparent hit regions. Use a non-scaling outline if any SVG transforms are introduced.

Do not add a new canvas for selection controls. Do not put the final composite canvas under a CSS clip transform: that would transform the entire scene. Clip output pixels at the project frame, while allowing the selection outline into available surrounding space.

Measure the output rectangle rather than the whole preview panel. Use ResizeObserver for size changes, plus relevant fullscreen/scroll/position changes; ResizeObserver alone does not detect every position change. Cache mapping for the gesture. For v1 cancel the gesture if layout changes invalidate that mapping; later rebasing can preserve continuity. Avoid a layout read after each pointer-driven style write. [ResizeObserver](https://developer.mozilla.org/en-US/docs/Web/API/ResizeObserver).

At very small on-screen sizes, hit regions overlap. Give an active handle priority, resolve other overlaps deterministically by proximity, and hide side handles when necessary. Keep inspector controls available. Rotate resize cursors with the handle's project orientation, quantized to the standard cursor directions.

## 4. Gesture lifecycle

Use a state machine: `idle → pending → dragging → committing → idle`; cancellation returns to idle without a document edit.

On primary pointerdown, resolve the target, capture the pointer on a stable overlay element, record the pointer ID, clip/source/project generation, playhead, initial transform, viewport mapping, pointer position and grabbed-handle offset. Pause playback. Handle multi-selection by editing only the primary clip in v1, as stated in the inspector.

A proposed 3 CSS-pixel movement threshold separates selection clicks from movement. Once it is crossed, use total displacement from pointerdown rather than dropping the threshold distance. Selection can change without creating a transform undo entry.

Only the initiating pointer moves or ends the gesture. For v1 ignore additional contacts; do not silently start pinch behavior. Apply `touch-action: none` on the manipulation surface, not the page. Pointer capture handles movement outside the element. Handle pointercancel, unexpected lostpointercapture, Escape, window blur, teardown and project/source changes. Mark a normal release as finishing before releasing capture so its lost-capture event does not cancel a committed edit. [Pointer Events](https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events).

Pointer events save the latest input; one requestAnimationFrame evaluates geometry, updates the SVG draft, and requests a worker redraw. On pointerup synchronously evaluate the final pointer position before committing, even if the queued animation callback has not run. Cancel any obsolete scheduled callback.

Keep raw transform values unrounded during interaction. Inspector formatting must not round the actual draft. On completion validate/canonicalize and compare against the starting state with defined tolerances; no change means no history entry. Commit one `SET_TRANSFORM` action, without a separate `BEGIN` action.

Keyboard nudging uses the same draft/commit path, groups a held key into one edit, and commits on keyup or focus loss. Use arrows only while the surface is focused. Escape cancels a draft before global editor shortcuts act. Numeric text fields retain incomplete input locally and commit valid values through the same action.

`getCoalescedEvents()` is optional. For move/resize, the newest position is normally sufficient. For rotation, processing available intermediate samples can improve turn tracking for very large angular jumps; feature-detect and retain a normal pointer-event path. Do not make this API a requirement. [Coalesced pointer events](https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent/getCoalescedEvents).

## 5. Geometry specification

### Movement

Map initial and current pointer positions into project coordinates; add their difference to the initial project center. Preserve the grab offset so clicking near a corner does not center the media under the pointer. Compute every draft from the original gesture snapshot, avoiding incremental rounding drift.

### Resizing rotated media

Use oriented source points measured relative to the source center. Let `h` be the dragged handle point, `q` the opposite point, `R` the initial rotation, and `S0` the initial signed source-to-project scale, including fit and optional flips. Save:

```text
F = c0 + R S0 q                 fixed project point
H0 = c0 + R S0 h                initial handle center
g = initialPointer - H0         handle grab offset
H = currentPointer - g          intended handle center
d = inverse(R) (H - F)
v = S0 (h - q)
```

Uniform corner scaling uses `k = dot(d,v) / dot(v,v)` and `S1 = k S0`. This projects onto the permitted diagonal rather than letting off-diagonal pointer movement distort aspect ratio. Clamp `k` before recomputing the center. Independent corner scaling solves `S1.x = d.x/(h.x-q.x)` and equivalently for Y. Side handles solve only their selected nonzero component and preserve the other scale.

Then set `c1 = F - R S1 q`. The invariant is that the transformed opposite point remains at `F`. Aspect-locked side handles are hidden in v1, avoiding ambiguous growth along the other axis. Alt/Option center scaling uses `q=0` and fixed `F=c0`.

Store positive scale magnitudes and explicit flip flags if flipping is included. Reject singular scales and prevent pointer-driven crossing through zero. Do not reuse the full inverse scaled media matrix as if it were only inverse rotation: doing so can apply scale twice. All calculations here occur after mapping the pointer into project space.

If a modifier changes the constraint or pivot during an active resize, rebase the snapshot to the current draft and pointer before continuing. This avoids the object jumping between center-based and opposite-corner scaling. It is acceptable to freeze modifiers at pointerdown for an initial spike, but final behavior must be explicit and tested.

### Rotation

Measure `atan2(pointerY-centerY, pointerX-centerX)` in project space. Accumulate angular deltas normalized into `(-π,π]` between samples, then add them to initial rotation. Keep that result unwrapped while dragging. Shift optionally rounds the result to 15-degree increments; release returns to the unsnapped angular path. Ignore samples too close to the pivot, where angles become unstable. Avoid a hard requirement that users can trace arbitrarily many full turns between two input samples.

### Snapping

Start with movement against project left/center/right and top/center/bottom. Use transformed bounds plus the object center. For rotated clips, clearly treat bounds-edge snapping as bounding-box alignment, not coincidence between a rotated edge and a vertical/horizontal guide.

Solve X/Y independently using the nearest qualifying correction. Threshold is 6 CSS px, released beyond 9 CSS px; convert through the viewport scale. Keep a deterministic tie order and prefer the previously active candidate when distances tie. Cache project guides; add object-to-object guides later. After snapping, pass the corrected center through the same draft/render path. Avoid huge temporary guide arrays during each move.

Keep rotation snapping separate from positional snapping. Defer resize-to-guide snapping until the fixed-point resize solver is validated: snapping width/height independently can violate aspect lock or move the anchor.

## 6. Worker scheduling and decoded-frame reuse

Main-thread pointer coalescing is necessary but does not bound worker message queues when rendering is slow. Use one outstanding draft update plus one replaceable pending draft. Acknowledge consumed updates with a sequence number; dispatch only the newest pending update. Acknowledgment means consumed/rendered commands, not proven physical screen presentation.

Messages identify project generation, gesture ID, clip ID, document revision, sequence and full draft transform. Drop stale generations and sequences. Completion carries the final transform/sequence and must not be overtaken by another queued draft. Process it through the same ordered channel. Keep the final override until the matching committed document revision arrives, then clear it atomically. Cancellation invalidates the gesture and restores committed rendering.

Snapshot scene/time/source identity before asynchronous decoding. During transform-only changes, reuse decoded data and apply the latest transform if source keys remain valid. During a seek or source/project change, discard obsolete decode results. Pair samples with clip IDs, not array indexes.

Splice already retains a shown frame in its single-video sequential reader. Preserve it. Its multilayer path currently closes all frames after each draw; retain one current frame per active clip for paused gestures, keyed by source generation and source time/frame interval. Same asset at different times needs separate cache entries. Release on replacement/seek/active-set change and bound retention. During a paused transform, source time stays fixed and decoder calls should stop once the scene frames are available.

For v1 recomposite the cached scene on transform updates. Do not add per-layer full-frame buffers or snapshot the entire composition on every move. Those optimizations consume memory and complicate ordering. Profile before introducing them.

Do not make SVG handle updates wait for worker completion. Under load this permits brief outline/media lag; bounded latest-state delivery and frame reuse reduce it. Measure that lag. If it remains visible, address the draw bottleneck rather than intentionally slowing input feedback.

## 7. Implementation and proof sequence

1. Write the pure geometry functions and invariant tests. Test portrait/landscape media at 0, 30, 90, 179 and negative angles, nonuniform initial scales, tiny valid scales, grabs away from handle centers and optional flips. Verify inverse round trips, fixed-point preservation and unchanged project values when the preview resizes.
2. Implement transform state, migration and numeric inspector. Prove preview/native/software-export parity before gesture polish; include images in the worker compositor.
3. Build the SVG overlay and a pure gesture controller. Verify selection versus drag threshold, final pointer flush, one undo entry, cancellation and keyboard focus conflicts.
4. Add draft worker messages, revisions, frame retention and deterministic release. Inject slow decodes and rapid updates to prove bounded queueing and stale-result rejection.
5. Add movement/rotation snapping, modifier rebasing and touch hit regions. Browser tests must assert actual output geometry, not just SVG movement.
6. Benchmark representative paused and playing 1/2/4-layer scenes. Record main-thread handler/update time, worker queue delay, decode count, composition time, frame/bitmap lifetime and outline/media lag. Use the new export timing log for export-stage diagnostics; it does not measure interactive preview latency or completed GPU work.

The initial implementation should remain independent of Moveable/Konva packages. Compare production bundle size against the baseline after building rather than setting an unsupported kilobyte estimate. The intended performance win is bounded work and frame reuse; custom SVG alone does not guarantee it.

## 8. Ready-to-implement decisions

- Option A is selected. Do not install Moveable, Konva or Fabric for this milestone.
- One selected video/image clip; center pivot; move, proportional corner scale, independent sides when unlocked, rotation, inspector, reset and undo.
- Shared geometry and immutable canonical state; SVG is only interaction/presentation.
- Final document commit per gesture, transient latest-state worker overrides, bounded decoded-frame reuse.
- Movement snapping first; advanced groups, pinch, skew, editable pivots and graphics tools later.
- Preserve the image/export/schema integration requirements in the overall plan. They are acceptance requirements, not optional follow-up polish.
