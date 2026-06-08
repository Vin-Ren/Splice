<script lang="ts">
  import { posterColor, clipDur, clipInterval, snapValue, clampToGap, type Clip, type Asset, type Interval } from '../utils/helpers.js';
  import { ui, openMenu } from '../state/ui.svelte.js';

  interface Props {
    clip: Clip;
    asset: Asset | null;
    selected: boolean;
    trackKind: 'video' | 'audio';
    otherClips: Clip[];
    onSelect: (id: string) => void;
    onMove: (id: string, newStart: number) => void;
    onMoveToTrack: (clipId: string, newTrackId: string, newStart: number) => void;
    onTrim: (id: string, inS: number, outS: number, ts: number) => void;
    onTrimStart: () => void;
    onTrimEnd: () => void;
    onBeginDrag: () => void;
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
    clip, asset, selected, trackKind, otherClips,
    onSelect, onMove, onMoveToTrack, onTrim, onTrimStart, onTrimEnd, onBeginDrag, onSplit,
    onDuplicate, onDelete, onCrossTrackHint, onSnapHint, xToTime, yToTrackId, canDropTrack, targets,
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

  // Higher-res waveform: N=128 bars for crisp display
  function buildWavePath(sourceId: string, clipIn: number, clipOut: number, seed2 = 0): string {
    const N = 128;
    const id = String(sourceId || 'x') + seed2;
    let hash = 0;
    for (let k = 0; k < id.length; k++) hash = (hash * 31 + id.charCodeAt(k)) >>> 0;
    const bars: number[] = [];
    for (let i = 0; i < N; i++) {
      const t = clipIn + (i / N) * (clipOut - clipIn);
      const a = Math.abs(
        Math.sin(hash * 1e-5 + t * 0.83 + i * 2.399) *
        Math.cos(t * 0.31 + i * 1.13)
      );
      const b = Math.abs(Math.sin(hash * 2e-5 + t * 1.7 + i * 0.87)) * 0.35;
      bars.push(0.08 + 0.75 * Math.min(1, a + b));
    }
    const W = N * 2, H = 40, mid = H / 2;
    return bars.map((amp, i) => {
      const x = ((i + 0.5) / N * W).toFixed(1);
      const h = (amp * mid * 0.9).toFixed(1);
      return `M${x},${(mid - +h).toFixed(1)}v${(+h * 2).toFixed(1)}`;
    }).join(' ');
  }

  const waveViewBox = `0 0 ${128 * 2} 40`;
  const wavePath = $derived(isAud ? buildWavePath(clip.sourceId, clip.in, clip.out) : '');
  const videoWavePath = $derived(isVid ? buildWavePath(clip.sourceId, clip.in, clip.out, 999) : '');

  // ── Snap helper ─────────────────────────────────────────────────────────────
  // Returns the snapped time and reports the guide line. Hold Alt to bypass snapping.
  function applySnap(time: number, bypass: boolean): number {
    if (bypass) { onSnapHint(null); return time; }
    const s = snapValue(time, targets, ui.zoom);
    onSnapHint(s.snapped ? s.value : null);
    return s.value;
  }

  // ── Move (and cross-track drag) ───────────────────────────────────────────────
  function onClipDown(e: MouseEvent) {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (ui.bladeMode) { onSplit(clip.id, xToTime(e.clientX)); return; }
    onSelect(clip.id);
    const startX = e.clientX;
    const startY = e.clientY;
    const origStart = clip.trackStart;
    const origTrackId = clip.trackId;
    const dur = clipDur(clip);
    const others: Interval[] = otherClips.filter((c) => c.id !== clip.id).map(clipInterval);
    let begun = false;
    let lastDesired = origStart;
    let targetTrackId = origTrackId;

    const move = (ev: MouseEvent) => {
      if (!begun && (Math.abs(ev.clientX - startX) > 2 || Math.abs(ev.clientY - startY) > 4)) {
        begun = true;
        onBeginDrag();
      }
      if (!begun) return;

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

      const dt = (ev.clientX - startX) / ui.zoom;
      let desired = Math.max(0, origStart + dt);

      // Snap either the leading or trailing edge, whichever is closer (Alt bypasses)
      if (!ev.altKey) {
        const sL = snapValue(desired, targets, ui.zoom);
        const sR = snapValue(desired + dur, targets, ui.zoom);
        if (sL.snapped && (!sR.snapped || Math.abs(sL.value - desired) <= Math.abs(sR.value - (desired + dur)))) {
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
      const placed = clampToGap(desired, dur, others);
      lastDesired = placed;
      onMove(clip.id, placed);
    };

    const up = () => {
      if (begun) {
        if (targetTrackId !== origTrackId) onMoveToTrack(clip.id, targetTrackId, lastDesired);
        onCrossTrackHint(null);
      }
      onSnapHint(null);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function scrollLeft(): number {
    const sc = document.querySelector('.tl-scroll') as HTMLElement | null;
    return sc ? sc.getBoundingClientRect().left + 98 : 0;
  }

  // ── Trim (drag a clip edge) ───────────────────────────────────────────────────
  function onTrimDown(e: MouseEvent, edge: 'l' | 'r') {
    if (e.button !== 0 || ui.bladeMode) return;
    e.stopPropagation();
    onSelect(clip.id);

    const speed = clip.speed;
    const origIn = clip.in, origOut = clip.out, origStart = clip.trackStart;
    const origDur = clipDur(clip);
    const rightEdge = origStart + origDur;

    // Neighbor bounds on this lane: can't trim past an adjacent clip.
    let leftBound = 0, rightBound = Infinity;
    for (const c of otherClips) {
      if (c.id === clip.id) continue;
      const iv = clipInterval(c);
      if (iv.end <= origStart + 1e-4) leftBound = Math.max(leftBound, iv.end);
      if (iv.start >= rightEdge - 1e-4) rightBound = Math.min(rightBound, iv.start);
    }

    onTrimStart();

    const move = (ev: MouseEvent) => {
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
        const newOut = isImg ? rawOut : Math.min(asset ? asset.duration : rawOut, Math.max(origIn + MIN_DUR * speed, rawOut));
        onTrim(clip.id, origIn, newOut, origStart);
      }
    };

    const up = () => {
      onSnapHint(null);
      onTrimEnd();
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function onClipCtx(e: MouseEvent) {
    e.preventDefault(); e.stopPropagation();
    onSelect(clip.id);
    openMenu(e.clientX, e.clientY, [
      { label: 'Split here', hint: '⌖', onClick: () => onSplit(clip.id, xToTime(e.clientX)) },
      { label: 'Split at playhead', hint: 'S', onClick: () => onSplit(clip.id, ui.playhead) },
      { label: 'Duplicate', hint: 'D', onClick: () => onDuplicate(clip.id) },
      { divider: true },
      { label: 'Delete · ripple', hint: 'Del', danger: true, onClick: () => onDelete(false) },
      { label: 'Delete · leave gap', hint: '⌥Del', danger: true, onClick: () => onDelete(true) },
    ]);
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="clip{isAud ? ' clip--audio' : ''}{isVid ? ' clip--vid-double' : ''}{selected ? ' is-selected' : ''}{clip.id === ui.flashId ? ' clip--enter' : ''}{isMissing ? ' clip--missing' : ''}"
  style="left:{left}px; width:{w}px; {isAud ? '' : `background:${posterColor(clip.sourceId)}`}"
  onmousedown={onClipDown}
  oncontextmenu={onClipCtx}
  title={asset ? asset.name : clip.sourceId}
>
  {#if isAud}
    <svg class="clip-wave-svg" viewBox={waveViewBox} preserveAspectRatio="none" aria-hidden="true">
      <path d={wavePath} />
    </svg>
  {/if}
  {#if isVid}
    <div class="clip-vid-top">
      <div class="clip-filmstrip"></div>
    </div>
    <div class="clip-vid-bot">
      <svg class="clip-wave-svg" viewBox={waveViewBox} preserveAspectRatio="none" aria-hidden="true">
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
      onmousedown={(e) => onTrimDown(e, 'l')}
      data-tip={isImg ? 'Drag to change duration' : 'Drag to trim the head'}
    ><span class="clip-trim-bar"></span></div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="clip-trim clip-trim--r"
      onmousedown={(e) => onTrimDown(e, 'r')}
      data-tip={isImg ? 'Drag to change duration' : 'Drag to trim the tail'}
    ><span class="clip-trim-bar"></span></div>
  {/if}
</div>
