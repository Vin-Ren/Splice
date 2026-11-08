<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { RotateCw } from '@lucide/svelte';
  import { dispatch } from '../state/document.svelte.js';
  import { ui } from '../state/ui.svelte.js';
  import type { Clip } from '../utils/helpers.js';
  import { IDENTITY_TRANSFORM, canonicalMediaTransform } from '../utils/mediaTransform.js';
  import { engineSend, getEditRevision, getSourceRevision, getWorker } from '../engine/bridge.js';
  import {
    snapBoundsNormalized,
    snapResizeTransform,
    type SnapAlignment
  } from '../utils/transformSnap.js';
  import { createLatestQueue } from '../utils/latestQueue.js';
  import { accumulateRotation, solveResizeTransform } from '../utils/transformGesture.js';

  let {
    clip,
    selectAtPointer,
    sourceWidth,
    sourceHeight,
    target,
    projectWidth,
    projectHeight
  }: {
    clip: Clip;
    selectAtPointer: (e: PointerEvent) => string | undefined;
    sourceWidth: number;
    sourceHeight: number;
    target: HTMLCanvasElement;
    projectWidth: number;
    projectHeight: number;
  } = $props();
  const t = $derived({ ...IDENTITY_TRANSFORM, ...clip.transform });
  let draft = $state({ ...IDENTITY_TRANSFORM });
  let active = $state(false);
  let hoveringHandle = $state(false);
  let mode: 'move' | 'scale' | 'scaleX' | 'scaleY' | 'rotate' = 'move';
  let resizeFixed = { x: 0, y: 0 };
  let resizeOpposite = { x: 0, y: 0 };
  let resizeVector = { x: 1, y: 1 };
  let grabOffset = { x: 0, y: 0 };
  let pointer = 0;
  let startX = 0,
    startY = 0,
    lastAngle = 0,
    rotationDelta = 0;
  let initial = { ...IDENTITY_TRANSFORM };
  let root: SVGSVGElement;
  let captureTarget: SVGElement | null = null;
  let initialRect = { left: 0, top: 0, width: 0, height: 0 };
  let surface = $state({ width: 760, height: 430 });
  let gestureId = '';
  let gestureClipId = '';
  let sequence = 0;
  let finishAfterAck = false;
  let sceneRevision = 0;
  let sourceRevision = 0;
  let gesturePlayhead = 0;
  let nudgeKey = $state('');
  let pointerFrame = 0;
  let queuedPointer: PointerEvent | null = null;
  let gestureMoved = false;
  const updateQueue = createLatestQueue((value: typeof draft) => {
    sequence++;
    engineSend({
      type: 'transform_draft',
      gestureId,
      seq: sequence,
      revision: sceneRevision,
      clipId: gestureClipId,
      transform: value
    });
  });
  let snapX = $state<SnapAlignment | null>(null);
  let snapY = $state<SnapAlignment | null>(null);
  const rotateCursor =
    'url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2724%27 height=%2724%27 viewBox=%270 0 24 24%27%3E%3Cpath d=%27M19 8a7 7 0 0 0-12-3L5 7m0-4v4h4M5 16a7 7 0 0 0 12 3l2-2m0 4v-4h-4%27 fill=%27none%27 stroke=%27%23000%27 stroke-width=%272%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E") 12 12, alias';
  function sendDraft(value: typeof draft) {
    if (!gestureId || !getWorker()) return;
    // `$state` objects are Proxies and cannot be structured-cloned by Worker.postMessage.
    // Snapshot primitives before crossing the worker boundary.
    updateQueue.push({
      x: value.x,
      y: value.y,
      scaleX: value.scaleX,
      scaleY: value.scaleY,
      rotation: value.rotation,
      flipX: value.flipX,
      flipY: value.flipY
    });
  }
  function onAck(e: MessageEvent) {
    if (e.data?.type !== 'transform_draft_ack' || e.data.gestureId !== gestureId) return;
    updateQueue.acknowledge();
    if (finishAfterAck && !updateQueue.busy) commitGesture();
  }
  function commitGesture() {
    if (
      getEditRevision() !== sceneRevision ||
      getSourceRevision() !== sourceRevision ||
      Math.abs(ui.playhead - gesturePlayhead) > 1e-9
    ) {
      cancelGesture();
      return;
    }
    finishAfterAck = false;
    active = false;
    if (
      JSON.stringify(canonicalMediaTransform(initial)) !==
      JSON.stringify(canonicalMediaTransform(draft))
    )
      dispatch({ type: 'SET_TRANSFORM', clipId: gestureClipId, transform: draft });
    dispatch({ type: 'COMMIT_TRANSFORM' });
    getWorker()?.removeEventListener('message', onAck);
  }
  const box = $derived.by(() => {
    const sw = sourceWidth > 0 ? sourceWidth : 16;
    const sh = sourceHeight > 0 ? sourceHeight : 9;
    const fit = Math.min(surface.width / sw, surface.height / sh);
    const scaleX = active ? draft.scaleX : t.scaleX;
    const scaleY = active ? draft.scaleY : t.scaleY;
    const cx = (active ? draft.x : t.x) * surface.width;
    const cy = (active ? draft.y : t.y) * surface.height;
    const w = sw * fit * scaleX;
    const h = sh * fit * scaleY;
    const theta = ((active ? draft.rotation : t.rotation) * Math.PI) / 180;
    const halfX = (Math.abs(Math.cos(theta)) * w + Math.abs(Math.sin(theta)) * h) / 2;
    const halfY = (Math.abs(Math.sin(theta)) * w + Math.abs(Math.cos(theta)) * h) / 2;
    return {
      cx,
      cy,
      w,
      h,
      r: active ? draft.rotation : t.rotation,
      offscreen:
        cx + halfX < 0 ||
        cx - halfX > surface.width ||
        cy + halfY < 0 ||
        cy - halfY > surface.height
    };
  });
  function point(e: PointerEvent) {
    const r = root.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * surface.width,
      y: ((e.clientY - r.top) / r.height) * surface.height
    };
  }
  function rotatePoint(p: { x: number; y: number }, angle: number) {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    return { x: c * p.x - s * p.y, y: s * p.x + c * p.y };
  }
  function cursorForAngle(degrees: number) {
    const octant = ((Math.round(degrees / 45) % 4) + 4) % 4;
    return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][octant];
  }
  function begin(e: PointerEvent, action: typeof mode, sx = 1, sy = 1) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    root.focus({ preventScroll: true });
    const p = point(e);
    pointer = e.pointerId;
    mode = action;
    ui.playing = false;
    initial = { ...t };
    draft = { ...t };
    gestureId = `${clip.id}-${Date.now()}-${Math.random()}`;
    gestureClipId = clip.id;
    sceneRevision = getEditRevision();
    sourceRevision = getSourceRevision();
    gesturePlayhead = ui.playhead;
    sequence = 0;
    updateQueue.reset();
    finishAfterAck = false;
    snapX = null;
    snapY = null;
    dispatch({ type: 'BEGIN_TRANSFORM', clipId: clip.id });
    getWorker()?.addEventListener('message', onAck);
    startX = p.x;
    startY = p.y;
    gestureMoved = false;
    const dx = p.x - t.x * surface.width;
    const dy = p.y - t.y * surface.height;
    lastAngle = Math.atan2(dy, dx);
    rotationDelta = 0;
    if (action === 'scale' || action === 'scaleX' || action === 'scaleY') {
      const angle = (t.rotation * Math.PI) / 180;
      const h = {
        x: action === 'scaleY' ? 0 : (sx * box.w) / 2,
        y: action === 'scaleX' ? 0 : (sy * box.h) / 2
      };
      const q = e.altKey
        ? { x: 0, y: 0 }
        : action === 'scale'
          ? { x: -h.x, y: -h.y }
          : action === 'scaleX'
            ? { x: -h.x, y: 0 }
            : { x: 0, y: -h.y };
      const c = { x: t.x * surface.width, y: t.y * surface.height };
      resizeFixed = { x: c.x + rotatePoint(q, angle).x, y: c.y + rotatePoint(q, angle).y };
      resizeOpposite = q;
      resizeVector = { x: h.x - q.x, y: h.y - q.y };
      const handle = { x: c.x + rotatePoint(h, angle).x, y: c.y + rotatePoint(h, angle).y };
      grabOffset = { x: p.x - handle.x, y: p.y - handle.y };
    }
    active = true;
    const initialBounds = root.getBoundingClientRect();
    initialRect = {
      left: initialBounds.left,
      top: initialBounds.top,
      width: initialBounds.width,
      height: initialBounds.height
    };
    captureTarget = e.currentTarget as SVGElement;
    captureTarget.setPointerCapture(e.pointerId);
  }
  function applyMove(e: PointerEvent) {
    if (!active || e.pointerId !== pointer) return;
    if (
      getEditRevision() !== sceneRevision ||
      getSourceRevision() !== sourceRevision ||
      Math.abs(ui.playhead - gesturePlayhead) > 1e-9
    ) {
      cancelGesture();
      return;
    }
    const p = point(e);
    if (!gestureMoved) {
      if (Math.hypot(p.x - startX, p.y - startY) < 3) return;
      gestureMoved = true;
    }
    if (mode === 'move') {
      let x = initial.x + (p.x - startX) / surface.width,
        y = initial.y + (p.y - startY) / surface.height;
      const rect = root.getBoundingClientRect();
      const theta = (initial.rotation * Math.PI) / 180;
      const halfX =
        (Math.abs(Math.cos(theta)) * box.w + Math.abs(Math.sin(theta)) * box.h) /
        (2 * surface.width);
      const halfY =
        (Math.abs(Math.sin(theta)) * box.w + Math.abs(Math.cos(theta)) * box.h) /
        (2 * surface.height);
      const sx = snapBoundsNormalized(x, halfX, rect.width, snapX),
        sy = snapBoundsNormalized(y, halfY, rect.height, snapY);
      x = sx.value;
      y = sy.value;
      snapX = sx.alignment;
      snapY = sy.alignment;
      draft = { ...initial, x, y };
    } else if (mode === 'scale') {
      draft = solveResizeTransform({
        initial,
        pointer: p,
        grabOffset,
        fixed: resizeFixed,
        opposite: resizeOpposite,
        vector: resizeVector,
        axis: 'corner',
        projectWidth: surface.width,
        projectHeight: surface.height
      });
    } else if (mode === 'scaleX') {
      draft = solveResizeTransform({
        initial,
        pointer: p,
        grabOffset,
        fixed: resizeFixed,
        opposite: resizeOpposite,
        vector: resizeVector,
        axis: 'x',
        projectWidth: surface.width,
        projectHeight: surface.height
      });
    } else if (mode === 'scaleY') {
      draft = solveResizeTransform({
        initial,
        pointer: p,
        grabOffset,
        fixed: resizeFixed,
        opposite: resizeOpposite,
        vector: resizeVector,
        axis: 'y',
        projectWidth: surface.width,
        projectHeight: surface.height
      });
    } else {
      const dx = p.x - initial.x * surface.width;
      const dy = p.y - initial.y * surface.height;
      if (Math.hypot(dx, dy) < 12) return;
      const angle = Math.atan2(dy, dx);
      rotationDelta = accumulateRotation(lastAngle, angle, rotationDelta);
      lastAngle = angle;
      let rotation = initial.rotation + (rotationDelta * 180) / Math.PI;
      if (e.shiftKey) rotation = Math.round(rotation / 15) * 15;
      draft = { ...initial, rotation };
    }
    if (mode === 'scale' || mode === 'scaleX' || mode === 'scaleY') {
      const fit = Math.min(surface.width / sourceWidth, surface.height / sourceHeight);
      const snapped = snapResizeTransform({
        transform: draft,
        initial,
        fixed: resizeFixed,
        opposite: resizeOpposite,
        axis: mode === 'scale' ? 'corner' : mode === 'scaleX' ? 'x' : 'y',
        fitWidth: sourceWidth * fit,
        fitHeight: sourceHeight * fit,
        width: surface.width,
        height: surface.height,
        previousX: snapX,
        previousY: snapY
      });
      draft = snapped.transform;
      snapX = snapped.snapX;
      snapY = snapped.snapY;
    }
    sendDraft(draft);
  }
  function move(e: PointerEvent) {
    if (!active || e.pointerId !== pointer) return;
    queuedPointer = e;
    if (pointerFrame) return;
    pointerFrame = requestAnimationFrame(() => {
      pointerFrame = 0;
      const latest = queuedPointer;
      queuedPointer = null;
      if (latest) applyMove(latest);
    });
  }
  function finish(e: PointerEvent) {
    if (!active || e.pointerId !== pointer) return;
    if (e.type === 'pointerup') {
      if (pointerFrame) cancelAnimationFrame(pointerFrame);
      pointerFrame = 0;
      queuedPointer = null;
      applyMove(e);
      if (!active) return;
      finishAfterAck = true;
      if (!updateQueue.busy) commitGesture();
      captureTarget = null;
    } else {
      cancelGesture();
    }
  }
  function cancelGesture() {
    if (!active) return;
    active = false;
    finishAfterAck = false;
    nudgeKey = '';
    if (pointerFrame) cancelAnimationFrame(pointerFrame);
    pointerFrame = 0;
    queuedPointer = null;
    if (captureTarget?.hasPointerCapture(pointer)) captureTarget.releasePointerCapture(pointer);
    captureTarget = null;
    engineSend({ type: 'cancel_transform_draft', gestureId });
    updateQueue.reset();
    dispatch({ type: 'CANCEL_TRANSFORM' });
    getWorker()?.removeEventListener('message', onAck);
  }
  function lostCapture() {
    if (active && !finishAfterAck) cancelGesture();
  }
  function keydown(e: KeyboardEvent) {
    if (active && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelGesture();
      return;
    }
    if (active && (e.metaKey || e.ctrlKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
      cancelGesture();
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    if (e.altKey || e.metaKey || e.ctrlKey || (active && !nudgeKey)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!active) beginKeyboardNudge(e.key);
    const next = { ...(active ? draft : t) };
    const axis = e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? 'x' : 'y';
    const step = (e.shiftKey ? 10 : 1) / (axis === 'x' ? projectWidth : projectHeight);
    if (e.key === 'ArrowLeft') next.x -= step;
    else if (e.key === 'ArrowRight') next.x += step;
    else if (e.key === 'ArrowUp') next.y -= step;
    else next.y += step;
    draft = next;
    sendDraft(draft);
    nudgeKey = e.key;
  }
  function beginKeyboardNudge(key: string) {
    ui.playing = false;
    initial = { ...t };
    draft = { ...t };
    gestureId = `${clip.id}-${Date.now()}-${Math.random()}`;
    gestureClipId = clip.id;
    sceneRevision = getEditRevision();
    sourceRevision = getSourceRevision();
    gesturePlayhead = ui.playhead;
    sequence = 0;
    updateQueue.reset();
    finishAfterAck = false;
    snapX = null;
    snapY = null;
    dispatch({ type: 'BEGIN_TRANSFORM', clipId: clip.id });
    getWorker()?.addEventListener('message', onAck);
    active = true;
    nudgeKey = key;
  }
  function keyup(e: KeyboardEvent) {
    if (nudgeKey !== e.key) return;
    finishKeyboardNudge();
  }
  function finishKeyboardNudge() {
    if (!nudgeKey) return;
    nudgeKey = '';
    finishAfterAck = true;
    if (!updateQueue.busy) commitGesture();
  }
  function windowBlur() {
    if (nudgeKey) finishKeyboardNudge();
    else cancelGesture();
  }
  function focusOut(e: FocusEvent) {
    if (nudgeKey && !root.contains(e.relatedTarget as Node | null)) finishKeyboardNudge();
  }
  const observer = new ResizeObserver(() => {
    measureTarget();
  });
  function measureTarget() {
    const parent = root?.parentElement;
    if (!parent || !target) return;
    const a = target.getBoundingClientRect(),
      b = parent.getBoundingClientRect();
    root.style.left = `${a.left - b.left - parent.clientLeft}px`;
    root.style.top = `${a.top - b.top - parent.clientTop}px`;
    root.style.width = `${a.width}px`;
    root.style.height = `${a.height}px`;
    surface = { width: Math.max(1, a.width), height: Math.max(1, a.height) };
    if (
      active &&
      (Math.abs(a.left - initialRect.left) > 0.5 ||
        Math.abs(a.top - initialRect.top) > 0.5 ||
        a.width !== initialRect.width ||
        a.height !== initialRect.height)
    )
      cancelGesture();
  }
  onMount(() => {
    const parent = root.parentElement!;
    measureTarget();
    observer.observe(target);
    observer.observe(parent);
    window.addEventListener('resize', measureTarget);
    window.addEventListener('scroll', measureTarget, true);
    document.addEventListener('fullscreenchange', measureTarget);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', finish);
    root.addEventListener('pointercancel', finish);
    root.addEventListener('lostpointercapture', lostCapture);
    root.addEventListener('keydown', keydown);
    root.addEventListener('focusout', focusOut);
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', windowBlur);
    return () => {
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', finish);
      root.removeEventListener('pointercancel', finish);
      root.removeEventListener('lostpointercapture', lostCapture);
      root.removeEventListener('keydown', keydown);
      root.removeEventListener('focusout', focusOut);
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', windowBlur);
      window.removeEventListener('resize', measureTarget);
      window.removeEventListener('scroll', measureTarget, true);
      document.removeEventListener('fullscreenchange', measureTarget);
    };
  });
  $effect(() => {
    if (root) observer.observe(root);
  });
  $effect(() => {
    const currentClipId = clip.id;
    if (active && currentClipId !== gestureClipId) cancelGesture();
  });
  onDestroy(() => {
    observer.disconnect();
    cancelGesture();
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<svg
  bind:this={root}
  class="transform-overlay"
  role="group"
  tabindex="0"
  data-gesture-active={active}
  viewBox={`0 0 ${surface.width} ${surface.height}`}
  preserveAspectRatio="none"
  aria-label="Media transform controls"
>
  <defs>
    <clipPath id="transform-surface-clip" clipPathUnits="userSpaceOnUse">
      <rect x="0" y="0" width={surface.width} height={surface.height} />
    </clipPath>
  </defs>
  {#if active && snapX !== null}<line
      class="snap-guide"
      x1={snapX.guide * surface.width}
      x2={snapX.guide * surface.width}
      y1="0"
      y2={surface.height}
    />{/if}
  {#if active && snapY !== null}<line
      class="snap-guide"
      y1={snapY.guide * surface.height}
      y2={snapY.guide * surface.height}
      x1="0"
      x2={surface.width}
    />{/if}
  <g transform={`translate(${box.cx} ${box.cy}) rotate(${box.r})`}>
    <rect class="transform-outline" x={-box.w / 2} y={-box.h / 2} width={box.w} height={box.h} />
    <line class="rotate-connector" x1="0" y1={-box.h / 2} x2="0" y2={-box.h / 2 - 28} />
    <circle
      class="transform-handle rotation-handle"
      class:handle-hovered={hoveringHandle}
      cx="0"
      cy={-box.h / 2 - 28}
      r="9"
    />
    <RotateCw
      class="rotation-icon"
      x="-7"
      y={-box.h / 2 - 35}
      width="14"
      height="14"
      aria-hidden="true"
      style="color:#f7f6f2;pointer-events:none"
    />
    {#each [[-1, -1], [1, -1], [-1, 1], [1, 1]] as [sx, sy]}
      <circle
        class="transform-handle"
        class:handle-hovered={hoveringHandle}
        cx={(sx * box.w) / 2}
        cy={(sy * box.h) / 2}
        r="6"
      />
    {/each}
    {#each [-1, 1] as sx}
      <circle
        class="transform-handle"
        class:handle-hovered={hoveringHandle}
        cx={(sx * box.w) / 2}
        cy="0"
        r="5"
      />
    {/each}
    {#each [-1, 1] as sy}
      <circle
        class="transform-handle"
        class:handle-hovered={hoveringHandle}
        cx="0"
        cy={(sy * box.h) / 2}
        r="5"
      />
    {/each}
  </g>
  <g>
    {#if box.offscreen}
      <rect
        class="offscreen-recovery"
        clip-path="url(#transform-surface-clip)"
        x={surface.width / 2 - 24}
        y={surface.height / 2 - 24}
        width="48"
        height="48"
        role="button"
        tabindex="0"
        aria-label="Recover offscreen media"
        onpointerdown={(e) => begin(e, 'move')}
      />
    {/if}
    <!-- Clip in project coordinates before applying the media transform. Applying
         this clip inside the rotated group clips from the group's local origin,
         leaving only the image's bottom-right quadrant draggable. -->
    <g clip-path="url(#transform-surface-clip)">
      <g transform={`translate(${box.cx} ${box.cy}) rotate(${box.r})`}>
        <rect
          class="transform-hitbox"
          style={`cursor:${active ? 'grabbing' : 'grab'}`}
          role="button"
          tabindex="0"
          aria-label="Move media"
          x={-box.w / 2}
          y={-box.h / 2}
          width={box.w}
          height={box.h}
          onpointerdown={(e) => {
            if (selectAtPointer(e) === clip.id) begin(e, 'move');
          }}
        />
      </g>
    </g>
    <g transform={`translate(${box.cx} ${box.cy}) rotate(${box.r})`}>
      <circle
        class="handle-hit"
        role="button"
        tabindex="0"
        aria-label="Rotate media"
        cx="0"
        cy={-box.h / 2 - 28}
        r="16"
        style={`cursor:${active ? 'grabbing' : rotateCursor}`}
        onpointerdown={(e) => begin(e, 'rotate')}
        onpointerenter={() => (hoveringHandle = true)}
        onpointerleave={() => (hoveringHandle = false)}
      />
      {#each [[-1, -1], [1, -1], [-1, 1], [1, 1]] as [sx, sy]}
        <circle
          class="handle-hit"
          role="button"
          tabindex="0"
          cx={(sx * box.w) / 2}
          cy={(sy * box.h) / 2}
          r="16"
          style={`cursor:${active ? 'grabbing' : cursorForAngle(box.r + (sx === sy ? 45 : 135))}`}
          onpointerdown={(e) => begin(e, 'scale', sx, sy)}
          onpointerenter={() => (hoveringHandle = true)}
          onpointerleave={() => (hoveringHandle = false)}
          aria-label="Scale media"
        />
      {/each}
      {#if !ui.transformAspectLocked && box.w >= 64 && box.h >= 64}
        {#each [-1, 1] as sx}
          <circle
            class="handle-hit"
            role="button"
            tabindex="0"
            cx={(sx * box.w) / 2}
            cy="0"
            r="16"
            style={`cursor:${active ? 'grabbing' : cursorForAngle(box.r)}`}
            onpointerdown={(e) => begin(e, 'scaleX', sx, 1)}
            onpointerenter={() => (hoveringHandle = true)}
            onpointerleave={() => (hoveringHandle = false)}
            aria-label="Scale width"
          />
        {/each}
        {#each [-1, 1] as sy}
          <circle
            class="handle-hit"
            role="button"
            tabindex="0"
            cx="0"
            cy={(sy * box.h) / 2}
            r="16"
            style={`cursor:${active ? 'grabbing' : cursorForAngle(box.r + 90)}`}
            onpointerdown={(e) => begin(e, 'scaleY', 1, sy)}
            onpointerenter={() => (hoveringHandle = true)}
            onpointerleave={() => (hoveringHandle = false)}
            aria-label="Scale height"
          />
        {/each}
      {/if}
    </g>
  </g>
</svg>

<style>
  .transform-overlay {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
    touch-action: none;
    pointer-events: none;
    z-index: 3;
  }
  .transform-outline {
    fill: none;
    stroke: #28d7c0;
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
    pointer-events: none;
  }
  .transform-hitbox {
    fill: rgb(0 0 0 / 0.001);
    stroke: transparent;
    pointer-events: all;
    cursor: grab;
  }
  .rotate-connector {
    stroke: #28d7c0;
    stroke-width: 1.5;
    vector-effect: non-scaling-stroke;
    pointer-events: none;
  }
  .snap-guide {
    stroke: #f2bf4b;
    stroke-width: 1;
    stroke-dasharray: 5 4;
    vector-effect: non-scaling-stroke;
    pointer-events: none;
  }
  .transform-handle {
    fill: #101313;
    stroke: #f7f6f2;
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
    pointer-events: none;
  }
  .transform-handle.handle-hovered {
    fill: #8a8a8a;
  }
  .offscreen-recovery {
    fill: rgb(40 215 192 / 0.18);
    stroke: #28d7c0;
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
    pointer-events: all;
    cursor: move;
  }
  .handle-hit {
    fill: rgb(0 0 0 / 0.001);
    stroke: transparent;
    pointer-events: all;
    cursor: grab;
  }
</style>
