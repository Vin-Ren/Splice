<script lang="ts">
  import { onMount } from 'svelte';

  let { target, width, height }: { target: HTMLCanvasElement; width: number; height: number } =
    $props();
  let frame = $state({ left: 22, top: 22, width: 1, height: 1 });
  let cursor = $state<{ x: number; y: number } | null>(null);

  function ticks(units: number, pixels: number) {
    const ideal = (units * 60) / Math.max(1, pixels);
    const power = 10 ** Math.floor(Math.log10(ideal));
    const major = [1, 2, 5, 10].find((n) => n * power >= ideal)! * power;
    const minor = major / 5;
    return Array.from({ length: Math.floor(units / minor) + 1 }, (_, i) => ({
      value: Number((i * minor).toPrecision(10)),
      position: ((i * minor) / units) * pixels,
      major: i % 5 === 0
    }));
  }
  const horizontal = $derived(ticks(width, frame.width));
  const vertical = $derived(ticks(height, frame.height));
  onMount(() => {
    const parent = target.parentElement!;
    const measure = () => {
      const canvas = target.getBoundingClientRect(),
        container = parent.getBoundingClientRect();
      frame = {
        left: canvas.left - container.left - parent.clientLeft,
        top: canvas.top - container.top - parent.clientTop,
        width: canvas.width,
        height: canvas.height
      };
    };
    const move = (e: PointerEvent) => {
      const bounds = target.getBoundingClientRect();
      const x = e.clientX - bounds.left,
        y = e.clientY - bounds.top;
      cursor = x >= 0 && y >= 0 && x <= bounds.width && y <= bounds.height ? { x, y } : null;
    };
    const clear = () => {
      cursor = null;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    observer.observe(parent);
    measure();
    window.addEventListener('pointermove', move);
    window.addEventListener('blur', clear);
    document.addEventListener('pointerleave', clear);
    window.addEventListener('scroll', measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('blur', clear);
      document.removeEventListener('pointerleave', clear);
      window.removeEventListener('scroll', measure, true);
    };
  });
</script>

<div
  class="preview-ruler-unit mono"
  style={`left:${frame.left - 20}px;top:${frame.top - 20}px`}
  aria-hidden="true"
>
  px
</div>
<svg
  class="preview-ruler horizontal"
  role="img"
  aria-label="Horizontal canvas ruler in pixels"
  style={`left:${frame.left}px;top:${frame.top - 20}px;width:${frame.width}px;height:20px`}
  viewBox={`0 0 ${frame.width} 20`}
>
  {#each horizontal as tick}
    <line x1={tick.position} x2={tick.position} y1={tick.major ? 12 : 16} y2="20" />
    {#if tick.major}<text x={tick.position + 3} y="9">{tick.value}</text>{/if}
  {/each}
  {#if cursor}<path
      class="preview-ruler-cursor"
      d={`M${cursor.x - 3} 12 L${cursor.x + 3} 12 L${cursor.x} 19 Z`}
    />{/if}
</svg>
<svg
  class="preview-ruler vertical"
  role="img"
  aria-label="Vertical canvas ruler in pixels"
  style={`left:${frame.left - 20}px;top:${frame.top}px;width:20px;height:${frame.height}px`}
  viewBox={`0 0 20 ${frame.height}`}
>
  {#each vertical as tick}
    <line y1={tick.position} y2={tick.position} x1={tick.major ? 12 : 16} x2="20" />
    {#if tick.major}<text transform={`translate(9 ${tick.position + 3}) rotate(90)`}
        >{tick.value}</text
      >{/if}
  {/each}
  {#if cursor}<path
      class="preview-ruler-cursor"
      d={`M12 ${cursor.y - 3} L12 ${cursor.y + 3} L19 ${cursor.y} Z`}
    />{/if}
</svg>

<style>
  .preview-ruler,
  .preview-ruler-unit {
    position: absolute;
    pointer-events: none;
    z-index: 2;
    color: var(--muted);
    background: var(--surface);
  }
  .preview-ruler {
    overflow: hidden;
  }
  .preview-ruler line {
    stroke: var(--muted);
    stroke-width: 1;
  }
  .preview-ruler text {
    fill: var(--ink);
    font-family: var(--mono);
    font-size: 9px;
  }
  .preview-ruler.horizontal {
    border-bottom: 1px solid var(--divider);
  }
  .preview-ruler.vertical {
    border-right: 1px solid var(--divider);
  }
  .preview-ruler-unit {
    width: 20px;
    height: 20px;
    font-size: 9px;
    display: grid;
    place-items: center;
  }
  .preview-ruler-cursor {
    fill: #28d7c0;
  }
</style>
