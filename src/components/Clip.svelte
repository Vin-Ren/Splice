<script lang="ts">
  import { untrack } from 'svelte';
  import { filmstripCells } from '../utils/filmstrip.js';
  import { fileStore } from '../engine/mediaStore.js';
  import { onDestroy } from 'svelte';
  import { resolveCut, resolveTrim, findMarkerNear, nextMarkerColor } from '../utils/editing.js';
  import {
    uid,
    posterColor,
    clipDur,
    snapValue,
    formatRuler,
    type Clip,
    type Asset,
    type Marker
  } from '../utils/helpers.js';
  import { ui, openMenu } from '../state/ui.svelte.js';
  import {
    doc,
    dispatch,
    copySelection,
    hasClipboard,
    separateAudio,
    separateAudioReason
  } from '../state/document.svelte.js';
  import { longpress } from '../utils/longpress.js';
  import {
    getWaveform,
    getThumbnails,
    isGenerating,
    requestThumbnails,
    cancelThumbnailWindow,
    retainThumbnails,
    thumbnailUrlAlive,
    type Thumb
  } from '../engine/visuals.svelte.js';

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
    onMoveToNewTrack: (clipId: string, newStart: number) => void;
    onMoveToTrack: (clipId: string, newTrackId: string, newStart: number) => void;
    onTrim: (id: string, inS: number, outS: number, ts: number) => void;
    onTrimStart: () => void;
    onTrimEnd: (canceled?: boolean) => void;
    onBeginDrag: () => void;
    onEndDrag: (canceled?: boolean) => void;
    onSplit: (clipId: string, t: number) => void;
    onDuplicate: (id: string) => void;
    onDelete: (leaveGap: boolean) => void;
    onCrossTrackHint: (hint: { trackId: string; px: number } | null) => void;
    onSnapHint: (time: number | null) => void;
    xToTime: (clientX: number) => number;
    yToTrackId: (clientY: number, clientX: number) => string | null;
    canDropTrack: (trackId: string) => boolean;
    targets: number[];
    viewLeft: number;
    viewWidth: number;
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
    onMoveToNewTrack,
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
    targets,
    viewLeft,
    viewWidth
  }: Props = $props();

  // Minimum timeline length a clip may ever occupy (seconds). Guards against
  // 0-width slivers that can't be grabbed again.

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
  const audioDur = $derived(asset?.audioDuration ?? dur);
  const wavePath = $derived(isAud ? buildWavePath(peaks, audioDur, clip.in, clip.out, nBars) : '');
  const videoWavePath = $derived(
    isVid && !clip.audioDisabled ? buildWavePath(peaks, audioDur, clip.in, clip.out, nBars) : ''
  );

  // ── Real video filmstrip ──────────────────────────────────────────────────────
  let clipElement = $state<HTMLDivElement>();
  let mediaVisible = $state(false);
  const thumbs = $derived(isVid ? getThumbnails(clip.sourceId) : undefined);
  const decoding = $derived(
    isVid &&
      !isMissing &&
      !thumbs?.length &&
      (asset?.loading === true || isGenerating(clip.sourceId))
  );
  const cells = $derived(
    isVid && mediaVisible
      ? filmstripCells(
          clip.in,
          clip.out,
          clip.speed,
          ui.zoom,
          left,
          viewLeft,
          viewWidth,
          asset?.width && asset?.height ? asset.width / asset.height : 16 / 9
        )
      : []
  );
  let displayFrames = $state.raw<Thumb[]>([]);
  let displayedSource = '';
  $effect(() => {
    if (!clipElement) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        mediaVisible = entry.isIntersecting;
      },
      { root: document.querySelector('.tl-scroll'), rootMargin: '120px 160px' }
    );
    observer.observe(clipElement);
    return () => observer.disconnect();
  });
  // Hold a coherent, decoded frame bank through a gesture; refine once settled.
  $effect(() => {
    const id = clip.sourceId;
    const list = thumbs;
    const generating = isGenerating(id);
    void cells;
    if (displayedSource !== id || !list || !mediaVisible) {
      displayedSource = id;
      displayFrames = [];
    }
    if (!list?.length || !mediaVisible) return;
    if (!untrack(() => displayFrames.length)) {
      displayFrames = list.filter((frame) => thumbnailUrlAlive(frame.url));
      return;
    }
    if (generating) return;
    const timer = setTimeout(() => {
      const ready = list.filter((frame) => thumbnailUrlAlive(frame.url));
      if (ready.length) displayFrames = ready;
    }, 180);
    return () => clearTimeout(timer);
  });
  const film = $derived(
    (mediaVisible ? cells : []).map((cell) => {
      let nearest: Thumb | undefined;
      for (const frame of displayFrames)
        if (
          thumbnailUrlAlive(frame.url) &&
          (!nearest || Math.abs(frame.t - cell.time) < Math.abs(nearest.t - cell.time))
        )
          nearest = frame;
      return { ...cell, url: nearest?.url };
    })
  );
  let releaseDisplayedFrames = () => {};
  $effect(() => {
    const releaseNext = retainThumbnails(film.flatMap((cell) => (cell.url ? [cell.url] : [])));
    releaseDisplayedFrames();
    releaseDisplayedFrames = releaseNext;
  });
  onDestroy(() => releaseDisplayedFrames());
  $effect(() => {
    if (!isVid || isMissing || asset?.loading || !mediaVisible) return;
    const id = clip.sourceId;
    const consumer = clip.id;
    const duration = dur;
    const times = cells.map((cell) => cell.time);
    const sourceStart = clip.in;
    const sourceEnd = clip.out;
    const tolerance = Math.min(
      (sourceEnd - sourceStart) / 4,
      (((cells[0]?.width ?? 1) / ui.zoom) * clip.speed) / 4
    );
    const timer = setTimeout(
      () =>
        untrack(() => {
          const file = fileStore.get(id);
          if (!file) return;
          const cached = getThumbnails(id) ?? [];
          const missing = times.filter(
            (time) =>
              !cached.some(
                (frame) =>
                  frame.t >= sourceStart &&
                  frame.t < sourceEnd &&
                  Math.abs(frame.t - time) <= tolerance
              )
          );
          if (missing.length) requestThumbnails(id, file, duration, missing, consumer);
        }),
      220
    );
    return () => {
      clearTimeout(timer);
      cancelThumbnailWindow(id, consumer);
    };
  });

  let cutHover = $state<number | null>(null);
  let cutAlt = $state(false);
  let scrollRevision = $state(0);
  const cut = $derived.by(() => {
    void scrollRevision;
    void ui.zoom;
    return cutHover == null
      ? null
      : resolveCut(clip, xToTime(cutHover), ui.playhead, ui.zoom, cutAlt, doc.markers);
  });
  $effect(() => {
    if (!ui.bladeMode) cutHover = null;
  });
  $effect(() => {
    if ((ui.bladeMode || ui.deleteMode) && cleanupTrim) cleanupTrim(true);
  });
  let cleanupTrim: ((cancel: boolean) => void) | null = null;
  let activeEdge = $state<'l' | 'r' | null>(null);
  let trimLabel = $state('');
  onDestroy(() => cleanupTrim?.(true));
  function updateAlt(e: KeyboardEvent) {
    cutAlt = e.altKey;
  }
  let deletePress: { pointerId: number; x: number; y: number; threshold: number } | null = null;
  $effect(() => {
    if (!ui.deleteMode) deletePress = null;
  });
  function trackDeleteMove(e: PointerEvent) {
    if (
      deletePress?.pointerId === e.pointerId &&
      Math.hypot(e.clientX - deletePress.x, e.clientY - deletePress.y) > deletePress.threshold
    )
      deletePress = null;
  }
  function onClipClick(e: MouseEvent) {
    if (!ui.deleteMode) return;
    e.stopPropagation();
    const pressed = deletePress;
    deletePress = null;
    if (pressed && !e.defaultPrevented)
      dispatch({ type: 'DELETE', clipId: clip.id, leaveGap: e.shiftKey });
  }
  // ── Move (and cross-track drag) ───────────────────────────────────────────────
  function onClipDown(e: PointerEvent) {
    if (e.button !== 0) return;
    if (!e.isPrimary) return; // ignore non-primary touch points (multi-touch)
    e.stopPropagation();
    if (ui.deleteMode) {
      // Wait for a completed click: a touch can become a drag, cancellation,
      // or long-press menu instead of a delete.
      deletePress = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        threshold: e.pointerType === 'touch' ? 10 : 3
      };
      return;
    }
    if (ui.bladeMode) {
      const result = resolveCut(
        clip,
        xToTime(e.clientX),
        ui.playhead,
        ui.zoom,
        e.altKey,
        doc.markers
      );
      if (result.valid) onSplit(clip.id, result.value);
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
      const overTrackId = yToTrackId(ev.clientY, ev.clientX);
      const ok = !!overTrackId && (overTrackId === '__new__' || canDropTrack(overTrackId));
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
        if (ev.type !== 'pointercancel' && targetTrackId === '__new__')
          onMoveToNewTrack(clip.id, lastDesired);
        else if (ev.type !== 'pointercancel' && targetTrackId !== origTrackId)
          onMoveToTrack(clip.id, targetTrackId, lastDesired);
        onEndDrag(ev.type === 'pointercancel');
        onCrossTrackHint(null);
      }
      onSnapHint(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', cancelDrag, true);
      window.removeEventListener('blur', cancelBlur);
    };
    const cancelBlur = () => up(new PointerEvent('pointercancel', { pointerId: pid }));
    const cancelDrag = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancelBlur();
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('keydown', cancelDrag, true);
    window.addEventListener('blur', cancelBlur);
  }

  function scrollLeft(): number {
    const sc = document.querySelector('.tl-scroll') as HTMLElement | null;
    return sc ? sc.getBoundingClientRect().left + 98 : 0;
  }

  // ── Trim (drag a clip edge) ───────────────────────────────────────────────────
  function onTrimDown(e: PointerEvent, edge: 'l' | 'r') {
    if (e.button !== 0 || ui.bladeMode || ui.deleteMode) return;
    if (!e.isPrimary) return;
    e.stopPropagation();
    onSelect(clip.id);

    const original = { ...clip };
    const pid = e.pointerId;
    const target = e.currentTarget as HTMLElement;
    onTrimStart();
    ui.playing = false;
    activeEdge = edge;
    try {
      target.setPointerCapture?.(pid);
    } catch {
      /* Pointer may have ended before capture; window listeners still handle cleanup. */
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      const result = resolveTrim(
        original,
        asset,
        otherClips,
        edge,
        xToTime(ev.clientX),
        [ui.playhead, ...targets],
        ui.zoom,
        ev.altKey,
        trackKind === 'audio'
      );
      if (!result) return;
      onSnapHint(result.snap);
      const c = result.clip;
      trimLabel = `${result.value.toFixed(3)}s · ${clipDur(c).toFixed(3)}s duration`;
      onTrim(clip.id, c.in, c.out, c.trackStart);
    };
    const finish = (cancel: boolean) => {
      cleanupTrim = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancelPointer);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
      if (target.hasPointerCapture?.(pid)) target.releasePointerCapture(pid);
      activeEdge = null;
      trimLabel = '';
      onSnapHint(null);
      onTrimEnd(cancel);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === pid) finish(false);
    };
    const cancelPointer = (ev: PointerEvent) => {
      if (ev.pointerId === pid) finish(true);
    };
    const blur = () => finish(true);
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        finish(true);
      }
    };
    cleanupTrim = finish;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancelPointer);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
  }

  // Coordinate-based opener shared by right-click (desktop) and long-press (touch).
  function openClipMenu(x: number, y: number, bypass = cutAlt) {
    deletePress = null;
    const here = resolveCut(clip, xToTime(x), ui.playhead, ui.zoom, bypass, doc.markers);
    onSelect(clip.id);
    const targetTime = Number((here.snapped ? here.value : xToTime(x)).toFixed(3));
    const near = here.marker ?? findMarkerNear(doc.markers, targetTime, 8 / ui.zoom);
    const isNearPlayhead = Math.abs(targetTime - ui.playhead) * ui.zoom <= 10;
    openMenu(x, y, [
      {
        label: 'Split here',
        hint: '⌖',
        disabled: !here.valid,
        onClick: () => onSplit(clip.id, here.value)
      },
      {
        label: 'Split at playhead',
        hint: 'S',
        disabled: !resolveCut(clip, ui.playhead, ui.playhead, ui.zoom).valid,
        onClick: () => onSplit(clip.id, ui.playhead)
      },
      { divider: true },
      near
        ? {
            label: `Edit marker "${near.label || 'Marker'}"`,
            hint: 'M',
            onClick: () => {
              ui.editingMarkerId = near.id;
            }
          }
        : {
            label: isNearPlayhead
              ? `Add marker at playhead (${formatRuler(ui.playhead)})`
              : `Add marker at cursor (${formatRuler(targetTime)})`,
            hint: 'M',
            onClick: () => {
              const newMarker: Marker = {
                id: uid('m'),
                time: isNearPlayhead ? Number(ui.playhead.toFixed(3)) : targetTime,
                label: '',
                color: nextMarkerColor(doc.markers)
              };
              dispatch({ type: 'ADD_MARKER', marker: newMarker });
            }
          },
      ...(near
        ? [
            {
              label: 'Delete marker',
              hint: 'Alt+M',
              danger: true,
              onClick: () => dispatch({ type: 'DELETE_MARKER', id: near.id })
            }
          ]
        : []),
      { label: 'Duplicate', hint: 'D', onClick: () => onDuplicate(clip.id) },
      ...(isVid
        ? [
            {
              label: clip.audioDisabled ? 'Audio already split to a track' : 'Split Audio (Track)',
              disabled: separateAudioReason(clip, asset) !== null,
              onClick: () => separateAudio(clip, asset)
            }
          ]
        : []),
      { divider: true },
      { label: 'Copy', hint: '⌘C', onClick: () => copySelection() },
      {
        label: 'Paste at playhead',
        hint: '⌘V',
        disabled: !hasClipboard(),
        onClick: () => dispatch({ type: 'PASTE', playhead: ui.playhead })
      },
      { divider: true },
      { label: 'Delete · close gap', hint: 'Del', danger: true, onClick: () => onDelete(false) },
      {
        label: 'Delete · keep space',
        hint: 'Alt/Shift+Del',
        danger: true,
        onClick: () => onDelete(true)
      }
    ]);
  }

  function onClipCtx(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    openClipMenu(e.clientX, e.clientY, e.altKey);
  }
