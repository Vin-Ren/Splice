<script lang="ts">
  import { onMount } from 'svelte';

  let visible = $state(false);
  let text = $state('');
  let x = $state(0);
  let y = $state(0);
  let currentEl: Element | null = null;

  onMount(() => {
    function onOver(e: MouseEvent) {
      const el = (e.target as HTMLElement).closest('[data-tip]') as HTMLElement | null;
      if (!el || el === currentEl) return;
      currentEl = el;
      const rect = el.getBoundingClientRect();
      text = el.dataset.tip ?? '';
      // Position below the element, centered
      x = Math.max(4, rect.left + rect.width / 2);
      y = rect.bottom + 6;
      visible = true;
    }
    function onOut(e: MouseEvent) {
      const el = (e.target as HTMLElement).closest('[data-tip]');
      if (!el) return;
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
</script>

{#if visible && text}
  <div class="tooltip mono" style="left:{x}px;top:{y}px;transform:translateX(-50%)">{text}</div>
{/if}
