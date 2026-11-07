<script lang="ts">
  import { doc, dispatch } from '../state/document.svelte.js';
  import { ui } from '../state/ui.svelte.js';
  import { MARKER_COLORS } from '../utils/editing.js';
  import type { MarkerColor } from '../utils/helpers.js';
  import TimecodeInput from './TimecodeInput.svelte';
  import { X } from '@lucide/svelte';

  const marker = $derived(doc.markers.find((m) => m.id === ui.editingMarkerId));

  let label = $state('');
  let time = $state(0);
  let color = $state<MarkerColor>('cyan');

  $effect(() => {
    if (marker) {
      label = marker.label ?? '';
      time = marker.time;
      color = marker.color ?? 'cyan';
    }
  });

  function close() {
    ui.editingMarkerId = null;
  }

  function save() {
    if (!marker) return;
    dispatch({
      type: 'UPDATE_MARKER',
      id: marker.id,
      updates: {
        label: label.trim(),
        time: Math.max(0, Number(time.toFixed(3))),
        color
      }
    });
    close();
  }

  function remove() {
    if (!marker) return;
    dispatch({ type: 'DELETE_MARKER', id: marker.id });
    close();
  }

  function onKey(e: KeyboardEvent) {
    if (!ui.editingMarkerId) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter' && (e.target as HTMLElement)?.tagName !== 'TEXTAREA') {
      e.preventDefault();
      save();
    }
  }
</script>

<svelte:window onkeydown={onKey} />

{#if marker}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="shortcuts-overlay" onpointerdown={(e) => e.target === e.currentTarget && close()}>
    <div class="shortcuts-dialog marker-dialog">
      <div class="shortcuts-head">
        <span class="mono-caps">Edit Marker</span>
        <button class="btn btn--icon" aria-label="Close marker editor" onclick={close}
          ><X size={16} /></button
        >
      </div>

      <div class="marker-body">
        <div class="marker-field">
          <label class="marker-label mono" for="marker-time-input">TIME</label>
          <div id="marker-time-input">
            <TimecodeInput value={time} onCommit={(t) => (time = t)} tip="Marker timestamp" />
          </div>
        </div>

        <div class="marker-field">
          <label class="marker-label mono" for="marker-name-input">LABEL</label>
          <input
            id="marker-name-input"
            class="marker-input mono"
            type="text"
            placeholder="Marker name (optional)"
            maxlength={40}
            bind:value={label}
          />
        </div>

        <div class="marker-field">
          <span class="marker-label mono">COLOR</span>
          <div class="marker-colors">
            {#each MARKER_COLORS as c}
              <button
                type="button"
                class="marker-color-btn marker--{c}{color === c ? ' is-active' : ''}"
                data-tip={c}
                onclick={() => (color = c)}
                aria-label="{c} color"
              ></button>
            {/each}
          </div>
        </div>
      </div>

      <div class="marker-actions">
        <button class="btn btn--mono btn--danger-ghost" onclick={remove}>DELETE</button>
        <div style="flex:1"></div>
        <button class="btn btn--mono" onclick={close}>CANCEL</button>
        <button class="btn btn--mono btn--solid" onclick={save}>SAVE</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .marker-dialog {
    width: min(380px, 92vw);
  }
  .marker-body {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .marker-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .marker-label {
    font-size: var(--font-size-label);
    letter-spacing: 0.08em;
    color: var(--ink);
  }
  .marker-input {
    background: var(--bg);
    color: var(--ink);
    border: 1px solid var(--divider);
    padding: 6px 8px;
    font-size: 12px;
    outline: none;
    border-radius: 0;
  }
  .marker-input:focus {
    border-color: var(--ink);
  }
  .marker-colors {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .marker-color-btn {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    cursor: pointer;
    border: 2px solid transparent;
    transition:
      transform 0.08s,
      border-color 0.08s;
    padding: 0;
  }
  .marker-color-btn:hover {
    transform: scale(1.15);
  }
  .marker-color-btn.is-active {
    border-color: var(--ink);
    transform: scale(1.2);
  }
  .marker-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 16px;
    border-top: 2px solid var(--ink);
  }
</style>
