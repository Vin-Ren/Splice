<script lang="ts">
  import {
    posterColor,
    clipDur,
    clipInterval,
    snapValue,
    type Clip,
    type Asset
  } from '../utils/helpers.js';
  import { ui, openMenu } from '../state/ui.svelte.js';
  import { dispatch, copySelection, hasClipboard } from '../state/document.svelte.js';
  import { longpress } from '../utils/longpress.js';
  import { getWaveform, getThumbnails, isGenerating } from '../engine/visuals.svelte.js';

  interface Props {
    clip: Clip;
    asset: Asset | null;
    selected: boolean;
    selectedCount: number;
    trackKind: 'video' | 'audio';
    otherClips: Clip[];
    onSelect: (id: string, additive?: boolean) => void;
    onGroupDragStart: (clientX: number, clientY: number, clipId: string) => void;
    onMove: (id: string, newStart: number) => void;
    onMoveToTrack: (clipId: string, newTrackId: string, newStart: number) => void;
    onTrim: (id: string, inS: number, outS: number, ts: number) => void;
    onTrimStart: () => void;
    onTrimEnd: () => void;
    onBeginDrag: () => void;
    onEndDrag: (canceled?: boolean) => void;
    onSplit: (clipId: string, t: number) => void;
    onDuplicate: (id: string) => void;
    onDelete: (leaveGap: boolean) => void;
    onCrossTrackHint: (hint: { trackId: string; px: number } | null) => void;
    onSnapHint: (time: number | null) => void;
    xToTime: (clientX: number) => number;
    yToTrackId: (clientY: number) => string | null;
    canDropTrack: (trackId: string) => boolean;
    targets: number[];
  }

  let {
    clip,
    asset,
    selected,
    selectedCount,
    trackKind,
    otherClips,
    onSelect,
    onGroupDragStart,
    onMove,
    onMoveToTrack,
    onTrim,
    onTrimStart,
    onTrimEnd,
    onBeginDrag,
    onEndDrag,
    onSplit,
    onDuplicate,
    onDelete,
    onCrossTrackHint,
    onSnapHint,
    xToTime,
    yToTrackId,
    canDropTrack,
    targets
  }: Props = $props();

  // Minimum timeline length a clip may ever occupy (seconds). Guards against
  // 0-width slivers that can't be grabbed again.
  const MIN_DUR = 0.1;

  // A clip is "missing" when its source asset is absent or offline (media not loaded
  // — e.g. after a page reload before re-import). Derived from the asset, NOT a stored
  // clip flag, so a relink (asset.missing → false) instantly brings the clip back online.
  const isMissing = $derived(!asset || asset.missing === true);
  const isAud = $derived(trackKind === 'audio');
  const isVid = $derived(trackKind === 'video' && asset?.kind === 'video');
  const isImg = $derived(asset?.kind === 'image');
  const w = $derived(Math.max(3, clipDur(clip) * ui.zoom));
  const left = $derived(clip.trackStart * ui.zoom);

  // ── Real audio waveform ───────────────────────────────────────────────────────
  // Build an SVG path of vertical bars from the asset's REAL decoded peaks, sampling only
  // the source range [clip.in, clip.out] this clip shows — so trimming reveals the matching
  // part of the wave. Each bar takes the PEAK over the buckets it spans (no aliasing when
  // zoomed out). Returns '' until the peaks land (async decode); a flat hairline shows then.
  // Display bar count scales with the clip's on-screen width — i.e. with timeline zoom,
  // since width = clipDur × zoom — so zooming in keeps resolving finer detail (bounded so a
  // huge clip can't blow up the SVG path). Audio clips, where the wave IS the content, get a
  // denser ~1 bar/px with a high cap; the small waveform strip under a video clip stays at
  // the lighter ~1 bar/2px. The viewBox tracks the bar count (bars spaced ~2 units apart),
  // so with preserveAspectRatio="none" the on-screen scale stays ~1:1 and strokes are crisp.
  const WAVE_H = 40,
    WAVE_MID = WAVE_H / 2;
  const nBars = $derived(
    isAud
      ? Math.max(64, Math.min(6000, Math.round(w)))
      : Math.max(48, Math.min(1600, Math.round(w / 2)))
  );
  const waveViewBox = $derived(`0 0 ${nBars * 2} ${WAVE_H}`);

  function buildWavePath(
    peaks: Float32Array | undefined,
    dur: number,
    clipIn: number,
    clipOut: number,
    bars: number
  ): string {
    if (!peaks || peaks.length === 0 || dur <= 0) return '';
    const total = peaks.length;
    const span = Math.max(1e-6, clipOut - clipIn);
    const segs: string[] = [];
    for (let i = 0; i < bars; i++) {
      const t0 = clipIn + (i / bars) * span;
      const t1 = clipIn + ((i + 1) / bars) * span;
      let a = Math.max(0, Math.floor((t0 / dur) * total));
      const b = Math.min(total, Math.max(a + 1, Math.ceil((t1 / dur) * total)));
      let amp = 0;
      for (; a < b; a++) if (peaks[a] > amp) amp = peaks[a];
      const x = ((i + 0.5) * 2).toFixed(1);
      const h = Math.max(0.5, amp * WAVE_MID * 0.92); // hairline floor so silence still reads
      segs.push(`M${x},${(WAVE_MID - h).toFixed(1)}v${(2 * h).toFixed(1)}`);
    }
    return segs.join(' ');
  }

  const peaks = $derived(getWaveform(clip.sourceId));
  const dur = $derived(asset?.duration ?? 0);
  const wavePath = $derived(isAud ? buildWavePath(peaks, dur, clip.in, clip.out, nBars) : '');
  const videoWavePath = $derived(isVid ? buildWavePath(peaks, dur, clip.in, clip.out, nBars) : '');

  // ── Real video filmstrip ──────────────────────────────────────────────────────
  // Lay the decoded thumbnails out in clip-pixel space: each thumb covers a 1/N slice of the
  // asset, positioned by its source time, scaled so [clip.in, clip.out] fills the clip width.
  // Off-range thumbs fall outside the clip and are clipped by overflow:hidden.
  const thumbs = $derived(isVid ? getThumbnails(clip.sourceId) : undefined);
  // Show a "decoding frames…" indicator while the strip is being built (and isn't visible
  // yet). Not shown for offline/missing clips — those already prompt a relink.
  const decoding = $derived(
    isVid &&
      !isMissing &&
      !thumbs?.length &&
      (asset?.loading === true || isGenerating(clip.sourceId))
  );
  const film = $derived.by(() => {
    const list = thumbs;
    if (!list || !list.length || dur <= 0)
      return [] as { left: number; width: number; url: string }[];
    const span = Math.max(1e-6, clip.out - clip.in);
    const pxPerSrc = w / span; // clip width spans (out-in) source-seconds
    const sliceSrc = dur / list.length; // each thumb represents this many source-seconds
    return list.map((th) => ({
      left: (th.t - sliceSrc / 2 - clip.in) * pxPerSrc,
      width: sliceSrc * pxPerSrc,
      url: th.url
    }));
  });

  // ── Snap helper ─────────────────────────────────────────────────────────────
  // Returns the snapped time and reports the guide line. Hold Alt to bypass snapping.
  function applySnap(time: number, bypass: boolean): number {
    if (bypass) {
      onSnapHint(null);
      return time;
    }
    const s = snapValue(time, targets, ui.zoom);
    onSnapHint(s.snapped ? s.value : null);
    return s.value;
  }

  // ── Move (and cross-track drag) ───────────────────────────────────────────────
  function onClipDown(e: PointerEvent) {
    if (e.button !== 0) return;
    if (!e.isPrimary) return; // ignore non-primary touch points (multi-touch)
    e.stopPropagation();
    if (ui.bladeMode) {
      onSplit(clip.id, xToTime(e.clientX));
      return;
    }
    // Shift/Ctrl/Cmd-click toggles this clip in the multi-selection (no drag).
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      onSelect(clip.id, true);
      return;
    }
    // Already part of a multi-selection: drag the whole group (Timeline owns it).
    // A click without a drag collapses the selection back to this clip.
    if (selected && selectedCount > 1) {
      onGroupDragStart(e.clientX, e.clientY, clip.id);
      return;
    }
    onSelect(clip.id);
    const startY = e.clientY;
    const origStart = clip.trackStart;
    const origTrackId = clip.trackId;
    const dur = clipDur(clip);
    const dragTargets = targets.slice();
    let begun = false;
    let lastDesired = origStart;
    let targetTrackId = origTrackId;
    // Touch needs a larger movement threshold to distinguish tap from drag.
    const threshold = e.pointerType === 'touch' ? 10 : 2;
    const pid = e.pointerId;
    // Grab offset in timeline-time space so position stays correct through auto-scroll.
    const grabOffset = xToTime(e.clientX) - origStart;

    // ── Edge-scroll state ──
    // When the pointer reaches near the left/right edge of the scroll container
    // during a drag, auto-scroll continues even if the finger stops moving.
    const EDGE_ZONE = 60;
    const EDGE_SPEED = 7;
    let edgeDir = 0;
    let edgeRafId = 0;
    let lastClientX = e.clientX;
    let lastAltKey = false;

    function getScrollEl(): HTMLElement | null {
      return document.querySelector('.tl-scroll');
    }

    function applyDragMove(clientX: number, altKey: boolean) {
      let desired = Math.max(0, xToTime(clientX) - grabOffset);

      // Snap either the leading or trailing edge, whichever is closer (Alt bypasses)
      if (!altKey) {
        const sL = snapValue(desired, dragTargets, ui.zoom);
        const sR = snapValue(desired + dur, dragTargets, ui.zoom);
        if (
          sL.snapped &&
          (!sR.snapped || Math.abs(sL.value - desired) <= Math.abs(sR.value - (desired + dur)))
        ) {
          desired = sL.value;
          onSnapHint(sL.value);
        } else if (sR.snapped) {
          desired = sR.value - dur;
          onSnapHint(sR.value);
        } else {
          onSnapHint(null);
        }
      } else {
        onSnapHint(null);
      }

      desired = Math.max(0, desired);
      lastDesired = desired;
      onMove(clip.id, desired);
    }

    function edgeScrollStep() {
      if (edgeDir === 0) {
        edgeRafId = 0;
        return;
      }
      const sc = getScrollEl();
      if (sc) {
        sc.scrollLeft += edgeDir * EDGE_SPEED;
        applyDragMove(lastClientX, lastAltKey);
      }
      edgeRafId = requestAnimationFrame(edgeScrollStep);
    }

    function updateEdge(clientX: number) {
      const sc = getScrollEl();
      if (!sc) {
        edgeDir = 0;
        return;
      }
      const rect = sc.getBoundingClientRect();
      const prev = edgeDir;
      if (clientX < rect.left + EDGE_ZONE) edgeDir = -1;
      else if (clientX > rect.right - EDGE_ZONE) edgeDir = 1;
      else edgeDir = 0;
      if (prev === 0 && edgeDir !== 0 && !edgeRafId) edgeScrollStep();
    }

    function stopEdge() {
      edgeDir = 0;
      if (edgeRafId) {
        cancelAnimationFrame(edgeRafId);
        edgeRafId = 0;
      }
    }

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (
        !begun &&
        (Math.abs(ev.clientX - e.clientX) > threshold ||
          Math.abs(ev.clientY - startY) > threshold * 2)
      ) {
        begun = true;
        onBeginDrag();
      }
      if (!begun) return;

      lastClientX = ev.clientX;
      lastAltKey = ev.altKey;

      // Cross-track detection — only retarget onto a kind-compatible track. Hovering
      // an incompatible lane (audio→video, or video/image→audio) keeps the clip on its
      // own track and shows no drop hint.
      const overTrackId = yToTrackId(ev.clientY);
      const ok = !!overTrackId && canDropTrack(overTrackId);
      targetTrackId = ok ? overTrackId! : origTrackId;
      if (ok && overTrackId !== origTrackId) {
        onCrossTrackHint({ trackId: overTrackId!, px: Math.max(0, ev.clientX - scrollLeft()) });
      } else {
        onCrossTrackHint(null);
      }

      updateEdge(ev.clientX);
      applyDragMove(ev.clientX, ev.altKey);
    };

    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      stopEdge();
      if (begun) {
        if (ev.type !== 'pointercancel' && targetTrackId !== origTrackId)
          onMoveToTrack(clip.id, targetTrackId, lastDesired);
        onEndDrag(ev.type === 'pointercancel');
        onCrossTrackHint(null);
      }
      onSnapHint(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function scrollLeft(): number {
    const sc = document.querySelector('.tl-scroll') as HTMLElement | null;
    return sc ? sc.getBoundingClientRect().left + 98 : 0;
  }

  // ── Trim (drag a clip edge) ───────────────────────────────────────────────────
  function onTrimDown(e: PointerEvent, edge: 'l' | 'r') {
    if (e.button !== 0 || ui.bladeMode) return;
    if (!e.isPrimary) return;
    e.stopPropagation();
    onSelect(clip.id);

    const speed = clip.speed;
    const origIn = clip.in,
      origOut = clip.out,
      origStart = clip.trackStart;
    const origDur = clipDur(clip);
    const rightEdge = origStart + origDur;
    const pid = e.pointerId;

    // Neighbor bounds on this lane: can't trim past an adjacent clip.
    let leftBound = 0,
      rightBound = Infinity;
    for (const c of otherClips) {
      if (c.id === clip.id) continue;
      const iv = clipInterval(c);
      if (iv.end <= origStart + 1e-4) leftBound = Math.max(leftBound, iv.end);
      if (iv.start >= rightEdge - 1e-4) rightBound = Math.min(rightBound, iv.start);
    }

    onTrimStart();

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      const t = applySnap(xToTime(ev.clientX), ev.altKey);

      if (edge === 'l') {
        // Left edge moves; right edge is pinned at rightEdge.
        // Video: exposing earlier source is bounded by source start (in >= 0).
        // Image: source has no head — in stays 0, only the length changes.
        let lo = leftBound;
        if (!isImg) lo = Math.max(lo, origStart - origIn / speed);
        const newStart = Math.min(Math.max(t, lo), rightEdge - MIN_DUR);
        const newIn = isImg ? origIn : Math.max(0, origIn + (newStart - origStart) * speed);
        const newOut = isImg ? newIn + (rightEdge - newStart) * speed : origOut;
        onTrim(clip.id, newIn, newOut, newStart);
      } else {
        // Right edge moves; left edge (trackStart) is pinned.
        // Video: tail bounded by source length (out <= asset.duration).
        // Image: unbounded except by a neighbor on the right.
        let hi = rightBound;
        if (!isImg && asset) hi = Math.min(hi, origStart + (asset.duration - origIn) / speed);
        const newEnd = Math.max(Math.min(t, hi), origStart + MIN_DUR);
        const rawOut = origIn + (newEnd - origStart) * speed;
        const newOut = isImg
          ? rawOut
          : Math.min(asset ? asset.duration : rawOut, Math.max(origIn + MIN_DUR * speed, rawOut));
        onTrim(clip.id, origIn, newOut, origStart);
      }
    };

    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      onSnapHint(null);
      onTrimEnd();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // Coordinate-based opener shared by right-click (desktop) and long-press (touch).
  function openClipMenu(x: number, y: number) {
    onSelect(clip.id);
    openMenu(x, y, [
      { label: 'Split here', hint: '⌖', onClick: () => onSplit(clip.id, xToTime(x)) },
      { label: 'Split at playhead', hint: 'S', onClick: () => onSplit(clip.id, ui.playhead) },
      { label: 'Duplicate', hint: 'D', onClick: () => onDuplicate(clip.id) },
      { divider: true },
      { label: 'Copy', hint: '⌘C', onClick: () => copySelection() },
      {
        label: 'Paste at playhead',
        hint: '⌘V',
        disabled: !hasClipboard(),
        onClick: () => dispatch({ type: 'PASTE', playhead: ui.playhead })
      },
      { divider: true },
      { label: 'Delete · ripple', hint: 'Del', danger: true, onClick: () => onDelete(false) },
      { label: 'Delete · leave gap', hint: '⌥Del', danger: true, onClick: () => onDelete(true) }
    ]);
  }

  function onClipCtx(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    openClipMenu(e.clientX, e.clientY);
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="clip{isAud ? ' clip--audio' : ''}{isVid ? ' clip--vid-double' : ''}{selected
    ? ' is-selected'
    : ''}{clip.id === ui.flashId ? ' clip--enter' : ''}{isMissing ? ' clip--missing' : ''}"
  style="left:{left}px; width:{w}px; {isAud ? '' : `background:${posterColor(clip.sourceId)}`}"
  onpointerdown={onClipDown}
  oncontextmenu={onClipCtx}
  use:longpress={openClipMenu}
  title={asset ? asset.name : clip.sourceId}
>
  {#if isAud}
    <svg class="clip-wave-svg" viewBox={waveViewBox} preserveAspectRatio="none" aria-hidden="true">
      <path d={wavePath} />
    </svg>
  {/if}
  {#if isImg && asset?.objectUrl}
    <div
      class="clip-img-strip"
      style="background-image:url({asset.objectUrl})"
      aria-hidden="true"
    ></div>
  {/if}
  {#if isVid}
    <div class="clip-vid-top">
      <div class="clip-filmstrip">
        {#each film as cell}
          <div
            class="film-cell"
            style="left:{cell.left}px; width:{cell.width}px; background-image:url({cell.url})"
          ></div>
        {/each}
        {#if decoding}
          <div class="clip-gen mono" aria-hidden="true">
            <span class="clip-gen-dot"></span>FRAMES…
          </div>
        {/if}
      </div>
    </div>
    <div class="clip-vid-bot">
      <svg
        class="clip-wave-svg"
        viewBox={waveViewBox}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path d={videoWavePath} />
      </svg>
    </div>
  {/if}
  <div class="clip-label mono">{asset ? asset.name : clip.sourceId}</div>
  {#if clip.speed !== 1}
    <div class="clip-badge mono">{clip.speed.toFixed(2)}×</div>
  {/if}
  {#if !ui.bladeMode && !isMissing}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="clip-trim clip-trim--l"
      onpointerdown={(e) => onTrimDown(e, 'l')}
      data-tip={isImg ? 'Drag to change duration' : 'Drag to trim the head'}
    >
      <span class="clip-trim-bar"></span>
    </div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="clip-trim clip-trim--r"
      onpointerdown={(e) => onTrimDown(e, 'r')}
      data-tip={isImg ? 'Drag to change duration' : 'Drag to trim the tail'}
    >
      <span class="clip-trim-bar"></span>
    </div>
  {/if}
</div>
