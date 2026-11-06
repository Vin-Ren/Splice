<script lang="ts">
  import { ui, askConfirm } from '../state/ui.svelte.js';
  import {
    project,
    renameProject,
    assets,
    setAssetDuration,
    exportProjectJSON,
    projectFileName,
    importProjectJSON,
    listProjects,
    openProject,
    deleteProject,
    type ProjectRegistryEntry
  } from '../state/document.svelte.js';
  import type { ExportResolution } from '../state/ui.svelte.js';

  let fileInput = $state<HTMLInputElement>();
  let importError = $state('');

  // Project management
  let projects = $state<ProjectRegistryEntry[]>([]);

  function refreshProjects() {
    const list = listProjects();
    if (!list.some((p) => p.id === project.id)) {
      list.unshift({ id: project.id, name: project.name, updatedAt: Date.now() });
    }
    projects = list;
  }

  $effect(() => {
    if (ui.projectSettingsOpen) refreshProjects();
  });

  function switchTo(id: string) {
    openProject(id);
    ui.tour.openedProjects = true;
    ui.projectSettingsOpen = false;
  }

  async function removeProject(p: ProjectRegistryEntry) {
    const ok = await askConfirm(
      `Delete project "${p.name}"?\n\nThis permanently removes its timeline and asset list. Media files on disk are untouched.`,
      { title: 'Delete project', confirmLabel: 'DELETE', danger: true }
    );
    if (!ok) return;
    deleteProject(p.id);
    refreshProjects();
  }

  function newProject() {
    ui.projectSettingsOpen = false;
    ui.newProjectOpen = true;
  }

  function fmtDate(ts: number): string {
    try {
      return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  }

  // Properties of the most-recently-focused asset (shown when an asset was focused last).
  const focusedAsset = $derived(
    ui.lastFocused === 'asset' ? (assets.find((a) => a.id === ui.selectedAssetId) ?? null) : null
  );

  function onAssetDuration(e: Event) {
    const v = parseFloat((e.target as HTMLInputElement).value);
    if (focusedAsset && Number.isFinite(v) && v > 0) setAssetDuration(focusedAsset.id, v);
  }

  // Explicit sequence length (0 = auto, derived from clips).
  function onSeqDuration(e: Event) {
    const v = parseFloat((e.target as HTMLInputElement).value);
    project.settings.duration = Number.isFinite(v) && v > 0 ? v : 0;
  }

  const resolutions: { value: ExportResolution; label: string }[] = [
    { value: 'source', label: 'Source' },
    { value: '480p', label: '480p' },
    { value: '720p', label: '720p' },
    { value: '1080p', label: '1080p' },
    { value: '1440p', label: '1440p' },
    { value: '2160p', label: '2160p (4K)' },
    { value: 'custom', label: 'Custom W×H' }
  ];

  function onCustomWidth(e: Event) {
    const v = parseInt((e.target as HTMLInputElement).value, 10);
    if (Number.isFinite(v) && v > 0) project.settings.customWidth = v;
  }
  function onCustomHeight(e: Event) {
    const v = parseInt((e.target as HTMLInputElement).value, 10);
    if (Number.isFinite(v) && v > 0) project.settings.customHeight = v;
  }

  // Video/image assets available as a base-resolution source
  const videoAssets = $derived(assets.filter((a) => a.kind === 'video' || a.kind === 'image'));
  const fpsOptions = [24, 25, 30, 60];

  function cycleTheme() {
    const next = ui.theme === 'system' ? 'dark' : ui.theme === 'dark' ? 'light' : 'system';
    ui.theme = next;
    localStorage.setItem('splice_theme', next);
    if (next === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else if (next === 'light') document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
  }

  const themeLabel = $derived(
    ui.theme === 'system' ? 'SYS' : ui.theme === 'dark' ? 'DARK' : 'LIGHT'
  );

  function close() {
    ui.projectSettingsOpen = false;
  }

  function onNameInput(e: Event) {
    renameProject((e.target as HTMLInputElement).value);
  }

  function useSourceResolution() {
    project.settings.resolution = 'source';
  }

  // Download the current project as a .splice file.
  function exportProjectFile() {
    const blob = new Blob([exportProjectJSON()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = projectFileName();
    a.click();
    ui.tour.sharedFile = true;
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function pickProjectFile() {
    importError = '';
    fileInput?.click();
  }

  async function onProjectFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = (input.files ?? [])[0];
    input.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const err = importProjectJSON(text);
      if (err) {
        importError = err;
        return;
      }
      importError = '';
      ui.projectSettingsOpen = false; // switched into the imported project
    } catch {
      importError = 'Could not read the file.';
    }
  }
</script>

{#if ui.projectSettingsOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="shortcuts-overlay" onclick={close} role="presentation">
    <div
      class="shortcuts-dialog export-dialog"
      onclick={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      tabindex="-1"
    >
      <div class="shortcuts-head">
        <span class="mono-caps">Project Settings</span>
        <button class="btn btn--icon" onclick={close}>✕</button>
      </div>

      <div class="export-body">
        {#if focusedAsset}
          <div class="ps-section mono">ASSET · {focusedAsset.kind.toUpperCase()}</div>
          <div class="ps-prop">
            <span class="export-label mono">NAME</span><span
              class="ps-val mono"
              title={focusedAsset.name}>{focusedAsset.name}</span
            >
          </div>
          {#if focusedAsset.width > 0}
            <div class="ps-prop">
              <span class="export-label mono">DIMENSIONS</span><span class="ps-val mono"
                >{focusedAsset.width}×{focusedAsset.height}</span
              >
            </div>
          {/if}
          <div class="ps-prop">
            <span class="export-label mono">STATUS</span><span class="ps-val mono"
              >{focusedAsset.missing
                ? 'OFFLINE'
                : focusedAsset.loading
                  ? 'LOADING…'
                  : 'ONLINE'}</span
            >
          </div>
          <label class="export-field">
            <span class="export-label mono">DURATION</span>
            {#if focusedAsset.kind === 'image'}
              <input
                class="export-select mono"
                type="number"
                min="0.05"
                step="0.1"
                value={focusedAsset.duration.toFixed(2)}
                onchange={onAssetDuration}
                data-tip="Default length for new clips made from this image (existing clips keep their length)"
              />
            {:else}
              <span class="ps-val mono">{focusedAsset.duration.toFixed(2)}s · source</span>
            {/if}
          </label>
          <div class="ps-section mono">PROJECT</div>
        {/if}

        <div class="ps-section mono">PROJECTS</div>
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
                onclick={() => removeProject(p)}>&#215;</button
              >
            </div>
          {/each}
        </div>
        <button class="proj-new mono" onclick={newProject}>+ NEW PROJECT</button>

        <label class="export-field">
          <span class="export-label mono">PROJECT NAME</span>
          <input
            class="export-select mono"
            type="text"
            value={project.name}
            oninput={onNameInput}
            placeholder="Untitled Project"
            spellcheck="false"
          />
        </label>

        <div class="ps-section mono">APPEARANCE</div>
        <div class="ps-prop">
          <span class="export-label mono">THEME</span>
          <button class="btn btn--mono" onclick={cycleTheme}>{themeLabel}</button>
        </div>

        <div class="ps-section mono">RENDER / EXPORT DEFAULTS</div>

        <label class="export-field">
          <span class="export-label mono">RESOLUTION</span>
          <span class="ps-res">
            <select class="export-select mono" bind:value={project.settings.resolution}>
              {#each resolutions as r}<option value={r.value}>{r.label}</option>{/each}
            </select>
            <button
              class="btn btn--mono"
              onclick={useSourceResolution}
              disabled={project.settings.resolution === 'source'}
              data-tip="Match the first source clip's resolution">USE SOURCE</button
            >
          </span>
        </label>

        {#if project.settings.resolution === 'custom'}
          <div class="export-field ps-custom-dims">
            <span class="export-label mono">W × H</span>
            <span class="ps-res">
              <input
                class="export-select mono ps-dim-input"
                type="number"
                min="2"
                step="2"
                value={project.settings.customWidth ?? 1920}
                onchange={onCustomWidth}
                data-tip="Output width in pixels (must be even)"
              />
              <span class="mono ps-dim-sep">×</span>
              <input
                class="export-select mono ps-dim-input"
                type="number"
                min="2"
                step="2"
                value={project.settings.customHeight ?? 1080}
                onchange={onCustomHeight}
                data-tip="Output height in pixels (must be even)"
              />
            </span>
          </div>
        {:else if videoAssets.length > 0}
          <div class="export-field">
            <span class="export-label mono">BASE ASSET</span>
            <select
              class="export-select mono"
              value={project.settings.baseAssetId ?? ''}
              onchange={(e) => {
                project.settings.baseAssetId = (e.target as HTMLSelectElement).value || null;
              }}
              data-tip="Asset whose dimensions define the source aspect for presets"
            >
              <option value="">Auto (first clip)</option>
              {#each videoAssets as a}
                <option value={a.id}>{a.name} ({a.width}×{a.height})</option>
              {/each}
            </select>
          </div>
        {/if}

        <label class="export-field">
          <span class="export-label mono">FRAME RATE</span>
          <select class="export-select mono" bind:value={project.settings.fps}>
            {#each fpsOptions as f}<option value={f}>{f} fps</option>{/each}
          </select>
        </label>

        <label class="export-field">
          <span class="export-label mono">QUALITY</span>
          <select class="export-select mono" bind:value={project.settings.quality}>
            <option value="source">Match source bitrate</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
        </label>

        <label class="export-field">
          <span class="export-label mono">FORMAT</span>
          <select class="export-select mono" bind:value={project.settings.format}>
            <option value="auto">Auto (MP4 if supported)</option>
            <option value="mp4">MP4 · H.264/AAC</option>
            <option value="webm">WebM · VP9/Opus</option>
          </select>
        </label>

        <label class="export-field">
          <span class="export-label mono">SEQUENCE LENGTH</span>
          <span class="ps-res">
            <input
              class="export-select mono"
              type="number"
              min="0"
              step="0.1"
              value={project.settings.duration > 0 ? project.settings.duration : ''}
              placeholder="Auto (clips)"
              onchange={onSeqDuration}
              data-tip="Explicit timeline length in seconds; export renders exactly this long"
            />
            <button
              class="btn btn--mono"
              onclick={() => (project.settings.duration = 0)}
              disabled={project.settings.duration === 0}
              data-tip="Use the clips' length">AUTO</button
            >
          </span>
        </label>

        <div class="ps-section mono">PROJECT FILE</div>
        <div class="ps-file-row">
          <button
            class="btn btn--mono"
            onclick={exportProjectFile}
            data-tip="Save this project to a .splice file">⬇ EXPORT .splice</button
          >
          <button
            class="btn btn--mono"
            onclick={pickProjectFile}
            data-tip="Open a .splice file as a new project">⬆ IMPORT .splice</button
          >
        </div>
        <div class="ps-note mono">
          A .splice file stores the timeline, tracks and settings (not the media). To share a
          project, zip a folder with the .splice file next to its asset files: the recipient imports
          the .splice, then re-imports the whole folder (select all) to relink clips by filename.
        </div>
        {#if importError}<div class="ps-error mono">⚠ {importError}</div>{/if}

        <div class="export-actions">
          <button class="btn btn--mono btn--solid" onclick={close}>DONE</button>
        </div>
      </div>
    </div>
  </div>

  <input
    bind:this={fileInput}
    type="file"
    accept=".splice,application/json"
    style="display:none"
    onchange={onProjectFile}
  />
{/if}

<style>
  .export-dialog {
    width: min(440px, 92vw);
  }
  .export-body {
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    /* The dialog is a flex column capped at 82vh; let the body take the remaining
       height and scroll VERTICALLY instead of overflowing past the viewport on short
       screens. overflow-x stays hidden — content fits the width, never sideways-scrolls
       (setting only overflow-y:auto would let the browser compute overflow-x to auto). */
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden auto;
  }
  .export-field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .export-label {
    font-size: 10px;
    letter-spacing: 0.1em;
    color: var(--muted);
  }
  .export-select {
    font-family: var(--mono);
    font-size: 12px;
    padding: 5px 8px;
    border: 2px solid var(--ink);
    background: var(--surface);
    color: var(--ink);
    min-width: 200px;
    border-radius: 0;
  }
  .ps-section {
    font-size: 10px;
    letter-spacing: 0.1em;
    color: var(--muted);
    border-top: 2px solid var(--ink);
    padding-top: 12px;
    margin-top: 2px;
  }
  .ps-prop {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .ps-val {
    font-size: 12px;
    color: var(--ink);
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 240px;
    /* allow the value to shrink (and ellipsise) within a narrow row instead of
       forcing the row wider than the dialog */
    min-width: 0;
  }
  .ps-res {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .ps-res .export-select {
    min-width: 120px;
  }
  .ps-dim-input {
    min-width: 0;
    width: 80px;
    text-align: center;
  }
  .ps-dim-sep {
    font-size: 14px;
    color: var(--muted);
    flex: 0 0 auto;
  }
  .ps-custom-dims .ps-res {
    align-items: center;
  }
  .ps-file-row {
    display: flex;
    gap: 6px;
  }
  .ps-file-row .btn {
    flex: 1 1 auto;
    justify-content: center;
  }
  .ps-note {
    font-size: 10px;
    line-height: 1.5;
    color: var(--muted);
  }
  .ps-error {
    font-size: 10px;
    line-height: 1.5;
    color: var(--danger);
  }
  .export-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }

  /* Narrow viewports: a label + fixed-width control can't share one row inside a
     ~330px dialog, so stack each field (label above a full-width control) and let
     paired controls wrap to fit instead of being clipped. */
  @media (max-width: 480px) {
    .export-field {
      flex-direction: column;
      align-items: stretch;
      gap: 4px;
    }
    .export-select {
      min-width: 0;
      width: 100%;
    }
    .ps-res {
      flex-wrap: wrap;
    }
    .ps-res .export-select {
      min-width: 0;
      flex: 1 1 140px;
      width: auto;
    }
    .ps-file-row {
      flex-wrap: wrap;
    }
    .ps-file-row .btn {
      flex: 1 1 140px;
    }
    .export-actions {
      flex-wrap: wrap;
    }
  }
</style>
