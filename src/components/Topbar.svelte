<script lang="ts">
  import { dispatch, canUndo, canRedo, project } from '../state/document.svelte.js';
  import { ui, openChangelog } from '../state/ui.svelte.js';

  let {
    onExport,
    onProjectSettings
  }: {
    onExport?: () => void;
    onProjectSettings?: () => void;
  } = $props();

  // "⋯ More" overflow menu holding the secondary actions (shortcuts / guide / report).
  let moreOpen = $state(false);

  function handleExport() {
    if (ui.exportJob?.status === 'running') return;
    onExport?.();
  }

  function openShortcuts() {
    moreOpen = false;
    ui.shortcutsOpen = true;
  }
  function openGuide() {
    moreOpen = false;
    ui.onboardingVisible = true;
    localStorage.removeItem('splice_onboard');
  }
  function openReport() {
    moreOpen = false;
    ui.reportOpen = true;
  }
</script>

<header class="topbar">
  <!-- Lead: wordmark + current project (opens project settings/switcher) -->
  <div class="topbar-lead">
    <span class="topbar-brand mono-caps">SPLICE</span>
    <button
      class="topbar-project"
      data-tip="Project settings"
      onclick={() => onProjectSettings?.()}
    >
      <span class="proj-name-label">{project.name || 'Untitled Project'}</span>
      <span class="proj-caret">&#9662;</span>
    </button>
  </div>

  <div class="topbar-actions">
    <div class="topbar-group">
      <button
        class="btn btn--icon mobile-hide"
        data-tip="Project settings"
        onclick={() => onProjectSettings?.()}>&#9881; SETTINGS</button
      >
    </div>
    <span class="tb-div mobile-hide"></span>
    <div class="topbar-group">
      <button
        class="btn btn--icon"
        disabled={!canUndo.value}
        onclick={() => dispatch({ type: 'UNDO' })}
        data-tip="Undo ( ⌘Z )">&#8630;&nbsp;<span class="btn-label">UNDO</span></button
      >
      <button
        class="btn btn--icon"
        disabled={!canRedo.value}
        onclick={() => dispatch({ type: 'REDO' })}
        data-tip="Redo ( ⌘⇧Z )">&#8631;&nbsp;<span class="btn-label">REDO</span></button
      >
    </div>
    <span class="tb-div"></span>

    <!-- Overflow menu: shortcuts / guide / report -->
    <div class="tb-more">
      <button
        class="btn btn--icon"
        data-tip="More"
        aria-haspopup="menu"
        aria-expanded={moreOpen}
        onclick={() => (moreOpen = !moreOpen)}>&#8943;</button
      >
      {#if moreOpen}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="tb-more-backdrop" onclick={() => (moreOpen = false)}></div>
        <div class="tb-more-menu" role="menu">
          <button class="tb-more-item" role="menuitem" onclick={openShortcuts}
            >Keyboard shortcuts <span class="tb-more-key mono">?</span></button
          >
          <button
            class="tb-more-item"
            role="menuitem"
            onclick={() => {
              moreOpen = false;
              openChangelog();
            }}>What's new</button
          >
          <button class="tb-more-item" role="menuitem" onclick={openGuide}
            >Getting started guide</button
          >
          <button class="tb-more-item" role="menuitem" onclick={openReport}
            >&#9873; Report a bug</button
          >
        </div>
      {/if}
    </div>

    <button
      class="btn btn--mono btn--solid"
      disabled={ui.exportJob?.status === 'running'}
      data-tip="Export timeline to MP4 (H.264 + AAC)"
      onclick={handleExport}
      >{ui.exportJob?.status === 'running' ? `${ui.exportJob.pct}%` : 'EXPORT'}</button
    >
  </div>
</header>
