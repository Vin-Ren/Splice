<script lang="ts">
  import { dispatch, canUndo, canRedo } from '../state/document.svelte.js';
  import { ui } from '../state/ui.svelte.js';

  let {
    onExport,
    onProjectSettings
  }: {
    onExport?: () => void;
    onProjectSettings?: () => void;
  } = $props();

  function handleExport() {
    if (ui.exportJob?.status === 'running') return;
    onExport?.();
  }
</script>

<header class="topbar">
  <div class="topbar-actions">
    <div class="topbar-group">
      <button
        class="btn btn--icon"
        data-tip="Project settings"
        onclick={() => onProjectSettings?.()}>&#9881; SETTINGS</button
      >
    </div>
    <span class="tb-div"></span>
    <div class="topbar-group">
      <button
        class="btn btn--icon"
        disabled={!canUndo.value}
        onclick={() => dispatch({ type: 'UNDO' })}
        data-tip="Undo ( ⌘Z )">&#8630; UNDO</button
      >
      <button
        class="btn btn--icon"
        disabled={!canRedo.value}
        onclick={() => dispatch({ type: 'REDO' })}
        data-tip="Redo ( ⌘⇧Z )">&#8631; REDO</button
      >
    </div>
    <span class="tb-div mobile-hide"></span>
    <button
      class="btn btn--icon mobile-hide"
      data-tip="Keyboard shortcuts ( ? )"
      onclick={() => {
        ui.shortcutsOpen = true;
      }}>?</button
    >
    <button
      class="btn btn--icon mobile-hide"
      data-tip="Reopen getting started guide"
      onclick={() => {
        ui.onboardingVisible = true;
        localStorage.removeItem('splice_onboard');
      }}>GUIDE</button
    >
    <button
      class="btn btn--icon mobile-hide"
      data-tip="Report a bug or request a feature"
      onclick={() => {
        ui.reportOpen = true;
      }}>&#9873; REPORT</button
    >
    <button
      class="btn btn--mono btn--solid"
      disabled={ui.exportJob?.status === 'running'}
      data-tip="Export timeline to MP4 (H.264 + AAC)"
      onclick={handleExport}
      >{ui.exportJob?.status === 'running' ? `${ui.exportJob.pct}%` : 'EXPORT'}</button
    >
  </div>
</header>
