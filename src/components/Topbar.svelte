<script lang="ts">
  import {
    dispatch,
    canUndo,
    canRedo,
    project,
    listProjects,
    openProject,
    deleteProject,
    type ProjectRegistryEntry
  } from '../state/document.svelte.js';
  import { ui, askConfirm, openChangelog } from '../state/ui.svelte.js';
  import { APP_VERSION } from '../version.js';

  let {
    onExport,
    onNewProject,
    onProjectSettings
  }: {
    onExport?: () => void;
    onNewProject?: () => void;
    onProjectSettings?: () => void;
  } = $props();

  // ── Project switcher dropdown ──
  let switcherOpen = $state(false);
  let projects = $state<ProjectRegistryEntry[]>([]);

  function refreshProjects() {
    const list = listProjects();
    // Always include the active project, even if its registry entry isn't written yet.
    if (!list.some((p) => p.id === project.id)) {
      list.unshift({ id: project.id, name: project.name, updatedAt: Date.now() });
    }
    projects = list;
  }

  function toggleSwitcher() {
    switcherOpen = !switcherOpen;
    if (switcherOpen) refreshProjects();
  }

  function switchTo(id: string) {
    switcherOpen = false;
    openProject(id);
    ui.tour.openedProjects = true;
  }

  async function removeProject(e: MouseEvent, p: ProjectRegistryEntry) {
    e.stopPropagation();
    const ok = await askConfirm(
      `Delete project "${p.name}"?\n\nThis permanently removes its timeline and asset list. Media files on disk are untouched.`,
      { title: 'Delete project', confirmLabel: 'DELETE', danger: true }
    );
    if (!ok) return;
    deleteProject(p.id);
    refreshProjects();
  }

  function fmtDate(ts: number): string {
    try {
      return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  }

  function handleExport() {
    if (ui.exportJob?.status === 'running') return; // already exporting
    onExport?.();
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

  const themeLabel = $derived(
    ui.theme === 'system' ? 'SYS' : ui.theme === 'dark' ? 'DARK' : 'LIGHT'
  );
</script>

<header class="topbar">
  <button
    class="topbar-brand mono-caps"
    onclick={() => openChangelog()}
    data-tip="What’s new — v{APP_VERSION}">SPLICE</button
  >
  <button
    class="topbar-version mono mobile-hide"
    onclick={() => openChangelog()}
    data-tip="What’s new in v{APP_VERSION}"
    aria-label="What’s new in version {APP_VERSION}">v{APP_VERSION}</button
  >
  <div class="topbar-project-wrap">
    <button
      class="topbar-project mono{switcherOpen ? ' is-open' : ''}"
      onclick={toggleSwitcher}
      data-tip="Switch project"
      title={project.name}>{project.name} <span class="proj-caret">▾</span></button
    >

    {#if switcherOpen}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="proj-backdrop"
        onclick={() => {
          switcherOpen = false;
        }}
      ></div>
      <div class="proj-dropdown">
        <div class="proj-dd-head mono">PROJECTS</div>
        <div class="proj-list">
          {#each projects as p (p.id)}
            <div class="proj-item{p.id === project.id ? ' is-current' : ''}">
              <button class="proj-open" onclick={() => switchTo(p.id)} title={p.name}>
                <span class="proj-name">{p.name}</span>
                <span class="proj-date mono"
                  >{p.id === project.id ? 'current' : fmtDate(p.updatedAt)}</span
                >
              </button>
              <button
                class="proj-del"
                data-tip="Delete project"
                disabled={p.id === project.id && projects.length === 1}
                onclick={(e) => removeProject(e, p)}>×</button
              >
            </div>
          {/each}
        </div>
        <button
          class="proj-new mono"
          onclick={() => {
            switcherOpen = false;
            onNewProject?.();
          }}>+ NEW PROJECT</button
        >
      </div>
    {/if}
  </div>
  <div class="topbar-actions">
    <div class="topbar-group">
      <button class="btn btn--mono" data-tip="Start a new project" onclick={() => onNewProject?.()}
        >+ NEW</button
      >
      <button
        class="btn btn--icon"
        data-tip="Project settings"
        onclick={() => onProjectSettings?.()}>⚙ SETTINGS</button
      >
    </div>
    <span class="tb-div"></span>
    <div class="topbar-group">
      <button
        class="btn btn--icon"
        disabled={!canUndo.value}
        onclick={() => dispatch({ type: 'UNDO' })}
        data-tip="Undo ( ⌘Z )">↶ UNDO</button
      >
      <button
        class="btn btn--icon"
        disabled={!canRedo.value}
        onclick={() => dispatch({ type: 'REDO' })}
        data-tip="Redo ( ⌘⇧Z )">↷ REDO</button
      >
    </div>
    <span class="tb-div"></span>
    <button
      class="btn btn--icon"
      data-tip="Toggle theme (system / dark / light)"
      onclick={cycleTheme}>☽ {themeLabel}</button
    >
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
      }}>⚑ REPORT</button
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
