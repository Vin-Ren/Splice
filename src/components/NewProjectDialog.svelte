<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { newProject, importProjectJSON, doc, assets } from '../state/document.svelte.js';
  import { X, ArrowDownToLine as ImportIcon, TriangleAlert, Plus } from '@lucide/svelte';

  // Called after a blank project is created or a .splice is imported, so the host
  // can reset the playhead / preview / selection.
  let { onCreated }: { onCreated?: () => void } = $props();

  let fileInput = $state<HTMLInputElement>();
  let importError = $state('');

  const hasWork = $derived(doc.clips.length > 0 || assets.length > 0);

  function close() {
    ui.newProjectOpen = false;
    importError = '';
  }

  function createBlank() {
    if (ui.exportJob?.status === 'running') return;
    newProject();
    onCreated?.();
    close();
  }

  function pickFile() {
    if (ui.exportJob?.status === 'running') return;
    importError = '';
    fileInput?.click();
  }

  async function onFile(e: Event) {
    if (ui.exportJob?.status === 'running') return;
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
      onCreated?.();
      close();
    } catch {
      importError = 'Could not read the file.';
    }
  }
</script>

{#if ui.newProjectOpen}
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
        <span class="mono-caps">New Project</span>
        <button class="btn btn--icon" aria-label="Close new project" onclick={close}
          ><X size={16} /></button
        >
      </div>

      <div class="export-body">
        {#if hasWork}
          <div class="np-note mono">
            Your current project stays saved and can be reopened from the project menu.
          </div>
        {/if}

        <div class="np-choices">
          <button class="np-choice" onclick={createBlank}>
            <span class="np-icon"><Plus size={18} /></span>
            <span class="np-choice-title mono-caps">Blank Project</span>
            <span class="np-choice-sub">Start with an empty timeline.</span>
          </button>
          <button class="np-choice" onclick={pickFile}>
            <span class="np-icon"><ImportIcon size={18} /></span>
            <span class="np-choice-title mono-caps">Import .splice</span>
            <span class="np-choice-sub"
              >Open a saved project file. Re-import its media folder to relink clips.</span
            >
          </button>
        </div>

        {#if importError}<div class="np-error mono">
            <TriangleAlert size={14} />
            {importError}
          </div>{/if}
      </div>
    </div>
  </div>

  <input
    bind:this={fileInput}
    type="file"
    accept=".splice,application/json"
    style="display:none"
    onchange={onFile}
  />
{/if}

<style>
  .export-dialog {
    width: min(460px, 92vw);
  }
  .export-body {
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .np-note {
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
  }
  .np-choices {
    display: flex;
    gap: 12px;
  }
  .np-choice {
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    text-align: left;
    padding: 16px 14px;
    cursor: pointer;
    border: 2px solid var(--ink);
    background: var(--surface);
    color: var(--ink);
    border-radius: 0;
    box-shadow: 3px 3px 0 var(--ink);
    transition:
      transform 0.08s,
      box-shadow 0.08s,
      background 0.08s;
  }
  .np-choice:hover {
    background: var(--hover);
    transform: translate(-1px, -1px);
    box-shadow: 4px 4px 0 var(--ink);
  }
  .np-choice:active {
    transform: translate(2px, 2px);
    box-shadow: 1px 1px 0 var(--ink);
  }
  .np-icon {
    font-size: 22px;
    line-height: 1;
  }
  .np-choice-title {
    font-size: 13px;
    letter-spacing: 0.06em;
  }
  .np-choice-sub {
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
  }
  .np-error {
    font-size: 12px;
    line-height: 1.5;
    color: var(--danger);
  }
</style>
