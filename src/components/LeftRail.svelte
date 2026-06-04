<script lang="ts">
  import { assets } from '../state/document.svelte.js';
  import { ui } from '../state/ui.svelte.js';
  import { posterColor, formatTC } from '../utils/helpers.js';
  import type { Asset } from '../utils/helpers.js';

  let { onImport }: { onImport: (names: string[]) => void } = $props();

  let fileInput: HTMLInputElement;
  let isDragOver = $state(false);

  function handleImportClick() {
    fileInput?.click();
  }

  function handleFiles(e: Event) {
    const input = e.target as HTMLInputElement;
    const names = Array.from(input.files ?? []).map((f) => f.name);
    onImport(names.length ? names : []);
    input.value = '';
  }

  function handleDragAsset(e: DragEvent, asset: Asset) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData('text/asset-id', asset.id);
    e.dataTransfer.effectAllowed = 'copy';
    (window as any)._dragAsset = asset;
  }

  function handleDragEnd() {
    (window as any)._dragAsset = null;
  }

  function selectAsset(id: string) {
    ui.selectedAssetId = id;
    ui.previewMode = 'asset';
  }

  function startResize(e: MouseEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = ui.railWidth;
    function onMove(ev: MouseEvent) {
      ui.railWidth = Math.max(120, Math.min(400, startW + ev.clientX - startX));
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function thumbStyle(asset: Asset) {
    if (asset.kind === 'audio') return '';
    return `background:${posterColor(asset.id)}`;
  }

  function assetSub(asset: Asset): string {
    if (asset.kind === 'audio') return `AUD · ${formatTC(asset.duration)}`;
    if (asset.kind === 'image') return `IMG · ${formatTC(asset.duration)}`;
    return `${asset.width}×${asset.height} · ${formatTC(asset.duration)}`;
  }

  function onRailDragOver(e: DragEvent) {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      isDragOver = true;
    }
  }
  function onRailDragLeave(e: DragEvent) {
    if (!(e.relatedTarget && (e.currentTarget as Element).contains(e.relatedTarget as Node))) {
      isDragOver = false;
    }
  }
  function onRailDrop(e: DragEvent) {
    isDragOver = false;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    onImport(files.map((f) => f.name));
  }
</script>

{#if ui.railOpen}
<aside
  class="rail"
  ondragover={onRailDragOver}
  ondragleave={onRailDragLeave}
  ondrop={onRailDrop}
>
  <div class="rail-head">
    <span class="mono-caps">Assets</span>
    <div class="rail-head-actions">
      <button class="btn btn--mono" onclick={handleImportClick} data-tip="Import media files">+ IMPORT</button>
      <button class="btn btn--icon" onclick={() => { ui.railOpen = false; }} data-tip="Collapse rail">‹</button>
    </div>
  </div>

  <div class="rail-list">
    {#if assets.length === 0}
      <div class="rail-empty">DROP VIDEO, AUDIO<br />OR IMAGE FILES<br />TO IMPORT</div>
    {:else}
      {#each assets as asset (asset.id)}
        <div
          class="asset-row{ui.selectedAssetId === asset.id ? ' is-active' : ''}"
          role="button"
          tabindex="0"
          draggable="true"
          onclick={() => selectAsset(asset.id)}
          onkeydown={(e) => { if (e.key === 'Enter') selectAsset(asset.id); }}
          ondragstart={(e) => handleDragAsset(e, asset)}
          ondragend={handleDragEnd}
          title={asset.name}
        >
          <div class="asset-thumb{asset.kind === 'audio' ? ' asset-thumb--audio' : ''}" style={thumbStyle(asset)}>
            {#if asset.kind === 'audio'}<div class="wavebars"></div>{/if}
            {#if asset.missing}<span style="position:absolute;right:2px;bottom:1px;font-size:7px;color:#c0392b;font-family:var(--mono)">!</span>{/if}
          </div>
          <div class="asset-meta">
            <div class="asset-name">{asset.name}</div>
            <div class="asset-sub">{assetSub(asset)}{asset.missing ? ' · OFFLINE' : ''}</div>
          </div>
        </div>
      {/each}
    {/if}
  </div>

  {#if isDragOver}
    <div class="rail-dropzone"><span class="mono">DROP TO IMPORT</span></div>
  {/if}

  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div class="rail-resize-handle" role="separator" aria-label="Resize asset panel" onmousedown={startResize}></div>
</aside>
{:else}
<div
  class="rail rail--closed"
  role="button"
  tabindex="0"
  onclick={() => { ui.railOpen = true; }}
  onkeydown={(e) => { if (e.key === 'Enter') ui.railOpen = true; }}
>
  <span class="rail-reopen mono">Assets</span>
</div>
{/if}

<input
  bind:this={fileInput}
  type="file"
  multiple
  accept="video/*,audio/*,image/*"
  style="display:none"
  onchange={handleFiles}
/>
