<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { project, renameProject } from '../state/document.svelte.js';
  import ExportSettingsFields from './ExportSettingsFields.svelte';
  import { X } from '@lucide/svelte';

  // Explicit sequence length (0 = auto, derived from clips).
  function onSeqDuration(e: Event) {
    const v = parseFloat((e.target as HTMLInputElement).value);
    project.settings.duration = Number.isFinite(v) && v > 0 ? v : 0;
  }

  function close() {
    ui.projectSettingsOpen = false;
  }

  function onNameInput(e: Event) {
    renameProject((e.target as HTMLInputElement).value);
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
        <button class="btn btn--icon" aria-label="Close project settings" onclick={close}
          ><X size={16} /></button
        >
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

        <div class="ps-section mono">PROJECT · {project.name}</div>
        <div class="ps-note mono">These export defaults are saved with this project.</div>

        <ExportSettingsFields includeBaseAsset />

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

        <div class="export-actions">
          <button class="btn btn--mono btn--solid" onclick={close}>DONE</button>
        </div>
      </div>
    </div>
  </div>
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
  .ps-res {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .ps-res .export-select {
    min-width: 120px;
  }
  .ps-note {
    font-size: 10px;
    line-height: 1.5;
    color: var(--muted);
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
    .export-actions {
      flex-wrap: wrap;
    }
  }
</style>