</script>

<svelte:window
  onkeydown={updateAlt}
  onkeyup={updateAlt}
  onpointermove={trackDeleteMove}
  onpointercancel={() => {
    deletePress = null;
  }}
  onscrollcapture={() => {
    scrollRevision++;
  }}
  onblur={() => {
    deletePress = null;
    cutHover = null;
    cutAlt = false;
  }}
/>

<!-- Keyboard deletion uses the selected clips and the global Delete shortcuts. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  bind:this={clipElement}
  class:clip--video-only={isVid && clip.audioDisabled}
  class="clip{isAud ? ' clip--audio' : ''}{isVid ? ' clip--vid-double' : ''}{selected
    ? ' is-selected'
    : ''}{clip.id === ui.flashId ? ' clip--enter' : ''}{isMissing ? ' clip--missing' : ''}"
  style="left:{left}px; width:{w}px; {isAud ? '' : `background:${posterColor(clip.sourceId)}`}"
  onpointermove={(e) => {
    cutHover = e.clientX;
    cutAlt = e.altKey;
  }}
  onpointerleave={() => {
    cutHover = null;
  }}
  onpointerdown={onClipDown}
  onclick={onClipClick}
  oncontextmenu={onClipCtx}
  use:longpress={(x, y, target) => {
    if (!(target instanceof Element) || !target.closest('.clip-trim')) openClipMenu(x, y);
  }}
  title={asset ? asset.name : clip.sourceId}
