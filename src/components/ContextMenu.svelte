<script lang="ts">
  import { ui, closeMenu } from '../state/ui.svelte.js';
  import type { MenuItem } from '../state/ui.svelte.js';

  function handleItem(item: MenuItem) {
    if (item.disabled) return;
    item.onClick?.();
    closeMenu();
  }

  // Keep the menu fully on-screen — a right-click or long-press near the right/bottom
  // edge (common on small touch viewports) would otherwise clip it off the page.
  let menuEl = $state<HTMLDivElement>();
  let pos = $state({ x: 0, y: 0 });
  $effect(() => {
    const m = ui.menu;
    if (!m || !menuEl) return;
    const pad = 8;
    const r = menuEl.getBoundingClientRect();
    pos = {
      x: Math.max(pad, Math.min(m.x, window.innerWidth - r.width - pad)),
      y: Math.max(pad, Math.min(m.y, window.innerHeight - r.height - pad))
    };
  });
</script>

{#if ui.menu}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div style="position:fixed;inset:0;z-index:1199" onpointerdown={closeMenu}></div>
  <div class="ds-menu ctxmenu" bind:this={menuEl} style="left:{pos.x}px;top:{pos.y}px">
    {#each ui.menu.items as item}
      {#if item.divider}
        <div class="ctx-div"></div>
      {:else}
        <button
          class="ds-menu-item ctx-item{item.danger ? ' is-danger' : ''}"
          disabled={item.disabled}
          onclick={() => handleItem(item)}
        >
          <span>{item.label}</span>
          {#if item.hint}<span class="ctx-hint mono">{item.hint}</span>{/if}
        </button>
      {/if}
    {/each}
  </div>
{/if}
