<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import {
    project,
    renameProject,
    exportProjectJSON,
    projectFileName,
    importProjectJSON
  } from '../state/document.svelte.js';
  import ExportSettingsFields from './ExportSettingsFields.svelte';
  import { X, ArrowUpFromLine as ExportIcon, ArrowDownToLine as ImportIcon } from '@lucide/svelte';

  let fileInput = $state<HTMLInputElement>();
  let error = $state('');

  function downloadProject() {
    const url = URL.createObjectURL(new Blob([exportProjectJSON()], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = projectFileName();
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    ui.tour.sharedFile = true;
  }
  async function importFile(event: Event) {
    if (ui.exportJob?.status === 'running') return;
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const message = importProjectJSON(await file.text());
      if (message) error = message;
      else close();
    } catch {
      error = 'Could not read the file.';
    }
  }

  // Explicit sequence length (0 = auto, derived from clips).
  function onSeqDuration(e: Event) {
    const v = parseFloat((e.target as HTMLInputElement).value);
    project.settings.duration = Number.isFinite(v) && v > 0 ? v : 0;
  }

  function close() {
    ui.projectSettingsOpen = false;
    error = '';
  }

  function onNameInput(e: Event) {
    renameProject((e.target as HTMLInputElement).value);
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (ui.projectSettingsOpen && event.key === 'Escape') close();
  }}
/>

{#if ui.projectSettingsOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="shortcuts-overlay" onclick={close} role="presentation">
    <div
      class="shortcuts-dialog project-dialog"
      onclick={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-settings-title"
      tabindex="-1"
    >
      <div class="shortcuts-head">
        <span class="mono-caps" id="project-settings-title">Project Settings</span>
        <button class="btn btn--icon" aria-label="Close project settings" onclick={close}
          ><X size={16} aria-hidden="true" /></button
        >
      </div>
      <div class="project-dialog-body">
        <section class="project-section" aria-labelledby="sequence-title">
          <h2 class="project-section-title" id="sequence-title">Timeline</h2>
          <label class="project-field">
            <span class="project-field-label">PROJECT NAME</span>
            <input
              class="project-field-input"
              type="text"
              value={project.name}
              oninput={onNameInput}
              placeholder="Untitled Project"
              spellcheck="false"
            />
          </label>
          <label class="project-field">
            <span class="project-field-label">TIMELINE DURATION</span>
            <span class="project-field-pair">
              <input
                class="project-field-input"
                type="number"
                min="0"
                step="0.1"
                value={project.settings.duration > 0 ? project.settings.duration : ''}
                placeholder="Auto (clips)"
                aria-describedby="timeline-duration-help"
                onchange={onSeqDuration}
                data-tip="Timeline length in seconds; leave on Auto to follow the clips"
              />
              <button
                class="btn btn--mono"
                onclick={() => (project.settings.duration = 0)}
                disabled={project.settings.duration === 0}>AUTO</button
              >
            </span>
          </label>
          <p class="project-note" id="timeline-duration-help">
            Duration in seconds. Auto follows the last clip. A shorter duration cuts the export; a
            longer one adds blank video and silence after the clips.
          </p>
        </section>
        <section class="project-section" aria-labelledby="export-defaults-title">
          <h2 class="project-section-title" id="export-defaults-title">Export defaults</h2>
          <p class="project-note">
            Saved with this project. You can also adjust these when exporting.
          </p>
          <ExportSettingsFields includeBaseAsset />
        </section>
        <section class="project-section" aria-labelledby="project-file-title">
          <h2 class="project-section-title" id="project-file-title">Project file</h2>
          <p class="project-note">
            A .splice file saves the timeline and settings. Keep your media files separately and
            re-import them after opening the project.
          </p>
          <div class="ps-file-row">
            <button class="btn btn--mono" onclick={downloadProject}
              ><ExportIcon size={14} aria-hidden="true" /> EXPORT .splice</button
            >
            <button
              class="btn btn--mono"
              disabled={ui.exportJob?.status === 'running'}
              onclick={() => fileInput?.click()}
              ><ImportIcon size={14} aria-hidden="true" /> IMPORT .splice</button
            >
          </div>
          {#if error}<p class="ps-error" role="alert">{error}</p>{/if}
        </section>
      </div>
      <footer class="project-dialog-footer">
        <span class="project-note">Changes saved automatically</span>
        <button class="btn btn--mono btn--solid" onclick={close}>DONE</button>
      </footer>
    </div>
  </div>
  <input
    bind:this={fileInput}
    type="file"
    accept=".splice,application/json"
    hidden
    onchange={importFile}
  />
{/if}
