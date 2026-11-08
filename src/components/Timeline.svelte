<script lang="ts">
  import {
    canSplit,
    rulerInterval,
    nextMarkerColor,
    findMarkerNear,
    snapToMarker,
    nextMarker,
    prevMarker
  } from '../utils/editing.js';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { doc, dispatch, assets, project, hasClipboard } from '../state/document.svelte.js';
  import {
    ui,
    seek,
    zoomTo,
    fit,
    openMenu,
    flash,
    getFitZoom,
    zoomMax,
    getZoomMin,
    getTimelineEnd,
    getDuration,
    getLoopRange,
    getPreviousNavigationMarker,
    loopBetweenMarkers,
    getLoopEndpoint,
    canSetLoopEndpoint,
    setLoopEndpoint,
    type MenuItem
  } from '../state/ui.svelte.js';
  import {
    uid,
    clipInterval,
    formatRuler,
    type Clip,
    type Asset,
    type Marker
  } from '../utils/helpers.js';
  import { longpress } from '../utils/longpress.js';
  import TimelineScrollbars from './TimelineScrollbars.svelte';
  import ClipComponent from './Clip.svelte';
  import {
    ChevronLeft,
    ChevronRight,
    Repeat,
    X,
    Plus,
    ZoomIn,
    ZoomOut,
    Scissors,
    SplitSquareHorizontal,
    Trash2,
    BookmarkPlus,
    Volume2,
    VolumeX,
    Video,
    AudioLines
  } from '@lucide/svelte';

  const selectedRange = $derived(getLoopRange());
  const loopRange = $derived(ui.loop ? selectedRange : null);
  const loopStart = $derived(getLoopEndpoint('start'));
  const loopEnd = $derived(getLoopEndpoint('end'));
  const pendingEndpoint = $derived(
    ui.pendingLoopEndpoint && doc.markers.find((m) => m.id === ui.pendingLoopEndpoint?.id)
  );

  function endpointDescription(marker: Marker) {
    return `${marker.label || 'Marker'} · ${formatRuler(marker.time)}`;
  }

  function revealEndpoint(marker: Marker) {
    if (scrollRef) scrollRef.scrollLeft = Math.max(0, marker.time * ui.zoom - ui.viewportW / 2);
  }
  const sectionStart = $derived(
    findMarkerNear(doc.markers, ui.playhead, 1e-9) ?? prevMarker(doc.markers, ui.playhead, 1e-9)
  );
  const sectionEnd = $derived(sectionStart ? nextMarker(doc.markers, sectionStart.time) : null);

  function jumpMarker(direction: -1 | 1) {
    const marker =
      direction < 0 ? getPreviousNavigationMarker() : nextMarker(doc.markers, ui.playhead);
    if (marker) {
      seek(marker.time);
      flash(marker.id);
    }
  }

  const GUTTER_W = 98;
  const LANE_H = 60;
  const VIDEO_LANE_H = 120;
  const RULER_H = 24;
  const LANE_GAP = 8;
  const LANES_PAD = 10;

  let contentRef: HTMLDivElement;
  let scrollRef = $state<HTMLDivElement>();
  let rulerRowRef: HTMLDivElement;
  let anchorRef: { time: number; clientX: number } | null = null;

  // Horizontal scroll offset, tracked so full-height markers (playhead, snap guide,
  // sequence end) can be hidden once they scroll left of the lane area — otherwise the
  // line bleeds through the gaps in the sticky track-header gutter at deep zoom.
  let scrollX = $state(0);
  // A marker at timeline time `t` sits inside the gutter overlap when its on-screen x
  // (t * zoom − scrollX) would be negative, i.e. behind the track-info column.
  const inGutter = (t: number) => t * ui.zoom < scrollX;
  let pendingMarkerSeek: ReturnType<typeof setTimeout> | null = null;
  let markerLongPressTriggered = false;

  function clearPendingMarkerSeek() {
    if (pendingMarkerSeek !== null) clearTimeout(pendingMarkerSeek);
    pendingMarkerSeek = null;
  }

  onDestroy(clearPendingMarkerSeek);

  // inline track rename state
  let editingTrackId = $state<string | null>(null);
  let editingTrackName = $state('');
  let editInput = $state<HTMLInputElement | null>(null);

  // cross-track drag hint
  let crossTrackHint = $state<{ trackId: string; px: number } | null>(null);

  let dropHint = $state<{
    trackId: string;
    px: number;
    compatible: boolean;
    suggestKind: string | null;
  } | null>(null);
  // Snap guide: the timeline TIME (seconds) a drag is currently snapped to, or null.
  let snapTime = $state<number | null>(null);
  let newTrackHint = $state<string | null>(null);
  // Rubber-band selection rectangle, in tl-content local coordinates (null = idle).
  let marquee = $state<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  // Live group-drag snapshot (positions captured at mousedown). Plain — not reactive.
  let groupDrag: {
    snap: { id: string; trackStart: number; trackId: string; trackIndex: number }[];
    primaryIndex: number;
  } | null = null;

  const isCompatible = (trackKind: string, assetKind: string | undefined) => {
    if (!assetKind) return true;
    return trackKind === 'audio'
      ? assetKind === 'audio'
      : assetKind === 'video' || assetKind === 'image';
  };

  const assetMap = $derived(Object.fromEntries(assets.map((a: Asset) => [a.id, a])));

  const contentW = $derived(Math.max(getTimelineEnd() * ui.zoom + 28, ui.viewportW));
  const totalW = $derived(GUTTER_W + contentW);

  const ticks = $derived(() => {
    const interval = rulerInterval(ui.zoom);
    const maxT = (Math.ceil(getTimelineEnd() / interval) + 1) * interval;
    const arr: number[] = [];
    for (
      let t = Math.max(0, Math.floor(scrollX / ui.zoom / interval) - 1) * interval;
      t <= Math.min(maxT, (scrollX + ui.viewportW) / ui.zoom + interval);
      t += interval
    )
      arr.push(t);
    return arr;
  });

  // FIT button is "active" when the current zoom already shows the whole timeline.
  const atFit = $derived(Math.abs(ui.zoom / getFitZoom() - 1) < 0.01);

  function xToTime(clientX: number): number {
    if (!scrollRef) return 0;
    void scrollX;
    const r = scrollRef.getBoundingClientRect();
    return Math.max(0, (clientX - r.left - GUTTER_W + scrollRef.scrollLeft) / ui.zoom);
  }

  // Map clientY to track id, accounting for variable row heights (video = 2×)
  function yToTrackId(clientY: number): string | null {
    if (!scrollRef) return null;
    const r = scrollRef.getBoundingClientRect();
    const relY = clientY - r.top - RULER_H + scrollRef.scrollTop;
    let y = LANES_PAD;
    for (const track of doc.tracks) {
      const h = track.kind === 'video' ? VIDEO_LANE_H : LANE_H;
      if (relY >= y && relY < y + h) return track.id;
      y += h + LANE_GAP;
    }
    return null;
  }

  onMount(() => {
    const el = scrollRef!;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((ents) => {
      const width = ents[0].contentRect.width - GUTTER_W;
      if (width > 0) ui.viewportW = width;
    });
    ro.observe(el);
    ui.viewportW = el.clientWidth - GUTTER_W;
    return () => ro.disconnect();
  });

  // ── Pinch-to-zoom on touch ──────────────────────────────────────────────────
  onMount(() => {
    const el = scrollRef!;
    if (!el) return;
    let pinchRef: { dist: number; zoom: number } | null = null;

    function touchDist(a: Touch, b: Touch) {
      return Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
    }
    function onTouchStart(e: TouchEvent) {
      if (e.touches.length === 2) {
        pinchRef = { dist: touchDist(e.touches[0], e.touches[1]), zoom: ui.zoom };
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        anchorRef = { time: xToTime(midX), clientX: midX };
      }
    }
    function onTouchMove(e: TouchEvent) {
      if (e.touches.length !== 2 || !pinchRef) return;
      e.preventDefault();
      const d = touchDist(e.touches[0], e.touches[1]);
      zoomTo(pinchRef.zoom * (d / pinchRef.dist));
    }
    function onTouchEnd() {
      pinchRef = null;
    }
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  });

  onMount(() => {
    const el = scrollRef!;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const overRuler = rulerRowRef?.contains(e.target as Node);
      // ── Zoom ── Ctrl/Cmd+wheel anywhere, or a plain wheel over the ruler.
      if (e.ctrlKey || e.metaKey || (overRuler && !e.shiftKey)) {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0016);
        anchorRef = { time: xToTime(e.clientX), clientX: e.clientX };
        zoomTo(ui.zoom * factor);
        return;
      }
      // ── Horizontal pan ── Shift+wheel, or a plain vertical wheel when there's no
      // vertical overflow to consume it (so the mouse wheel pans the timeline).
      const canScrollY = el.scrollHeight - el.clientHeight > 1;
      if (e.shiftKey || !canScrollY) {
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (d !== 0) {
          el.scrollLeft += d;
          e.preventDefault();
        }
        return;
      }
      // Otherwise let the browser scroll natively (vertical + trackpad horizontal).
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  // ── Auto-follow the playhead ──
  // When the playhead moves out of the visible lane area (playback, stepping, or a
  // seek), page the view so it stays on screen. Depends ONLY on ui.playhead — zoom
  // is read untracked so this never fights the zoom-anchor effect above.
  $effect(() => {
    const ph = ui.playhead;
    if (!scrollRef) return;
    untrack(() => {
      const el = scrollRef!;
      const viewW = el.clientWidth - GUTTER_W; // visible lane width (px)
      if (viewW <= 0 || getTimelineEnd() * ui.zoom + 28 <= viewW) return;
      const x = ph * ui.zoom; // playhead x in lane content space
      const pad = 24;
      const left = el.scrollLeft;
      if (x < left + pad || x > left + viewW - pad) {
        // Place the playhead ~10% from the left edge for lookahead.
        const maxScroll = el.scrollWidth - el.clientWidth;
        el.scrollLeft = Math.max(0, Math.min(maxScroll, x - viewW * 0.1));
      }
    });
  });

  // scroll to keep anchor point after zoom
  $effect(() => {
    const z = ui.zoom;
    const pa = anchorRef;
    if (!pa || !scrollRef) return;
    const rect = scrollRef.getBoundingClientRect();
    scrollRef.scrollLeft = pa.time * z - (pa.clientX - rect.left - GUTTER_W);
    anchorRef = null;
  });

  onMount(() => {
    const listener = (e: Event) => navigation(e as CustomEvent<{ kind: string; zoom?: number }>);
    window.addEventListener('splice-navigation', listener);
    return () => window.removeEventListener('splice-navigation', listener);
  });
  function navigation(e: CustomEvent<{ kind: string; zoom?: number }>) {
    if (e.detail.kind === 'fit') fitTimeline();
    else zoomAtPlayhead(e.detail.zoom!);
  }

  function fitTimeline() {
    anchorRef = null;
    fit();
    if (scrollRef) scrollRef.scrollLeft = 0;
  }

  function zoomAtPlayhead(newZoom: number) {
    if (scrollRef) {
      const rect = scrollRef.getBoundingClientRect();
      anchorRef = {
        time: ui.playhead,
        clientX: rect.left + GUTTER_W + ui.playhead * ui.zoom - scrollRef.scrollLeft
      };
    }
    zoomTo(newZoom);
  }

  function startSeek(e: PointerEvent) {
    if (e.button !== 0) return;
    if (!e.isPrimary) return;
    clearPendingMarkerSeek();
    ui.scrubbing = true; // suspend the playback clock so the drag isn't overwritten
    let t0 = xToTime(e.clientX);
    if (!e.altKey) {
      const snap = snapToMarker(t0, doc.markers, ui.zoom, 8);
      if (snap.snapped) {
        t0 = snap.value;
        snapTime = snap.value;
      }
    }
    seek(t0);
    const pid = e.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      let t = xToTime(ev.clientX);
      if (!ev.altKey) {
        const snap = snapToMarker(t, doc.markers, ui.zoom, 8);
        if (snap.snapped) {
          t = snap.value;
          snapTime = snap.value;
        } else {
          snapTime = null;
        }
      } else {
        snapTime = null;
      }
      seek(t);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      ui.scrubbing = false; // release → playback re-cues from the drop point (App.svelte)
      snapTime = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  let draggingMarkerId = $state<string | null>(null);

  function startMarkerDrag(e: PointerEvent, marker: Marker) {
    if (e.button !== 0) return;
    if (!e.isPrimary) return;
    e.stopPropagation();
    clearPendingMarkerSeek();
    markerLongPressTriggered = false;
    const pid = e.pointerId;
    const startX = e.clientX;
    const initialTime = marker.time;
    let didMove = false;

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!didMove && Math.abs(ev.clientX - startX) > 4) {
        didMove = true;
        draggingMarkerId = marker.id;
        dispatch({ type: 'BEGIN_MARKER_DRAG' });
      }
      if (!didMove) return;

      let targetTime = xToTime(ev.clientX);
      // Snap to zero, playhead, other markers, and cut boundaries unless Alt is held
      if (!ev.altKey) {
        const snapTargets = [0, ui.playhead];
        for (const other of doc.markers) {
          if (other.id !== marker.id) snapTargets.push(other.time);
        }
        for (const c of doc.clips) {
          const iv = clipInterval(c);
          snapTargets.push(iv.start, iv.end);
        }
        const snapThresholdSec = 8 / ui.zoom;
        let closest: number | null = null;
        let minDiff = snapThresholdSec;
        for (const t of snapTargets) {
          const diff = Math.abs(t - targetTime);
          if (diff <= minDiff) {
            minDiff = diff;
            closest = t;
          }
        }
        if (closest !== null) {
          targetTime = closest;
          snapTime = closest;
        } else {
          snapTime = null;
        }
      } else {
        snapTime = null;
      }
      targetTime = Math.max(0, Math.min(getTimelineEnd(), Number(targetTime.toFixed(3))));
      dispatch({ type: 'MOVE_MARKER', id: marker.id, time: targetTime });
      seek(targetTime);
    };

    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      draggingMarkerId = null;
      snapTime = null;
      if (ev.type === 'pointercancel') {
        if (didMove) {
          dispatch({ type: 'CANCEL_MARKER_DRAG' });
          seek(initialTime);
        }
        return;
      }
      if (didMove) {
        dispatch({ type: 'COMMIT_MARKER_DRAG' });
      } else if (markerLongPressTriggered) {
        markerLongPressTriggered = false;
      } else if (ev.pointerType === 'touch') {
        seek(marker.time);
      } else {
        // Delay marker seek until the double-click window passes so click-to-seek
        // does not steal the edit gesture.
        pendingMarkerSeek = setTimeout(() => {
          pendingMarkerSeek = null;
          const current = doc.markers.find((m) => m.id === marker.id);
          if (current) seek(current.time);
        }, 250);
      }
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function markerLoopMenuItems(marker: Marker): MenuItem[] {
    return [
      {
        label: 'Loop to next marker',
        icon: 'loop',
        disabled: !nextMarker(doc.markers, marker.time),
        onClick: () => {
          const next = nextMarker(doc.markers, marker.time);
          if (next) loopBetweenMarkers(marker, next);
        }
      },
      {
        label: 'Set as loop start',
        icon: 'start',
        disabled: !canSetLoopEndpoint(marker, 'start'),
        onClick: () => setLoopEndpoint(marker, 'start')
      },
      {
        label: 'Set as loop end',
        icon: 'end',
        disabled: !canSetLoopEndpoint(marker, 'end'),
        onClick: () => setLoopEndpoint(marker, 'end')
      },
      ...(selectedRange || pendingEndpoint
        ? [
            {
              label: 'Clear loop range',
              icon: 'clear' as const,
              onClick: () => {
                ui.pendingLoopEndpoint = null;
                ui.loopMarkerIds = null;
                ui.loop = false;
              }
            }
          ]
        : [])
    ];
  }

  function openMarkerMenu(x: number, y: number, marker: Marker) {
    openMenu(x, y, [
      {
        label: 'Edit Marker…',
        icon: 'edit',
        onClick: () => {
          ui.editingMarkerId = marker.id;
        }
      },
      { divider: true },
      ...markerLoopMenuItems(marker),
      { divider: true },
      {
        colorPicker: {
          value: marker.color,
          onChange: (color) =>
            dispatch({ type: 'UPDATE_MARKER', id: marker.id, updates: { color } })
        }
      },
      { divider: true },
      {
        label: 'Delete Marker',
        icon: 'delete',
        danger: true,
        onClick: () => dispatch({ type: 'DELETE_MARKER', id: marker.id })
      }
    ]);
  }

  function laneTargets(trackId: string, excludeId?: string): number[] {
    const targets = [0, ui.playhead];
    for (const m of doc.markers) {
      targets.push(m.time);
    }
    doc.clips
      .filter((c: Clip) => c.trackId === trackId && c.id !== excludeId)
      .forEach((c: Clip) => {
        const iv = clipInterval(c);
        targets.push(iv.start, iv.end);
      });
    return targets;
  }

  function addMarkerAtPlayhead() {
    const near = findMarkerNear(doc.markers, ui.playhead, 8 / ui.zoom);
    if (near) {
      ui.editingMarkerId = near.id;
    } else {
      const newMarker: Marker = {
        id: uid('m'),
        time: Number(ui.playhead.toFixed(3)),
        label: '',
        color: nextMarkerColor(doc.markers)
      };
      dispatch({ type: 'ADD_MARKER', marker: newMarker });
      flash(newMarker.id);
    }
  }

  // Track add / mute go through these so the guide's "tracks" step latches done — it
  // stays complete even if the track is later removed.
  function addTrack(kind: 'video' | 'audio') {
    dispatch({ type: 'ADD_TRACK', kind });
    ui.tour.tracks = true;
  }
  function toggleMute(id: string) {
    dispatch({ type: 'TOGGLE_MUTE', id });
    ui.tour.tracks = true;
  }

  function handleMoveClip(clipId: string, newStart: number) {
    dispatch({ type: 'MOVE', clipId, newStart, baseClips: singleDragBase ?? undefined });
    ui.tour.moved = true;
  }

  function handleMoveToNewTrack(clipId: string, newStart: number) {
    dispatch({
      type: 'CREATE_TRACK_AND_MOVE',
      clipId,
      t: newStart,
      baseClips: singleDragBase ?? undefined
    });
    newTrackHint = null;
  }
  function timelineDropTarget(clientY: number, clientX: number): string | null {
    const zone = document.querySelector('.tl-new-track-zone')?.getBoundingClientRect();
    if (
      zone &&
      clientY >= zone.top &&
      clientY <= zone.bottom &&
      clientX >= zone.left &&
      clientX <= zone.right
    )
      return '__new__';
    return yToTrackId(clientY);
  }

  function handleMoveToTrack(clipId: string, newTrackId: string, newStart: number) {
    dispatch({
      type: 'MOVE_TO_TRACK',
      clipId,
      trackId: newTrackId,
      t: newStart,
      baseClips: singleDragBase ?? undefined
    });
    crossTrackHint = null;
    ui.tour.moved = true;
  }

  function handleTrimClip(clipId: string, inS: number, outS: number, ts: number) {
    dispatch({ type: 'TRIM', clipId, in: inS, out: outS, trackStart: ts });
  }

  function handleSelectClip(id: string, additive = false) {
    dispatch(additive ? { type: 'SELECT', id, additive: true } : { type: 'SELECT', id });
    ui.lastFocused = 'clip';
  }

  // ── Group drag ──────────────────────────────────────────────────────────────
  // Owned by the Timeline (not the Clip) so the interaction survives clips being
  // re-parented across lanes as they move tracks. A clip that's part of a
  // multi-selection delegates its mousedown here.
  function startGroupDrag(clientX: number, clientY: number, clipId: string) {
    const baseClips = doc.clips.map((c) => ({ ...c }));
    const ids = new Set(doc.selectedClipIds);
    const snap = doc.clips
      .filter((c: Clip) => ids.has(c.id))
      .map((c: Clip) => ({
        id: c.id,
        trackStart: c.trackStart,
        trackId: c.trackId,
        trackIndex: doc.tracks.findIndex((t) => t.id === c.trackId)
      }));
    const primary = doc.clips.find((c: Clip) => c.id === doc.selectedClipId);
    groupDrag = {
      snap,
      primaryIndex: primary ? doc.tracks.findIndex((t) => t.id === primary.trackId) : 0
    };
    let begun = false;

    const move = (ev: PointerEvent) => {
      if (!begun && (Math.abs(ev.clientX - clientX) > 2 || Math.abs(ev.clientY - clientY) > 4)) {
        begun = true;
        dispatch({ type: 'BEGIN' });
        ui.tour.moved = true;
      }
      if (!begun || !groupDrag) return;
      groupMove(ev.clientX - clientX, ev.clientY, baseClips, ev.altKey);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (begun && ev.type === 'pointercancel') dispatch({ type: 'RESTORE_DRAG', baseClips });
      // A click without a drag collapses the multi-selection to just this clip.
      if (!begun) dispatch({ type: 'SELECT', id: clipId });
      groupDrag = null;
      snapTime = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function groupMove(dx: number, clientY: number, baseClips: Clip[], bypass = false) {
    if (!groupDrag) return;
    const snap = groupDrag.snap;
    let dt = dx / ui.zoom;
    snapTime = null;
    if (!bypass) {
      let best = 10 / ui.zoom;
      let correction = 0;
      const selected = new Set(snap.map((s) => s.id));
      const targets = [0, ui.playhead, ...doc.markers.map((m) => m.time)];
      for (const c of baseClips) {
        if (!selected.has(c.id)) {
          const iv = clipInterval(c);
          targets.push(iv.start, iv.end);
        }
      }
      for (const c of baseClips.filter((c) => selected.has(c.id))) {
        const iv = clipInterval(c);
        for (const edge of [iv.start, iv.end])
          for (const target of targets) {
            const delta = target - (edge + dt);
            if (Math.abs(delta) <= best && snap.every((s) => s.trackStart + dt + delta >= 0)) {
              best = Math.abs(delta);
              correction = delta;
              snapTime = target;
            }
          }
      }
      dt += correction;
    }
    const minStart = Math.min(...snap.map((s) => s.trackStart));
    if (minStart + dt < 0) dt = -minStart; // keep the earliest clip at >= 0

    // Vertical track shift, taken from the primary clip and clamped so every clip
    // stays within the track range.
    const overId = yToTrackId(clientY);
    let dTrack = 0;
    if (overId) {
      const overIdx = doc.tracks.findIndex((t) => t.id === overId);
      if (overIdx >= 0) dTrack = overIdx - groupDrag.primaryIndex;
    }
    const minIdx = Math.min(...snap.map((s) => s.trackIndex));
    const maxIdx = Math.max(...snap.map((s) => s.trackIndex));
    if (minIdx + dTrack < 0) dTrack = -minIdx;
    if (maxIdx + dTrack > doc.tracks.length - 1) dTrack = doc.tracks.length - 1 - maxIdx;
    // Only shift tracks if every destination is kind-compatible; else stay put.
    if (dTrack !== 0) {
      const ok = snap.every((s) => {
        const dest = doc.tracks[s.trackIndex + dTrack];
        const kind = assetMap[doc.clips.find((c: Clip) => c.id === s.id)?.sourceId ?? '']?.kind;
        return dest && isCompatible(dest.kind, kind);
      });
      if (!ok) dTrack = 0;
    }

    const moves = snap.map((s) => ({
      id: s.id,
      trackStart: Math.max(0, s.trackStart + dt),
      trackId: doc.tracks[s.trackIndex + dTrack].id
    }));
    dispatch({ type: 'MOVE_MANY', moves, baseClips });
  }

  // ── Marquee (rubber-band) selection ──────────────────────────────────────────
  function contentXY(clientX: number, clientY: number): { x: number; y: number } {
    const r = contentRef.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  }

  // Clip ids intersecting a content-space rectangle (tracks by row, time by x).
  function clipsInRect(minX: number, minY: number, maxX: number, maxY: number): string[] {
    const t0 = Math.max(0, (minX - GUTTER_W) / ui.zoom);
    const t1 = Math.max(0, (maxX - GUTTER_W) / ui.zoom);
    const hit = new Set<string>();
    let y = RULER_H + LANES_PAD;
    for (const track of doc.tracks) {
      const h = track.kind === 'video' ? VIDEO_LANE_H : LANE_H;
      if (maxY >= y && minY <= y + h) hit.add(track.id);
      y += h + LANE_GAP;
    }
    return doc.clips
      .filter((c: Clip) => {
        if (!hit.has(c.trackId)) return false;
        const iv = clipInterval(c);
        return iv.start < t1 && iv.end > t0;
      })
      .map((c: Clip) => c.id);
  }

  // Empty-lane pointerdown: drag = marquee select (mouse only), click/tap = seek + clear selection.
  function startLaneSelect(e: PointerEvent) {
    if (e.button !== 0) return;
    if (!e.isPrimary) return;
    const startX = e.clientX,
      startY = e.clientY;
    const origin = contentXY(startX, startY);
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const base = additive ? doc.selectedClipIds.slice() : [];
    let dragged = false;
    const pid = e.pointerId;
    // Marquee selection is mouse-only; on touch, any move just seeks.
    const isTouch = e.pointerType === 'touch';

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (!dragged && (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3))
        dragged = true;
      if (!dragged || isTouch) return;
      const cur = contentXY(ev.clientX, ev.clientY);
      marquee = { x0: origin.x, y0: origin.y, x1: cur.x, y1: cur.y };
      const ids = clipsInRect(
        Math.min(origin.x, cur.x),
        Math.min(origin.y, cur.y),
        Math.max(origin.x, cur.x),
        Math.max(origin.y, cur.y)
      );
      dispatch({ type: 'SELECT', ids: additive ? Array.from(new Set([...base, ...ids])) : ids });
      if (ids.length) ui.lastFocused = 'clip';
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!dragged || isTouch) {
        let t = xToTime(startX);
        if (!e.altKey) {
          const snap = snapToMarker(t, doc.markers, ui.zoom, 8);
          if (snap.snapped) t = snap.value;
        }
        seek(t);
        if (!additive) dispatch({ type: 'SELECT', id: null });
      }
      marquee = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function handleSplit(clipId: string, t: number) {
    dispatch({ type: 'SPLIT', clipId, t });
  }

  function handleDuplicate(clipId: string) {
    const newId = uid('c');
    dispatch({ type: 'DUPLICATE', id: newId, clipId });
    flash(newId);
  }

  function handleDelete(leaveGap: boolean) {
    dispatch({ type: 'DELETE', leaveGap });
  }

  let singleDragBase: Clip[] | null = null;
  function handleBeginDrag() {
    singleDragBase = doc.clips.map((c) => ({ ...c }));
    dispatch({ type: 'BEGIN' });
  }
  function handleEndDrag(canceled = false) {
    if (canceled && singleDragBase) dispatch({ type: 'RESTORE_DRAG', baseClips: singleDragBase });
    singleDragBase = null;
  }

  function handleTrimStart() {
    dispatch({ type: 'BEGIN_TRIM' });
  }

  function handleTrimEnd(canceled = false) {
    dispatch({ type: canceled ? 'CANCEL_TRIM' : 'COMMIT_TRIM' });
    snapTime = null;
  }
  function handleSnapHint(t: number | null) {
    snapTime = t;
  }

  function handleCrossTrackHint(hint: { trackId: string; px: number } | null) {
    if (hint?.trackId === '__new__') {
      const clip = doc.clips.find((c) => c.id === doc.selectedClipId);
      newTrackHint = doc.tracks.find((t) => t.id === clip?.trackId)?.kind ?? 'video';
      crossTrackHint = null;
    } else {
      newTrackHint = null;
      crossTrackHint = hint;
    }
  }

  // Inline track rename
  function startRenameTrack(track: { id: string; name: string }) {
    editingTrackId = track.id;
    editingTrackName = track.name;
    // Focus the input on next tick
    setTimeout(() => editInput?.focus(), 0);
  }

  function commitRename() {
    if (editingTrackId && editingTrackName.trim()) {
      dispatch({
        type: 'RENAME_TRACK',
        id: editingTrackId,
        name: editingTrackName.trim().slice(0, 16)
      });
    }
    editingTrackId = null;
  }

  function cancelRename() {
    editingTrackId = null;
  }

  function onRenameKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitRename();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelRename();
    }
  }

  // Coordinate-based openers shared by right-click (desktop) and long-press (touch).
  function openTrackMenu(x: number, y: number, t: { id: string; name: string; muted: boolean }) {
    const idx = doc.tracks.findIndex((x) => x.id === t.id);
    openMenu(x, y, [
      { label: 'Rename track', onClick: () => startRenameTrack(t) },
      {
        label: t.muted ? 'Unmute track' : 'Mute track',
        hint: 'M',
        onClick: () => toggleMute(t.id)
      },
      { divider: true },
      {
        label: 'Move track up',
        disabled: idx <= 0,
        onClick: () => dispatch({ type: 'MOVE_TRACK', id: t.id, dir: 'up' })
      },
      {
        label: 'Move track down',
        disabled: idx >= doc.tracks.length - 1,
        onClick: () => dispatch({ type: 'MOVE_TRACK', id: t.id, dir: 'down' })
      },
      { divider: true },
      { label: 'Add video track', onClick: () => addTrack('video') },
      { label: 'Add audio track', onClick: () => addTrack('audio') },
      { divider: true },
      {
        label: 'Remove track',
        danger: true,
        disabled: doc.tracks.length <= 1,
        onClick: () => dispatch({ type: 'REMOVE_TRACK', id: t.id })
      }
    ]);
  }
  function trackMenu(e: MouseEvent, t: { id: string; name: string; muted: boolean }) {
    e.preventDefault();
    e.stopPropagation();
    openTrackMenu(e.clientX, e.clientY, t);
  }

  function openPlayheadMenu(x: number, y: number) {
    const near = findMarkerNear(doc.markers, ui.playhead, 8 / ui.zoom);
    openMenu(x, y, [
      near
        ? {
            label: `Edit marker "${near.label || 'Marker'}"`,
            hint: 'M',
            onClick: () => {
              ui.editingMarkerId = near.id;
            }
          }
        : {
            label: `Add marker at playhead (${formatRuler(ui.playhead)})`,
            hint: 'M',
            onClick: () => addMarkerAtPlayhead()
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
      ...(near ? markerLoopMenuItems(near) : []),
      { divider: true },
      {
        label: 'Split selected at playhead',
        hint: 'S',
        disabled: !doc.clips.some((c) => c.id === doc.selectedClipId && canSplit(c, ui.playhead)),
        onClick: () => {
          if (doc.selectedClipId) {
            dispatch({ type: 'SPLIT', clipId: doc.selectedClipId, t: ui.playhead });
          }
        }
      },
      {
        label: 'Paste at playhead',
        hint: '⌘V',
        disabled: !hasClipboard(),
        onClick: () => dispatch({ type: 'PASTE', playhead: ui.playhead })
      },
      ...(doc.markers.length
        ? [
            { divider: true },
            {
              label: 'Clear all markers',
              danger: true,
              onClick: () => dispatch({ type: 'CLEAR_MARKERS' })
            }
          ]
        : [])
    ]);
  }

  function openBgMenu(x: number, y: number) {
    const clickTime = xToTime(x);
    const snap = snapToMarker(clickTime, doc.markers, ui.zoom, 8);
    const targetTime = snap.snapped ? snap.value : Number(clickTime.toFixed(3));
    const near = snap.snapped ? snap.marker : findMarkerNear(doc.markers, targetTime, 8 / ui.zoom);
    const isNearPlayhead = Math.abs(targetTime - ui.playhead) * ui.zoom <= 10;

    const markerActions = [];
    if (near) {
      markerActions.push({
        label: `Edit marker "${near.label || 'Marker'}"`,
        hint: 'M',
        onClick: () => {
          ui.editingMarkerId = near.id;
        }
      });
      markerActions.push({
        label: 'Delete marker',
        hint: 'Alt+M',
        danger: true,
        onClick: () => dispatch({ type: 'DELETE_MARKER', id: near.id })
      });
    } else {
      markerActions.push({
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
          flash(newMarker.id);
        }
      });
      if (!isNearPlayhead) {
        markerActions.push({
          label: `Add marker at playhead (${formatRuler(ui.playhead)})`,
          onClick: () => addMarkerAtPlayhead()
        });
      }
    }

    openMenu(x, y, [
      ...markerActions,
      ...(doc.markers.length
        ? [
            {
              label: 'Clear all markers',
              danger: true,
              onClick: () => dispatch({ type: 'CLEAR_MARKERS' })
            }
          ]
        : []),
      { divider: true },
      { label: 'Add video track', onClick: () => addTrack('video') },
      { label: 'Add audio track', onClick: () => addTrack('audio') },
      { divider: true },
      { label: 'Fit to window', hint: 'F', onClick: fit },
      { label: 'Reset edit', danger: true, onClick: () => dispatch({ type: 'RESET' }) }
    ]);
  }
  function bgMenu(e: MouseEvent) {
    e.preventDefault();
    openBgMenu(e.clientX, e.clientY);
  }

  function onLaneDragOver(e: DragEvent, trackId: string, trackKind: string) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    const da = (window as any)._dragAsset as Asset | undefined;
    const compatible = isCompatible(trackKind, da?.kind);
    const suggestKind = da ? (da.kind === 'audio' ? 'audio' : 'video') : null;
    let t = xToTime(e.clientX);
    if (!e.altKey) {
      const snap = snapToMarker(t, doc.markers, ui.zoom, 8);
      if (snap.snapped) t = snap.value;
    }
    dropHint = { trackId, px: t * ui.zoom, compatible, suggestKind };
  }

  function onLaneDragLeave(e: DragEvent) {
    if (!(e.relatedTarget && (e.currentTarget as Element).contains(e.relatedTarget as Node))) {
      dropHint = null;
    }
  }

  function onLaneDrop(e: DragEvent, trackId: string, trackKind: string) {
    dropHint = null;
    const id = e.dataTransfer?.getData('text/asset-id');
    if (!id) return;
    e.preventDefault();
    const da = (window as any)._dragAsset as Asset | undefined;
    const assetObj = assets.find((a: Asset) => a.id === id);
    if (!assetObj || assetObj.missing) return;
    let t = xToTime(e.clientX);
    if (!e.altKey) {
      const snap = snapToMarker(t, doc.markers, ui.zoom, 8);
      if (snap.snapped) t = snap.value;
    }
    if (!da || isCompatible(trackKind, da.kind)) {
      const newId = uid('c');
      dispatch({ type: 'DROP', id: newId, asset: assetObj, t, trackId });
      flash(newId);
    } else {
      const newId = uid('c');
      const kind = da.kind === 'audio' ? 'audio' : 'video';
      dispatch({
        type: 'CREATE_TRACK_AND_DROP',
        id: newId,
        asset: assetObj,
        t,
        kind
      });
      flash(newId);
    }
  }

  function onNewTrackDragOver(e: DragEvent) {
    const da = (window as any)._dragAsset as Asset | undefined;
    if (!da) return;
    e.preventDefault();
    newTrackHint = da.kind === 'audio' ? 'audio' : 'video';
  }
  function onNewTrackDragLeave(e: DragEvent) {
    if (!(e.relatedTarget && (e.currentTarget as Element).contains(e.relatedTarget as Node))) {
      newTrackHint = null;
    }
  }
  function onNewTrackDrop(e: DragEvent) {
    newTrackHint = null;
    const id = e.dataTransfer?.getData('text/asset-id');
    if (!id) return;
    e.preventDefault();
    const da = (window as any)._dragAsset as Asset | undefined;
    const assetObj = assets.find((a: Asset) => a.id === id);
    if (!assetObj || assetObj.missing) return;
    const kind = da ? (da.kind === 'audio' ? 'audio' : 'video') : 'video';
    const newId = uid('c');
    let t = xToTime(e.clientX);
    if (!e.altKey) {
      const snap = snapToMarker(t, doc.markers, ui.zoom, 8);
      if (snap.snapped) t = snap.value;
    }
    dispatch({
      type: 'CREATE_TRACK_AND_DROP',
      id: newId,
      asset: assetObj,
      t,
      kind
    });
    flash(newId);
  }

  const sortedClips = $derived(
    doc.clips.slice().sort((a: Clip, b: Clip) => a.trackStart - b.trackStart)
  );
