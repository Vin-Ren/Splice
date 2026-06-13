<script lang="ts">
  import { onMount } from 'svelte';

  let visible = $state(false);
  let ready = $state(false); // becomes true once positioned, to avoid a flash at 0,0
  let text = $state('');
  let anchorX = $state(0); // desired center x (element centre)
  let anchorBottom = $state(0);
  let anchorTop = $state(0);
  let left = $state(0);
  let top = $state(0);
  let tipEl = $state<HTMLDivElement>();
  let currentEl: Element | null = null;

  onMount(() => {
    function onOver(e: MouseEvent) {
      const el = (e.target as HTMLElement).closest('[data-tip]') as HTMLElement | null;
      if (!el || el === currentEl) return;
      currentEl = el;
      const rect = el.getBoundingClientRect();
      text = el.dataset.tip ?? '';
      anchorX = rect.left + rect.width / 2;
      anchorBottom = rect.bottom + 6;
      anchorTop = rect.top - 6;
      ready = false;
      visible = true;
    }
    function onOut(e: MouseEvent) {
      if (!(e.target as HTMLElement).closest('[data-tip]')) return;
      currentEl = null;
      visible = false;
    }
    document.addEventListener('mouseover', onOver);
    document.addEventListener('mouseout', onOut);
    return () => {
      document.removeEventListener('mouseover', onOver);
      document.removeEventListener('mouseout', onOut);
    };
  });

  // Clamp the tooltip box inside the viewport once it's measurable. Centre on the anchor,
  // but never let it overflow the left/right edges; flip above if it would clip the bottom.
  $effect(() => {
    if (!visible || !tipEl || !text) return;
    const m = 6;
    const w = tipEl.offsetWidth;
    const h = tipEl.offsetHeight;
    left = Math.max(m, Math.min(window.innerWidth - w - m, anchorX - w / 2));
    top = anchorBottom + h + m > window.innerHeight ? Math.max(m, anchorTop - h) : anchorBottom;
    ready = true;
  });
</script>

{#if visible && text}
  <div
    class="tooltip mono"
    bind:this={tipEl}
    style="left:{left}px;top:{top}px;opacity:{ready ? 1 : 0}"
  >
    {text}
  </div>
{/if}
