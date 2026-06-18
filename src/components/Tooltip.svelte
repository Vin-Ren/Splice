<script lang="ts">
  import { onMount } from 'svelte';

  let visible = $state(false);
  let ready = $state(false);
  let text = $state('');
  let anchorX = $state(0);
  let anchorBottom = $state(0);
  let anchorTop = $state(0);
  let left = $state(0);
  let top = $state(0);
  let tipEl = $state<HTMLDivElement>();
  let currentEl: Element | null = null;

  // Track whether the last pointer interaction was touch — if so, suppress hover tooltips
  // entirely (touch taps fire synthetic mouseover with no matching mouseout, causing sticks).
  let lastPointerType = 'mouse';

  onMount(() => {
    function onPointerDown(e: PointerEvent) {
      lastPointerType = e.pointerType;
      if (e.pointerType !== 'mouse') {
        visible = false;
        currentEl = null;
      }
    }

    function onOver(e: MouseEvent) {
      if (lastPointerType !== 'mouse') return;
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

    function onScroll() {
      visible = false;
      currentEl = null;
    }

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('mouseover', onOver);
    document.addEventListener('mouseout', onOut);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('mouseover', onOver);
      document.removeEventListener('mouseout', onOut);
      document.removeEventListener('scroll', onScroll, true);
    };
  });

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
