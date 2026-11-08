<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { ui, askConfirm } from '../state/ui.svelte.js';
  import {
    project,
    listProjects,
    openProject,
    deleteProject,
    renameSavedProject,
    type ProjectRegistryEntry
  } from '../state/document.svelte.js';
  import { X, Trash2, Plus, Folder, FolderOpen, Check, Pencil } from '@lucide/svelte';

  let projects = $state<ProjectRegistryEntry[]>([]);
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(openTimer));
  let editingId = $state<string | null>(null);
  let draftName = $state('');
  let renameError = $state('');
  async function beginRename(p: ProjectRegistryEntry) {
    clearTimeout(openTimer);
    editingId = p.id;
    draftName = p.name;
    renameError = '';
    await tick();
    const input = document.querySelector<HTMLInputElement>('.project-rename-input');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  }
  function saveName() {
    if (!editingId) return;
    if (!draftName.trim()) {
      renameError = 'Enter a project name.';
      return;
    }
    if (!renameSavedProject(editingId, draftName)) {
      renameError = 'Could not save the name. Try again.';
      return;
    }
    editingId = null;
    projects = listProjects();
  }
  function onWindowKeydown(event: KeyboardEvent) {
    if (ui.projectManagerOpen && event.key === 'Escape') {
      if (editingId) {
        editingId = null;
        return;
      }
      close();
      document.querySelector<HTMLButtonElement>('.topbar-project')?.focus();
    }
  }
  $effect(() => {
    if (ui.projectManagerOpen) projects = listProjects();
  });
  function close() {
    clearTimeout(openTimer);
    editingId = null;
    ui.projectManagerOpen = false;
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

{#snippet projectCardContent(p: ProjectRegistryEntry)}
  {#if p.id === project.id}<FolderOpen size={18} aria-hidden="true" />{:else}<Folder
      size={18}
      aria-hidden="true"
    />{/if}
  <span class="project-entry-copy">
    <span class="project-name-slot">
      <span class="proj-name" class:is-hidden={editingId === p.id}>{p.name}</span>
      {#if editingId === p.id}
        <input
          class="project-rename-input"
          aria-label="Project name"
          aria-invalid={!!renameError}
          aria-describedby={renameError ? `rename-error-${p.id}` : undefined}
          bind:value={draftName}
          oninput={() => (renameError = '')}
          onblur={saveName}
          onkeydown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              saveName();
            }
          }}
        />
      {/if}
    </span>
    <span class="project-entry-date" id={`project-dates-${p.id}`}
      ><span
        >Created <time datetime={p.createdAt ? new Date(p.createdAt).toISOString() : undefined}
          >{p.createdAt
            ? new Date(p.createdAt).toLocaleString(undefined, {
                dateStyle: 'medium',
                timeStyle: 'short'
              })
            : 'Not recorded'}</time
        ></span
      >
      <span
        >Last updated <time datetime={new Date(p.updatedAt).toISOString()}
          >{new Date(p.updatedAt).toLocaleString(undefined, {
            dateStyle: 'medium',
            timeStyle: 'short'
          })}</time
        ></span
      ></span
    >
  </span>
  {#if p.id === project.id}<span class="project-current" aria-hidden="true"
      ><Check size={12} /> CURRENT</span
    >{/if}
{/snippet}

{#if ui.projectManagerOpen}
  <div class="shortcuts-overlay" role="presentation" onclick={close}>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_to_interactive_role -->
    <div
      class="shortcuts-dialog project-dialog"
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
      <div class="project-dialog-body">
        <p class="project-note">
          {projects.length} saved {projects.length === 1 ? 'project' : 'projects'} in this browser. Select
          a project to open it.
        </p>
        <ul class="projects-list" aria-label="Saved projects">
          {#each projects as p (p.id)}
            <li class="proj-item" class:is-current={p.id === project.id}>
              {#if editingId === p.id}
                <div class="proj-open is-renaming">
                  {@render projectCardContent(p)}
                </div>
              {:else}
                <button
                  class="proj-open"
                  aria-label={p.name}
                  aria-describedby={`project-dates-${p.id}`}
                  disabled={ui.exportJob?.status === 'running'}
                  ondblclick={() => beginRename(p)}
                  onclick={() => {
                    clearTimeout(openTimer);
                    if (p.id === project.id) return;
                    openTimer = setTimeout(() => {
                      openProject(p.id);
                      close();
                    }, 280);
                  }}>{@render projectCardContent(p)}</button
                >
              {/if}
              <button
                class="btn btn--icon"
                aria-label={editingId === p.id ? 'Save' : `Rename ${p.name}`}
                data-tip={editingId === p.id
                  ? 'Save name (Enter) · Escape to cancel'
                  : 'Rename project'}
                disabled={ui.exportJob?.status === 'running'}
                onpointerdown={(event) => {
                  if (editingId === p.id) event.preventDefault();
                }}
                onclick={() => {
                  if (editingId === p.id) saveName();
                  else beginRename(p);
                }}
                >{#if editingId === p.id}<Check size={14} />{:else}<Pencil size={14} />{/if}</button
              >
              {#if editingId === p.id && renameError}
                <span class="project-rename-error ps-error" id={`rename-error-${p.id}`} role="alert"
                  >{renameError}</span
                >
              {/if}
              <button
                class="proj-del"
                aria-label={`Delete ${p.name}`}
                data-tip="Delete project"
                disabled={ui.exportJob?.status === 'running' ||
                  (p.id === project.id && projects.length === 1)}
                onclick={() => remove(p)}><Trash2 size={14} aria-hidden="true" /></button
              >
            </li>
          {/each}
        </ul>
      </div>
      <footer class="project-dialog-footer">
        <span class="project-note">Create a blank project or import a .splice file.</span>
        <button
          class="btn btn--mono btn--solid"
          disabled={ui.exportJob?.status === 'running'}
          onclick={() => {
            close();
            ui.newProjectOpen = true;
          }}><Plus size={14} aria-hidden="true" /> NEW PROJECT</button
        >
      </footer>
    </div>
  </div>
{/if}

<style>
  .project-name-slot {
    position: relative;
    display: block;
    min-width: 0;
  }
  .proj-name {
    display: block;
    line-height: 18px;
  }
  .proj-name.is-hidden {
    visibility: hidden;
  }
  .project-rename-input {
    position: absolute;
    inset: 0;
    width: 100%;
    min-width: 0;
    height: 18px;
    padding: 0;
    border: 0;
    border-bottom: 1px dashed var(--muted);
    border-radius: 0;
    outline: none;
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: 12px;
    line-height: 18px;
    caret-color: var(--ink);
  }
  .project-rename-input:focus {
    border-bottom-style: solid;
  }
  .project-rename-input[aria-invalid='true'] {
    border-color: var(--danger);
  }
  .project-rename-error {
    position: absolute;
    top: 100%;
    left: 0;
    z-index: 1;
    background: var(--surface);
    border: 1px solid var(--danger);
    padding: 4px 8px;
  }
  .projects-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .proj-item {
    position: relative;
    gap: 6px;
  }
  .proj-open {
    justify-content: flex-start;
    font: inherit;
    gap: 12px;
    padding: 12px;
    border-color: var(--divider);
  }
  .proj-open:disabled {
    cursor: default;
  }
  .proj-open:disabled:hover {
    background: transparent;
    border-color: var(--divider);
  }
  .is-current .proj-open,
  .is-current .proj-open:disabled:hover {
    border-color: var(--ink);
    background: var(--hover);
  }
  .project-entry-copy {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }
  .proj-name {
    text-align: left;
  }
  .project-entry-date {
    display: flex;
    flex-direction: column;
    gap: 3px;
    color: var(--muted);
    font-size: 11px;
    text-align: left;
  }
  .project-current {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    font: 9px var(--mono);
  }
  .proj-del {
    width: 32px;
  }
  .project-dialog-footer .project-note {
    max-width: 230px;
  }
  @media (max-width: 480px) {
    .project-dialog-footer {
      align-items: stretch;
      flex-direction: column;
    }
  }
</style>
