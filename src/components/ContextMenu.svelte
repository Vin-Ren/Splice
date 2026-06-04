<script lang="ts">
  import { ui, closeMenu } from '../state/ui.svelte.js';
  import type { MenuItem } from '../state/ui.svelte.js';

  function handleItem(item: MenuItem) {
    if (item.disabled) return;
    item.onClick?.();
    closeMenu();
  }
</script>

{#if ui.menu}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    style="position:fixed;inset:0;z-index:1199"
    onmousedown={closeMenu}
  ></div>
  <div class="ctxmenu" style="left:{ui.menu.x}px;top:{ui.menu.y}px">
    {#each ui.menu.items as item}
      {#if item.divider}
        <div class="ctx-div"></div>
      {:else}
        <button
          class="ctx-item{item.danger ? ' is-danger' : ''}"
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
