<script lang="ts">
  import { ui, askConfirm } from '../state/ui.svelte.js';
  import {
    project,
    listProjects,
    openProject,
    deleteProject,
    exportProjectJSON,
    projectFileName,
    importProjectJSON,
    type ProjectRegistryEntry
  } from '../state/document.svelte.js';
  import { X, Trash2, Plus, Download, Upload } from '@lucide/svelte';

  let projects = $state<ProjectRegistryEntry[]>([]);
  let fileInput = $state<HTMLInputElement>();
  let error = $state('');
  function onWindowKeydown(event: KeyboardEvent) {
    if (ui.projectManagerOpen && event.key === 'Escape') {
      close();
      document.querySelector<HTMLButtonElement>('.topbar-project')?.focus();
    }
  }
  $effect(() => {
    if (ui.projectManagerOpen) projects = listProjects();
  });
  function close() {
    ui.projectManagerOpen = false;
  }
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
  async function remove(p: ProjectRegistryEntry) {
    if (
      !(await askConfirm(`Delete project “${p.name}”? This removes its timeline and asset list.`, {
        title: 'Delete project',
        confirmLabel: 'DELETE',
        danger: true
      }))
    )
      return;
    deleteProject(p.id);
    projects = listProjects();
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#if ui.projectManagerOpen}
  <div class="shortcuts-overlay" role="presentation" onclick={close}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_to_interactive_role -->
    <div
      class="shortcuts-dialog export-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="projects-title"
      tabindex="-1"
      onclick={(e) => e.stopPropagation()}
    >
      <header class="shortcuts-head">
        <span class="mono-caps" id="projects-title">Projects</span><button
          class="btn btn--icon"
          aria-label="Close projects"
          onclick={close}><X size={16} /></button
        >
      </header>
      <div class="export-body">
        <button
          class="btn btn--mono"
          onclick={() => {
            close();
            ui.projectSettingsOpen = true;
          }}>Project Settings</button
        >
        <div class="proj-list">
          {#each projects as p (p.id)}
            <div class="proj-item{p.id === project.id ? ' is-current' : ''}">
              <button
                class="proj-open"
                disabled={ui.exportJob?.status === 'running' || p.id === project.id}
                onclick={() => {
                  openProject(p.id);
                  close();
                }}
                ><span class="proj-name">{p.name}</span><span class="proj-date"
                  >{p.id === project.id ? 'current' : ''}</span
                ></button
              >
              <button
                class="proj-del"
                aria-label={`Delete ${p.name}`}
                disabled={ui.exportJob?.status === 'running' ||
                  (p.id === project.id && projects.length === 1)}
                onclick={() => remove(p)}><Trash2 size={14} /></button
              >
            </div>
          {/each}
        </div>
        <button
          class="btn btn--mono"
          disabled={ui.exportJob?.status === 'running'}
          onclick={() => {
            close();
            ui.newProjectOpen = true;
          }}><Plus size={14} /> NEW PROJECT</button
        >
        <div class="ps-file-row">
          <button class="btn btn--mono" onclick={downloadProject}
            ><Download size={14} /> DOWNLOAD .splice</button
          ><button
            class="btn btn--mono"
            disabled={ui.exportJob?.status === 'running'}
            onclick={() => fileInput?.click()}><Upload size={14} /> OPEN .splice</button
          >
        </div>
        <p class="ps-note">
          A .splice file stores the timeline and settings, not media. Re-import source files after
          opening it.
        </p>
        {#if error}<div class="ps-error">{error}</div>{/if}
      </div>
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
