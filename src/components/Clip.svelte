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
    onTrim: (id: string, inS: number, outS: number, ts: number) => void;
    onTrimStart: () => void;
    onTrimEnd: () => void;
    onBeginDrag: () => void;
    onSplit: (clipId: string, t: number) => void;
    onDuplicate: (id: string) => void;
    onDelete: (leaveGap: boolean) => void;
    xToTime: (clientX: number) => number;
    targets: number[];
  }

  let {
    clip, asset, selected, trackKind, otherClips,
    onSelect, onMove, onTrim, onTrimStart, onTrimEnd, onBeginDrag, onSplit,
    onDuplicate, onDelete, xToTime, targets,
  }: Props = $props();

  const isAud = $derived(trackKind === 'audio');
  const isImg = $derived(asset?.kind === 'image');
  const w = $derived(Math.max(3, clipDur(clip) * ui.zoom));
  const left = $derived(clip.trackStart * ui.zoom);

  function buildWavePath(sourceId: string, clipIn: number, clipOut: number): string {
    const N = 64;
    const id = String(sourceId || 'x');
    let hash = 0;
    for (let k = 0; k < id.length; k++) hash = (hash * 31 + id.charCodeAt(k)) >>> 0;
    const bars: number[] = [];
    for (let i = 0; i < N; i++) {
      const t = clipIn + (i / N) * (clipOut - clipIn);
      const a = Math.abs(
        Math.sin(hash * 1e-5 + t * 0.83 + i * 2.399) *
        Math.cos(t * 0.31 + i * 1.13)
      );
      bars.push(0.1 + 0.82 * a);
    }
    const W = N * 2, H = 40, mid = H / 2;
    return bars.map((amp, i) => {
      const x = ((i + 0.5) / N * W).toFixed(1);
      const h = (amp * mid * 0.86).toFixed(1);
      return `M${x},${(mid - +h).toFixed(1)}v${(+h * 2).toFixed(1)}`;
    }).join(' ');
  }

  const wavePath = $derived(isAud ? buildWavePath(clip.sourceId, clip.in, clip.out) : '');
  const waveViewBox = `0 0 ${64 * 2} 40`;

  function onClipDown(e: MouseEvent) {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (ui.bladeMode) { onSplit(clip.id, xToTime(e.clientX)); return; }
    onSelect(clip.id);
    const startX = e.clientX;
    const origStart = clip.trackStart;
    const dur = clipDur(clip);
    const others: Interval[] = otherClips.filter((c) => c.id !== clip.id).map(clipInterval);
    let begun = false;
    const move = (ev: MouseEvent) => {
      if (!begun && Math.abs(ev.clientX - startX) > 2) { begun = true; onBeginDrag(); }
      const dt = (ev.clientX - startX) / ui.zoom;
      let desired = Math.max(0, origStart + dt);
      const sL = snapValue(desired, targets, ui.zoom);
      const sR = snapValue(desired + dur, targets, ui.zoom);
      if (sL.snapped && (!sR.snapped || Math.abs(sL.value - desired) <= Math.abs(sR.value - (desired + dur)))) {
        desired = sL.value;
      } else if (sR.snapped) {
        desired = sR.value - dur;
      }
      desired = Math.max(0, desired);
      const placed = clampToGap(desired, dur, others);
      onMove(clip.id, placed);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function onTrimDown(e: MouseEvent, edge: 'l' | 'r') {
    if (e.button !== 0 || ui.bladeMode) return;
    e.stopPropagation();
    onSelect(clip.id);
    const speed = clip.speed;
    const origIn = clip.in, origOut = clip.out, origStart = clip.trackStart;
    const origDur = clipDur(clip);
    const rightEdge = origStart + origDur;
    const MIN = 0.1;
    let leftBound = 0, rightBound = Infinity;
    for (const c of otherClips) {
      if (c.id === clip.id) continue;
      const iv = clipInterval(c);
      if (iv.end <= origStart + 1e-4) leftBound = Math.max(leftBound, iv.end);
      if (iv.start >= rightEdge - 1e-4) rightBound = Math.min(rightBound, iv.start);
    }
    onTrimStart();
    const move = (ev: MouseEvent) => {
      const snap = snapValue(xToTime(ev.clientX), targets, ui.zoom);
      const t = snap.value;
      if (edge === 'l') {
        let lo = leftBound;
        if (!isImg) lo = Math.max(lo, origStart - origIn / speed);
        const newStart = Math.min(Math.max(t, lo), rightEdge - MIN);
        const newIn = isImg ? origIn : Math.max(0, origIn + (newStart - origStart) * speed);
        const newOut = isImg ? newIn + (rightEdge - newStart) * speed : origOut;
        onTrim(clip.id, newIn, newOut, newStart);
      } else {
        let hi = rightBound;
        if (!isImg && asset) hi = Math.min(hi, origStart + (asset.duration - origIn) / speed);
        const newEnd = Math.max(Math.min(t, hi), origStart + MIN);
        const rawOut = origIn + (newEnd - origStart) * speed;
        const newOut = isImg ? rawOut : Math.min(asset ? asset.duration : rawOut, Math.max(0, rawOut));
        onTrim(clip.id, origIn, newOut, origStart);
      }
    };
    const up = () => {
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
  class="clip{isAud ? ' clip--audio' : ''}{selected ? ' is-selected' : ''}{clip.id === ui.flashId ? ' clip--enter' : ''}{clip.missing ? ' clip--missing' : ''}"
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
  <div class="clip-label mono">{asset ? asset.name : clip.sourceId}</div>
  {#if clip.speed !== 1}
    <div class="clip-badge mono">{clip.speed.toFixed(2)}×</div>
  {/if}
  {#if !ui.bladeMode && !clip.missing}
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
