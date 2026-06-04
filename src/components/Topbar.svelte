<script lang="ts">
  import { dispatch, canUndo, canRedo } from '../state/document.svelte.js';
  import { ui } from '../state/ui.svelte.js';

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

  function cycleTheme() {
    const next = ui.theme === 'system' ? 'dark' : ui.theme === 'dark' ? 'light' : 'system';
    ui.theme = next;
    localStorage.setItem('splice_theme', next);
    applyTheme(next);
  }

  function applyTheme(t: string) {
    if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else if (t === 'light') document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
  }

  const themeLabel = $derived(ui.theme === 'system' ? 'SYS' : ui.theme === 'dark' ? 'DARK' : 'LIGHT');
</script>

<header class="topbar">
  <div class="topbar-brand mono-caps">SPLICE</div>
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
      data-tip="Toggle theme (system / dark / light)"
      onclick={cycleTheme}
    >☽ {themeLabel}</button>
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
        localStorage.removeItem('splice_onboard');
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
