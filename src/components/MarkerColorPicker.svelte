<script lang="ts">
  import { MARKER_COLORS, type MarkerColor } from '../utils/helpers.js';
  import { Check } from '@lucide/svelte';

  let { value, onChange }: { value: MarkerColor; onChange: (color: MarkerColor) => void } =
    $props();
</script>

<div class="marker-color-grid" role="group" aria-label="Marker color">
  {#each MARKER_COLORS as color}
    <button
      type="button"
      class="marker-color-swatch marker--{color}"
      class:is-selected={value === color}
      aria-label="{color} color"
      aria-pressed={value === color}
      data-tip={color.charAt(0).toUpperCase() + color.slice(1)}
      onclick={() => onChange(color)}
      >{#if value === color}<Check size={16} strokeWidth={3} />{/if}</button
    >
  {/each}
</div>

<style>
  .marker-color-grid {
    display: grid;
    grid-template-columns: repeat(6, 28px);
    gap: 6px;
    padding: 3px;
  }
  .marker-color-swatch {
    width: 28px;
    height: 28px;
    border: 1px solid transparent;
    border-radius: 0;
    padding: 0;
    display: grid;
    place-items: center;
    cursor: pointer;
  }
  .marker-color-swatch :global(svg) {
    color: var(--surface);
  }
  .marker-color-swatch:hover {
    outline: 1px solid var(--muted);
    outline-offset: 2px;
  }
  .marker-color-swatch.is-selected {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .marker-color-swatch:focus-visible {
    outline: 2px dashed var(--ink);
    outline-offset: 2px;
  }
</style>