>
  {#if ui.bladeMode && cut != null}
    <div
      class="cut-preview"
      class:invalid={!cut.valid}
      class:snapped={cut.snapped}
      style="left:{(cut.value - clip.trackStart) * ui.zoom}px"
    >
      <span
        >{cut.value.toFixed(3)}s{cut.snapped
          ? cut.marker
            ? cut.marker.label
              ? ` · Marker: ${cut.marker.label}`
              : ' · Marker'
            : ' · Playhead'
          : ''}</span
      >
    </div>
  {/if}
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
        {#each film as cell (cell.left)}
          <div
            class="film-cell"
            data-source-time={cell.time}
            style="left:{cell.left}px; width:{cell.width}px;{cell.url
              ? `background-image:url(${cell.url})`
              : ''}"
          ></div>
        {/each}
        {#if decoding}
          <div class="clip-gen mono" aria-hidden="true">
            <span class="clip-gen-dot"></span>FRAMES…
          </div>
        {/if}
      </div>
    </div>
    {#if !clip.audioDisabled}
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
  {/if}
  <div class="clip-label mono">{asset ? asset.name : clip.sourceId}</div>
  {#if clip.speed !== 1}
    <div class="clip-badge mono">{clip.speed.toFixed(2)}×</div>
  {/if}
  {#if trimLabel}<div class="trim-feedback">{trimLabel}</div>{/if}
  {#if !ui.bladeMode && !ui.deleteMode && !isMissing}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="clip-trim clip-trim--l"
      class:is-trimming={activeEdge === 'l'}
      onpointerdown={(e) => onTrimDown(e, 'l')}
      data-tip={isImg ? 'Drag to change duration' : 'Drag to trim the head'}
    >
      <span class="clip-trim-bar"></span>
    </div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="clip-trim clip-trim--r"
      class:is-trimming={activeEdge === 'r'}
      onpointerdown={(e) => onTrimDown(e, 'r')}
      data-tip={isImg ? 'Drag to change duration' : 'Drag to trim the tail'}
    >
      <span class="clip-trim-bar"></span>
    </div>
  {/if}
</div>
