<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import {
    project, renameProject,
    exportProjectJSON, projectFileName, importProjectJSON,
  } from '../state/document.svelte.js';
  import type { ExportResolution } from '../state/ui.svelte.js';

  let fileInput = $state<HTMLInputElement>();
  let importError = $state('');

  const resolutions: { value: ExportResolution; label: string }[] = [
    { value: 'source', label: 'Source' },
    { value: '480p', label: '480p' },
    { value: '720p', label: '720p' },
    { value: '1080p', label: '1080p' },
    { value: '1440p', label: '1440p' },
    { value: '2160p', label: '2160p (4K)' },
  ];
  const fpsOptions = [24, 25, 30, 60];

  function close() { ui.projectSettingsOpen = false; }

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
      if (err) { importError = err; return; }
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
    <div class="shortcuts-dialog export-dialog" onclick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" tabindex="-1">
      <div class="shortcuts-head">
        <span class="mono-caps">Project Settings</span>
        <button class="btn btn--icon" onclick={close}>✕</button>
      </div>

      <div class="export-body">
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
              data-tip="Match the first source clip's resolution"
            >USE SOURCE</button>
          </span>
        </label>

        <label class="export-field">
          <span class="export-label mono">FRAME RATE</span>
          <select class="export-select mono" bind:value={project.settings.fps}>
            {#each fpsOptions as f}<option value={f}>{f} fps</option>{/each}
          </select>
        </label>

        <label class="export-field">
          <span class="export-label mono">QUALITY</span>
          <select class="export-select mono" bind:value={project.settings.quality}>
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

        <div class="ps-section mono">PROJECT FILE</div>
        <div class="ps-file-row">
          <button class="btn btn--mono" onclick={exportProjectFile} data-tip="Save this project to a .splice file">⬇ EXPORT .splice</button>
          <button class="btn btn--mono" onclick={pickProjectFile} data-tip="Open a .splice file as a new project">⬆ IMPORT .splice</button>
        </div>
        <div class="ps-note mono">
          A .splice file stores the timeline, tracks and settings (not the media). Importing
          opens it as a new project; re-import the media files to relink them.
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
  .export-dialog { width: min(440px, 92vw); }
  .export-body { padding: 18px; display: flex; flex-direction: column; gap: 12px; }
  .export-field { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .export-label { font-size: 10px; letter-spacing: .1em; color: var(--muted); }
  .export-select {
    font-family: var(--mono); font-size: 12px; padding: 5px 8px;
    border: 2px solid var(--ink); background: var(--surface); color: var(--ink);
    min-width: 200px; border-radius: 0;
  }
  .ps-section {
    font-size: 10px; letter-spacing: .1em; color: var(--muted);
    border-top: 2px solid var(--ink); padding-top: 12px; margin-top: 2px;
  }
  .ps-res { display: flex; gap: 6px; align-items: center; }
  .ps-res .export-select { min-width: 120px; }
  .ps-file-row { display: flex; gap: 6px; }
  .ps-file-row .btn { flex: 1 1 auto; justify-content: center; }
  .ps-note { font-size: 10px; line-height: 1.5; color: var(--muted); }
  .ps-error { font-size: 10px; line-height: 1.5; color: var(--danger); }
  .export-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
</style>
