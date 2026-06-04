<script lang="ts">
  import { dispatch, canUndo, canRedo } from '../state/document.svelte.js';
  import { ui } from '../state/ui.svelte.js';
  import { INITIAL_DOC } from '../state/document.svelte.js';
  import { makeMockAsset } from '../utils/helpers.js';

  let { onImport, onReset }: { onImport?: (names: string[]) => void; onReset?: () => void } = $props();

  let fileInput: HTMLInputElement;

  function handleImport() {
    fileInput?.click();
  }

  function handleFiles(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    onImport?.(files.map((f) => f.name));
    if (files.length === 0) onImport?.([]);
    input.value = '';
  }
</script>

<header class="topbar">
  <div class="topbar-brand mono-caps">CUTROOM<span class="brand-dot">·</span>EDIT</div>
  <div class="topbar-actions">
    <div class="topbar-group">
      <button
        class="btn btn--icon"
        disabled={!canUndo.value}
        onclick={() => dispatch({ type: 'UNDO' })}
        data-tip="Undo ( ⌘Z )"
      >↶ UNDO</button>
      <button
        class="btn btn--icon"
        disabled={!canRedo.value}
        onclick={() => dispatch({ type: 'REDO' })}
        data-tip="Redo ( ⌘⇧Z )"
      >↷ REDO</button>
    </div>
    <span class="tb-div"></span>
    <button
      class="btn btn--icon"
      data-tip="Keyboard shortcuts ( ? )"
      onclick={() => { ui.shortcutsOpen = true; }}
    >?</button>
    <button
      class="btn btn--icon"
      data-tip="Reopen getting started guide"
      onclick={() => {
        ui.onboardingVisible = true;
        localStorage.removeItem('cr_onboard');
      }}
    >GUIDE</button>
    <button class="btn btn--mono" data-tip="Import media" onclick={handleImport}>IMPORT</button>
    <button class="btn btn--mono" data-tip="Reset the edit" onclick={onReset}>RESET</button>
    <button class="btn btn--mono btn--solid" data-tip="Export — hands off to the render pipeline">EXPORT</button>
  </div>
</header>

<input
  bind:this={fileInput}
  type="file"
  multiple
  accept="video/*,audio/*,image/*"
  style="display:none"
  onchange={handleFiles}
/>