</script>

<section class="timeline">
  <div class="tl-toolbar">
    <div class="tl-tools">
      <button
        aria-pressed={ui.bladeMode}
        class="btn btn--mono{ui.bladeMode ? ' is-active' : ''}"
        onclick={() => {
          ui.bladeMode = !ui.bladeMode;
          ui.deleteMode = false;
        }}
        data-tip="Cut tool ( B ) — click to turn on, then click a clip to cut. Alt bypasses snapping. Click CUT again or press Esc to exit."
        ><Scissors size={14} aria-hidden="true" /> CUT</button
      >
      <button
        class="btn btn--mono mobile-hide"
        onclick={() => {
          if (doc.selectedClipId)
            dispatch({ type: 'SPLIT', clipId: doc.selectedClipId, t: ui.playhead });
        }}
        disabled={!doc.clips.some((c) => c.id === doc.selectedClipId && canSplit(c, ui.playhead))}
        data-tip="Split selected clip at playhead ( S )"
        ><SplitSquareHorizontal size={14} aria-hidden="true" /> SPLIT</button
      >
      <button
        aria-pressed={ui.deleteMode}
        class="btn btn--mono btn--danger-ghost{ui.deleteMode ? ' is-active' : ''}"
        onclick={(e) => {
          if (e.altKey) {
            dispatch({ type: 'DELETE', leaveGap: true });
            return;
          }
          ui.deleteMode = !ui.deleteMode;
          ui.bladeMode = false;
        }}
        data-tip="Delete tool — click to turn on, then left-click a clip to delete and close the gap. Shift-click keeps the space. Click DELETE again or press Esc to exit. Alt-click this button deletes the selection and keeps the space."
        ><Trash2 size={14} aria-hidden="true" /> DELETE</button
      >
      <button
        class="btn btn--mono mobile-hide"
        onclick={addMarkerAtPlayhead}
        data-tip="Add marker at playhead ( M )"
        ><BookmarkPlus size={14} aria-hidden="true" /> MARKER</button
      >
      <button
        class="btn btn--mono"
        aria-label="Previous marker"
        onclick={() => jumpMarker(-1)}
        disabled={!getPreviousNavigationMarker()}
        data-tip="Previous marker ( Alt+Shift+M )"><ChevronLeft size={14} /> M</button
      >
      <button
        class="btn btn--mono"
        aria-label="Next marker"
        onclick={() => jumpMarker(1)}
        disabled={!nextMarker(doc.markers, ui.playhead)}
        data-tip="Next marker ( Shift+M )">M <ChevronRight size={14} /></button
      >
      <div class="tl-range-controls">
        <button
          class="btn btn--mono loop-markers{ui.loopMarkerIds ? ' is-selected' : ''}"
          aria-label={ui.loopMarkerIds ? 'Clear loop range' : 'Loop section between markers'}
          aria-pressed={!!loopRange}
          disabled={!ui.loopMarkerIds && (!sectionStart || !sectionEnd)}
          onclick={() => {
            if (ui.loopMarkerIds) {
              ui.loopMarkerIds = null;
              ui.pendingLoopEndpoint = null;
              ui.loop = false;
            } else if (sectionStart && sectionEnd) loopBetweenMarkers(sectionStart, sectionEnd);
          }}
          data-tip={ui.loopMarkerIds
            ? 'Exit marker loop and return to the full timeline'
            : sectionStart && sectionEnd
              ? `Loop between markers: ${formatRuler(sectionStart.time)} → ${formatRuler(sectionEnd.time)}`
              : 'Add two markers and place the playhead between them to select a loop'}
          ><span class="loop-markers-icon"
            >{#if ui.loopMarkerIds}<X size={14} />{:else}<Repeat size={14} />{/if}</span
          > LOOP MARKERS</button
        >
      </div>
      <span class="tl-div mobile-hide"></span>
      <button
        class="btn btn--mono mobile-hide"
        onclick={() => addTrack('video')}
        data-tip="Add a new video track"><Plus size={14} /> VIDEO TRACK</button
      >
      <button
        class="btn btn--mono mobile-hide"
        onclick={() => addTrack('audio')}
        data-tip="Add a new audio track"><Plus size={14} /> AUDIO TRACK</button
      >
    </div>
    <div class="tl-zoom">
      <button
        class="btn btn--icon"
        onclick={() => zoomAtPlayhead(ui.zoom / 1.3)}
        disabled={ui.zoom <= getZoomMin()}
        aria-label="Zoom out"
        data-tip="Zoom out ( − )"><ZoomOut size={14} /></button
      >
      <button
        class="btn btn--icon"
        onclick={() => zoomAtPlayhead(ui.zoom * 1.3)}
        disabled={ui.zoom >= zoomMax}
        aria-label="Zoom in"
        data-tip="Zoom in ( + )"><ZoomIn size={14} /></button
      >
      <button
        class="btn btn--icon{atFit ? ' is-active' : ''}"
        onclick={fitTimeline}
        data-tip="Fit whole timeline ( F )">FIT</button
      >
    </div>
  </div>

  <div class="tl-body">
    <TimelineScrollbars viewport={scrollRef} />
    {#if pendingEndpoint}
      <div class="tl-loop-hint">
        <span role="status"
          >Loop {ui.pendingLoopEndpoint?.edge}: {endpointDescription(pendingEndpoint)}
          — choose {ui.pendingLoopEndpoint?.edge === 'start' ? 'an end' : 'a start'} marker</span
        >
        <button
          class="btn btn--icon"
          aria-label="Cancel loop selection"
          onclick={() => {
            ui.pendingLoopEndpoint = null;
          }}><X size={14} /></button
        >
      </div>
    {/if}
    <div class="tl-loop-edges">
      {#each [loopStart, loopEnd] as endpoint, index}
        {#if endpoint && (endpoint.time * ui.zoom < scrollX || endpoint.time * ui.zoom > scrollX + ui.viewportW)}
          <button
            class="tl-loop-edge{endpoint.time * ui.zoom < scrollX ? ' is-left' : ' is-right'}"
            class:is-muted={!ui.loop || !!pendingEndpoint}
            aria-label="Show loop {index === 0 ? 'start' : 'end'}: {endpointDescription(endpoint)}"
            data-tip="Loop {index === 0 ? 'start' : 'end'}: {endpointDescription(endpoint)}"
            onclick={() => revealEndpoint(endpoint)}
            >{#if endpoint.time * ui.zoom < scrollX}<ChevronLeft size={12} />{:else}<ChevronRight
                size={12}
              />{/if}{index === 0 ? 'IN' : 'OUT'}</button
          >
        {/if}
      {/each}
    </div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      id="timeline-viewport"
      class="tl-scroll"
      bind:this={scrollRef}
      onscroll={() => {
        scrollX = scrollRef!.scrollLeft;
      }}
    >
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="tl-content{ui.bladeMode ? ' is-blade' : ''}{ui.deleteMode ? ' is-delete' : ''}"
        style="width:{totalW}px"
        bind:this={contentRef}
        oncontextmenu={bgMenu}
        use:longpress={(x, y, target) => {
          // Clips and track heads have their own long-press menus; only open the
          // background menu when the press lands on empty timeline space.
          const el = target as HTMLElement | null;
          if (el?.closest('.clip, .track-head, .tl-marker, .playhead-grip')) return;
          openBgMenu(x, y);
        }}
      >
        <!-- sticky ruler row -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="tl-ruler-row" bind:this={rulerRowRef}>
          <div class="tl-gutter-corner"></div>
          <div
            class="tl-ruler"
            style="height:{RULER_H}px"
            onpointerdown={startSeek}
            oncontextmenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const t = xToTime(e.clientX);
              const near = findMarkerNear(doc.markers, t, 8 / ui.zoom);
              const isNearPlayhead = Math.abs(t - ui.playhead) * ui.zoom <= 8;
              openMenu(e.clientX, e.clientY, [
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
                        : `Add marker at ${formatRuler(t)}`,
                      hint: 'M',
                      onClick: () => {
                        const newMarker: Marker = {
                          id: uid('m'),
                          time: isNearPlayhead
                            ? Number(ui.playhead.toFixed(3))
                            : Number(t.toFixed(3)),
                          label: '',
                          color: nextMarkerColor(doc.markers)
                        };
                        dispatch({ type: 'ADD_MARKER', marker: newMarker });
                        flash(newMarker.id);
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
                ...(doc.markers.length
                  ? [
                      {
                        label: 'Clear all markers',
                        danger: true,
                        onClick: () => dispatch({ type: 'CLEAR_MARKERS' })
                      }
                    ]
                  : [])
              ]);
            }}
          >
            {#if selectedRange}
              <div
                class="tl-loop-range"
                class:is-muted={!ui.loop}
                style="left:{selectedRange.start * ui.zoom}px;width:{(selectedRange.end -
                  selectedRange.start) *
                  ui.zoom}px"
                aria-label="Loop range"
              ></div>
            {/if}
            {#each ticks() as t (t)}
              <div class="tick" style="left:{t * ui.zoom}px">
                <span class="tick-label mono">{formatRuler(t)}</span>
              </div>
            {/each}

            {#each doc.markers as marker (marker.id)}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div
                class="tl-marker{draggingMarkerId === marker.id ? ' is-dragging' : ''}"
                class:is-loop-start={loopStart?.id === marker.id}
                class:is-loop-end={loopEnd?.id === marker.id}
                class:is-loop-muted={!ui.loop || !!pendingEndpoint}
                role="button"
                tabindex="0"
                aria-label="{endpointDescription(marker)}{loopStart?.id === marker.id
                  ? ' · Loop start'
                  : loopEnd?.id === marker.id
                    ? ' · Loop end'
                    : ''}"
                onkeydown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ' || e.key === 'ContextMenu') {
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    openMarkerMenu(rect.left, rect.bottom, marker);
                  }
                }}
                style="left:{marker.time * ui.zoom}px;{inGutter(marker.time)
                  ? 'visibility:hidden;'
                  : ''}"
                data-tip="{loopStart?.id === marker.id
                  ? 'Loop start · '
                  : loopEnd?.id === marker.id
                    ? 'Loop end · '
                    : ''}{marker.label
                  ? marker.label + ' · '
                  : ''}Click to seek · double-click to edit · drag to move"
                onpointerdown={(e) => startMarkerDrag(e, marker)}
                ondblclick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  clearPendingMarkerSeek();
                  ui.editingMarkerId = marker.id;
                }}
                oncontextmenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openMarkerMenu(e.clientX, e.clientY, marker);
                }}
                use:longpress={(x, y) => {
                  markerLongPressTriggered = true;
                  openMarkerMenu(x, y, marker);
                }}
              >
                <div class="tl-marker-flag marker--{marker.color ?? 'cyan'}"></div>
                {#if loopStart?.id === marker.id || loopEnd?.id === marker.id}
                  <span class="tl-loop-badge mono"
                    >{loopStart?.id === marker.id ? 'IN' : 'OUT'}</span
                  >
                {:else if marker.label}
                  <span class="tl-marker-label mono">{marker.label}</span>
                {/if}
              </div>
            {/each}
          </div>
        </div>

        <!-- track rows -->
        <div class="tl-tracks" style="padding:{LANES_PAD}px 0;gap:{LANE_GAP}px">
          {#each doc.tracks as track (track.id)}
            <div
              class="tl-track-row"
              style="height:{track.kind === 'video' ? VIDEO_LANE_H : LANE_H}px"
            >
              <!-- track header (sticky left) -->
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div
                class="track-head{track.muted ? ' is-muted' : ''}"
                oncontextmenu={(e) => trackMenu(e, track)}
                use:longpress={(x, y) => openTrackMenu(x, y, track)}
              >
                <div class="track-head-top">
                  {#if editingTrackId === track.id}
                    <input
                      class="track-name-input mono"
                      bind:this={editInput}
                      bind:value={editingTrackName}
                      onblur={commitRename}
                      onkeydown={onRenameKey}
                      maxlength={16}
                    />
                  {:else}
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <div
                      class="track-name mono-caps"
                      data-tip="Double-click to rename · right-click or long-press for options"
                      ondblclick={() => startRenameTrack(track)}
                    >
                      {track.name}
                    </div>
                  {/if}
                  <span class="track-kind mono{track.kind === 'audio' ? ' is-aud' : ''}">
                    {track.kind === 'audio' ? 'AUD' : 'VID'}
                  </span>
                </div>
                <div class="track-ctl">
                  <button
                    class="th-btn{track.muted ? ' is-on' : ''}"
                    data-tip={track.muted ? 'Unmute track' : 'Mute track'}
                    aria-label={track.muted ? 'Unmute track' : 'Mute track'}
                    aria-pressed={track.muted}
                    onclick={() => toggleMute(track.id)}
                    >{#if track.muted}<VolumeX size={14} aria-hidden="true" />{:else}<Volume2
                        size={14}
                        aria-hidden="true"
                      />{/if}</button
                  >
                  <button
                    class="th-btn th-del"
                    aria-label={`Remove ${track.name}`}
                    data-tip="Remove track"
                    disabled={doc.tracks.length <= 1}
                    onclick={() => dispatch({ type: 'REMOVE_TRACK', id: track.id })}
                    ><X size={14} aria-hidden="true" /></button
                  >
                </div>
              </div>

              <!-- lane -->
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div
                class="tl-lane{track.muted ? ' is-muted' : ''}{crossTrackHint?.trackId === track.id
                  ? ' is-cross-target'
                  : ''}"
                onpointerdown={startLaneSelect}
                ondragover={(e) => onLaneDragOver(e, track.id, track.kind)}
                ondragleave={onLaneDragLeave}
                ondrop={(e) => onLaneDrop(e, track.id, track.kind)}
              >
                {#each sortedClips.filter((c: Clip) => c.trackId === track.id) as clip (clip.id)}
                  <ClipComponent
                    {clip}
                    viewLeft={scrollX}
                    viewWidth={ui.viewportW}
                    asset={assetMap[clip.sourceId] ?? null}
                    selected={doc.selectedClipIds.includes(clip.id)}
                    selectedCount={doc.selectedClipIds.length}
                    trackKind={track.kind}
                    otherClips={doc.clips.filter((c: Clip) => c.trackId === track.id)}
                    onSelect={handleSelectClip}
                    onGroupDragStart={startGroupDrag}
                    onMove={handleMoveClip}
                    onMoveToTrack={handleMoveToTrack}
                    onMoveToNewTrack={handleMoveToNewTrack}
                    onTrim={handleTrimClip}
                    onTrimStart={handleTrimStart}
                    onTrimEnd={handleTrimEnd}
                    onBeginDrag={handleBeginDrag}
                    onEndDrag={handleEndDrag}
                    onSplit={handleSplit}
                    onDuplicate={handleDuplicate}
                    onDelete={handleDelete}
                    onCrossTrackHint={handleCrossTrackHint}
                    onSnapHint={handleSnapHint}
                    {xToTime}
                    yToTrackId={timelineDropTarget}
                    canDropTrack={(tid) =>
                      isCompatible(
                        doc.tracks.find((t) => t.id === tid)?.kind ?? '',
                        track.kind === 'audio' ? 'audio' : assetMap[clip.sourceId]?.kind
                      )}
                    targets={laneTargets(track.id, clip.id)}
                  />
                {/each}

                {#if dropHint && dropHint.trackId === track.id && dropHint.compatible}
                  <div class="drop-hint" style="left:{dropHint.px}px"></div>
                {/if}
                {#if dropHint && dropHint.trackId === track.id && !dropHint.compatible}
                  <div class="lane-incompat-hint">
                    <span class="mono"
                      >↓ CREATES NEW {(dropHint.suggestKind || '').toUpperCase()} TRACK</span
                    >
                  </div>
                {/if}
                {#if crossTrackHint?.trackId === track.id}
                  <div class="cross-track-hint" style="left:{crossTrackHint.px}px"></div>
                {/if}
              </div>
            </div>
          {/each}
        </div>

        <!-- new track drop zone row -->
        <div class="tl-new-track-zone-row">
          <div class="tl-gutter-corner tl-gutter-corner--bottom">
            <button
              class="tl-add-track-btn"
              onclick={() => addTrack('video')}
              aria-label="Add video track"
              data-tip="Add a new video track"
              ><Plus size={12} aria-hidden="true" /><Video size={14} aria-hidden="true" /></button
            ><button
              class="tl-add-track-btn"
              onclick={() => addTrack('audio')}
              aria-label="Add audio track"
              data-tip="Add a new audio track"
              ><Plus size={12} aria-hidden="true" /><AudioLines
                size={14}
                aria-hidden="true"
              /></button
            >
          </div>
          <div
            class="tl-new-track-zone{newTrackHint ? ' is-hinted' : ''}"
            ondragover={onNewTrackDragOver}
            ondragleave={onNewTrackDragLeave}
            ondrop={onNewTrackDrop}
          >
            <div class="tl-new-track-label mono">
              {newTrackHint
                ? `+ CREATE NEW ${newTrackHint.toUpperCase()} TRACK`
                : '+ DROP HERE TO CREATE A NEW TRACK'}
            </div>
          </div>
        </div>

        <!-- playhead -->
        <div
          class="playhead"
          style="left:{GUTTER_W + ui.playhead * ui.zoom}px{inGutter(ui.playhead)
            ? ';visibility:hidden'
            : ''}"
        >
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="playhead-grip"
            data-tip="Playhead cursor · right-click to add marker or edit"
            onpointerdown={(e) => {
              if (e.button === 0) {
                e.stopPropagation();
                startSeek(e);
              }
            }}
            oncontextmenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openPlayheadMenu(e.clientX, e.clientY);
            }}
            use:longpress={(x, y) => openPlayheadMenu(x, y)}
          ></div>
          <div class="playhead-line"></div>
        </div>

        {#if marquee}
          <div
            class="tl-marquee"
            style="position:absolute; z-index:6; pointer-events:none; left:{Math.min(
              marquee.x0,
              marquee.x1
            )}px; top:{Math.min(marquee.y0, marquee.y1)}px; width:{Math.abs(
              marquee.x1 - marquee.x0
            )}px; height:{Math.abs(
              marquee.y1 - marquee.y0
            )}px; border:1px solid var(--accent, #4a9eff); background:color-mix(in srgb, var(--accent, #4a9eff) 16%, transparent)"
          ></div>
        {/if}

        {#if snapTime != null && !inGutter(snapTime)}
          <div class="snap-guide" style="left:{GUTTER_W + snapTime * ui.zoom}px"></div>
        {/if}

        {#if project.settings.duration > 0 && !inGutter(getDuration())}
          <div
            class="seq-end-marker"
            style="left:{GUTTER_W + getDuration() * ui.zoom}px"
            data-tip="Sequence end — export stops here"
          ></div>
        {/if}

        {#each doc.markers as marker (marker.id)}
          {#if !inGutter(marker.time)}
            <div
              class="tl-marker-line marker--{marker.color ?? 'cyan'}"
              style="left:{GUTTER_W + marker.time * ui.zoom}px"
            ></div>
          {/if}
        {/each}
      </div>
    </div>
  </div>
</section>
