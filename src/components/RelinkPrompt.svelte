<script lang="ts">
  import { pickMediaFiles, recoverMediaFile } from '../engine/mediaHandles.js';
  import { ui } from '../state/ui.svelte.js';
  import { assets, project } from '../state/document.svelte.js';
  import { formatTC } from '../utils/helpers.js';
  import type { Asset } from '../utils/helpers.js';
  import { X, CircleCheck } from '@lucide/svelte';

  // Re-importing relinks offline assets by filename — same handler the asset bin uses.
  let {
    onImport,
    onRestore
  }: {
    onImport: (files: File[]) => void;
    onRestore: (assetId: string, file: File) => void;
  } = $props();

  let fileInput = $state<HTMLInputElement>();

  // Offline assets still awaiting their bytes. Live — shrinks as files are relinked,
  // so the list updates in place and flips to the "all done" state when empty.
  const missing = $derived(assets.filter((a: Asset) => a.missing && !a.unsupported));

  function kindLabel(a: Asset): string {
    return a.kind === 'audio' ? 'AUD' : a.kind === 'image' ? 'IMG' : 'VID';
  }

  async function pickFiles() {
    const offline = [...missing];
    const recovered = await Promise.all(
      offline.map(
        async (asset) => [asset.id, await recoverMediaFile(project.id, asset.id, true)] as const
      )
    );
    const restoredIds = new Set<string>();
    for (const [assetId, file] of recovered) {
      if (file) {
        restoredIds.add(assetId);
        onRestore(assetId, file);
      }
    }
    if (restoredIds.size === offline.length) return;

    const files = await pickMediaFiles(() => fileInput?.click());
    if (files.length) onImport(files);
  }

  function onFiles(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length) onImport(files); // matches by name → flips offline assets online
  }

  function close() {
    ui.relinkPromptOpen = false;
  }
</script>

{#if ui.relinkPromptOpen}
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
        <span class="mono-caps">Relink Media</span>
        <button class="btn btn--icon" aria-label="Close relink prompt" onclick={close}
          ><X size={16} /></button
        >
      </div>

      <div class="export-body">
        {#if missing.length}
          <div class="np-note mono">
            Some original media files could not be reopened automatically. Re-import the {missing.length}
            file{missing.length === 1 ? '' : 's'} below to bring {missing.length === 1
              ? 'its'
              : 'their'} clips back online.
          </div>

          <ul class="rl-list">
            {#each missing as a (a.id)}
              <li class="rl-item">
                <span class="rl-kind mono">{kindLabel(a)}</span>
                <span class="rl-name">{a.name}</span>
                <span class="rl-dur mono">{formatTC(a.duration)}</span>
              </li>
            {/each}
          </ul>

          <div class="rl-tip mono">
            ⊕ Tip — pick several files at once. Splice relinks each one to the matching clip by
            filename, so you can restore the whole project in one go.
          </div>

          <div class="rl-actions">
            <button class="btn btn--mono rl-primary" onclick={pickFiles}>RE-IMPORT FILES…</button>
            <button class="btn btn--mono" onclick={close}>LATER</button>
          </div>
        {:else}
          <div class="rl-done mono">
            <CircleCheck size={14} /> All media relinked — you're good to go.
          </div>
          <div class="rl-actions rl-actions--end">
            <button class="btn btn--mono rl-primary" onclick={close}>DONE</button>
          </div>
        {/if}
      </div>
    </div>
  </div>

  <input
    bind:this={fileInput}
    type="file"
    multiple
    accept="video/*,audio/*,image/*"
    style="display:none"
    onchange={onFiles}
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
    font-size: 10px;
    line-height: 1.6;
    color: var(--muted);
  }

  .rl-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    max-height: 220px;
    overflow-y: auto;
    border: 2px solid var(--ink);
  }
  .rl-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 10px;
    border-bottom: 1px solid var(--border, var(--ink));
    background: var(--surface);
  }
  .rl-item:last-child {
    border-bottom: 0;
  }
  .rl-kind {
    flex: 0 0 auto;
    font-size: 9px;
    letter-spacing: 0.06em;
    padding: 1px 4px;
    border: 1px solid var(--ink);
    color: var(--muted);
  }
  .rl-name {
    flex: 1 1 auto;
    min-width: 0;
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rl-dur {
    flex: 0 0 auto;
    font-size: 10px;
    color: var(--muted);
  }

  .rl-tip {
    font-size: 10px;
    line-height: 1.6;
    color: var(--muted);
  }

  .rl-actions {
    display: flex;
    gap: 10px;
  }
  .rl-actions--end {
    justify-content: flex-end;
  }
  .rl-primary {
    flex: 1 1 auto;
  }

  .rl-done {
    font-size: 11px;
    line-height: 1.6;
    color: var(--ink);
  }
</style>
