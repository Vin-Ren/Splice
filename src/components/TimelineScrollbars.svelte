<script lang="ts">
  let { viewport }: { viewport: HTMLDivElement | undefined } = $props();
  let metrics = $state({ x: 0, y: 0, width: 0, height: 0, fullWidth: 0, fullHeight: 0 });
  $effect(() => {
    if (!viewport) return;
    const el = viewport;
    const update = () => {
      metrics = {
        x: el.scrollLeft,
        y: el.scrollTop,
        width: el.clientWidth,
        height: el.clientHeight,
        fullWidth: el.scrollWidth,
        fullHeight: el.scrollHeight
      };
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener('scroll', update);
    update();
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', update);
    };
  });

  function geometry(vertical: boolean) {
    const size = vertical ? metrics.height : metrics.width;
    const full = vertical ? metrics.fullHeight : metrics.fullWidth;
    const max = Math.max(0, full - size);
    const thumb = Math.min(size, Math.max(48, full ? (size * size) / full : size));
    const value = vertical ? metrics.y : metrics.x;
    return { size, max, thumb, value, offset: max ? (value / max) * (size - thumb) : 0 };
  }
  function set(vertical: boolean, value: number) {
    if (!viewport) return;
    if (vertical) viewport.scrollTop = value;
    else viewport.scrollLeft = value;
  }
  function down(e: PointerEvent, vertical: boolean) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const track = e.currentTarget as HTMLElement;
    track.focus();
    const g = geometry(vertical);
    if (!g.max || g.size <= g.thumb) return;
    const rect = track.getBoundingClientRect();
    const local = vertical ? e.clientY - rect.top : e.clientX - rect.left;
    const grip = local >= g.offset && local <= g.offset + g.thumb ? local - g.offset : g.thumb / 2;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const pos = vertical ? ev.clientY - rect.top : ev.clientX - rect.left;
      set(vertical, Math.max(0, Math.min(g.max, ((pos - grip) / (g.size - g.thumb)) * g.max)));
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      track.removeEventListener('pointermove', move);
      track.removeEventListener('pointerup', end);
      track.removeEventListener('pointercancel', end);
      if (track.hasPointerCapture(e.pointerId)) track.releasePointerCapture(e.pointerId);
    };
    track.setPointerCapture(e.pointerId);
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', end);
    track.addEventListener('pointercancel', end);
    move(e);
  }
  function wheel(e: WheelEvent, vertical: boolean) {
    if (e.ctrlKey || e.metaKey) return;
    const g = geometry(vertical);
    if (!g.max) return;
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? g.size : 1;
    const delta = vertical ? e.deltaY : e.deltaX || e.deltaY;
    set(vertical, Math.max(0, Math.min(g.max, g.value + delta * scale)));
  }
  function key(e: KeyboardEvent, vertical: boolean) {
    const g = geometry(vertical);
    let value = g.value;
    if (e.key === 'Home') value = 0;
    else if (e.key === 'End') value = g.max;
    else if (e.key === 'PageDown') value += g.size;
    else if (e.key === 'PageUp') value -= g.size;
    else if (e.key === (vertical ? 'ArrowDown' : 'ArrowRight')) value += 40;
    else if (e.key === (vertical ? 'ArrowUp' : 'ArrowLeft')) value -= 40;
    else return;
    e.preventDefault();
    e.stopPropagation();
    set(vertical, Math.max(0, Math.min(g.max, value)));
  }
</script>

{#each [false, true] as vertical}
  {@const g = geometry(vertical)}
  <div
    class="timeline-scrollbar"
    class:vertical
    class:disabled={!g.max}
    role="scrollbar"
    tabindex={g.max ? 0 : -1}
    aria-label={vertical ? 'Timeline vertical scroll' : 'Timeline horizontal scroll'}
    aria-controls="timeline-viewport"
    aria-orientation={vertical ? 'vertical' : 'horizontal'}
    aria-valuemin={0}
    aria-valuemax={g.max}
    aria-valuenow={g.value}
    aria-disabled={!g.max}
    onpointerdown={(e) => down(e, vertical)}
    onkeydown={(e) => key(e, vertical)}
    onwheel={(e) => wheel(e, vertical)}
  >
    <div
      class="thumb"
      style={vertical
        ? `height:${g.thumb}px;top:${g.offset}px`
        : `width:${g.thumb}px;left:${g.offset}px`}
    ></div>
  </div>
{/each}

<style>
  .timeline-scrollbar {
    position: absolute;
    left: 0;
    right: 14px;
    bottom: 0;
    height: 14px;
    background: var(--surface);
    border-top: 1px solid var(--divider);
    z-index: 8;
    touch-action: none;
  }
  .timeline-scrollbar.vertical {
    left: auto;
    right: 0;
    top: 0;
    bottom: 14px;
    width: 14px;
    height: auto;
    border-top: 0;
    border-left: 1px solid var(--divider);
  }
  .thumb {
    position: absolute;
    height: 100%;
    background: var(--muted);
    border: 3px solid var(--surface);
  }
  .vertical .thumb {
    width: 100%;
    height: auto;
  }
  .timeline-scrollbar:hover .thumb,
  .timeline-scrollbar:focus-visible .thumb {
    background: var(--ink);
  }
  .timeline-scrollbar:active .thumb {
    background: var(--danger);
  }
  .disabled .thumb {
    display: none;
  }
</style>
