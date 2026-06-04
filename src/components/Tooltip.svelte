<script lang="ts">
  import { onMount } from 'svelte';

  let visible = $state(false);
  let text = $state('');
  let x = $state(0);
  let y = $state(0);
  let timer = 0;

  onMount(() => {
    function onOver(e: MouseEvent) {
      const el = (e.target as HTMLElement).closest('[data-tip]') as HTMLElement | null;
      if (!el) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        text = el.dataset.tip ?? '';
        x = e.clientX + 14;
        y = e.clientY + 16;
        visible = true;
      }, 400) as unknown as number;
    }
    function onMove(e: MouseEvent) {
      x = e.clientX + 14;
      y = e.clientY + 16;
    }
    function onOut(e: MouseEvent) {
      const el = (e.target as HTMLElement).closest('[data-tip]');
      if (!el) return;
      clearTimeout(timer);
      visible = false;
    }
    document.addEventListener('mouseover', onOver);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseout', onOut);
    return () => {
      document.removeEventListener('mouseover', onOver);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseout', onOut);
    };
  });
</script>

{#if visible && text}
  <div class="tooltip mono" style="left:{x}px;top:{y}px">{text}</div>
{/if}
