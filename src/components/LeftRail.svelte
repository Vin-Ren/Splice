<script lang="ts">
  import { pickMediaFiles, droppedMediaFiles } from '../engine/mediaHandles.js';
  import { assets, removeAsset, clearAssets } from '../state/document.svelte.js';
  import { ui, askConfirm, openMenu } from '../state/ui.svelte.js';
  import { posterColor, formatTC } from '../utils/helpers.js';
  import type { Asset } from '../utils/helpers.js';
  import { longpress } from '../utils/longpress.js';
  import { getThumbnails } from '../engine/visuals.svelte.js';
  import { ChevronLeft, X, Plus, ArrowDownToLine as ImportIcon, Link2 } from '@lucide/svelte';

  let {
    onImport,
    onRebind,
    onAddToTimeline,
    onAddToNewTrack
  }: {
    onImport: (files: File[]) => void;
    onRebind?: (assetId: string, file: File) => void;
    onAddToTimeline?: (asset: Asset) => void;
    onAddToNewTrack?: (asset: Asset, kind: 'video' | 'audio') => void;
  } = $props();

  let fileInput: HTMLInputElement;
  let rebindInput: HTMLInputElement;
  let rebindTargetId = '';
  let isDragOver = $state(false);

  async function handleImportClick() {
    const files = await pickMediaFiles(() => fileInput?.click());
    if (files.length) onImport(files);
  }

  function handleFiles(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (files.length) onImport(files);
    input.value = '';
  }

  function handleDragAsset(e: DragEvent, asset: Asset) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData('text/asset-id', asset.id);
    e.dataTransfer.effectAllowed = 'copy';
    (window as Window & { _dragAsset?: Asset | null })._dragAsset = asset;
  }

  function handleDragEnd() {
    (window as Window & { _dragAsset?: Asset | null })._dragAsset = null;
  }

  function selectAsset(id: string) {
    ui.selectedAssetId = id;
    ui.previewMode = 'asset';
    ui.lastFocused = 'asset';
  }

  // Open a file picker bound to a specific asset, to rebind ANY chosen file to it
  // (no filename match needed — the robust alternative to re-importing by name).
  async function startRebind(e: MouseEvent, id: string) {
    e.stopPropagation();
    rebindTargetId = id;
    const files = await pickMediaFiles(() => rebindInput?.click(), false);
    if (files[0]) {
      onRebind?.(id, files[0]);
      rebindTargetId = '';
    }
  }

  function handleRebindFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = (input.files ?? [])[0];
    if (file && rebindTargetId) onRebind?.(rebindTargetId, file);
    input.value = '';
    rebindTargetId = '';
  }

  function startResize(e: MouseEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    ui.tour.resized = true;
    const startX = e.clientX;
    const startW = ui.railWidth;
    function onMove(ev: MouseEvent) {
      ui.railWidth = Math.max(170, Math.min(400, startW + ev.clientX - startX));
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
    if (asset.kind === 'image' && asset.objectUrl) {
      return `background-image:url('${asset.objectUrl}');background-size:cover;background-position:center`;
    }
    if (asset.kind === 'video') {
      const strip = getThumbnails(asset.id);
      if (strip && strip.length > 0) {
        return `background-image:url('${strip[0].url}');background-size:cover;background-position:center`;
      }
    }
    return `background:${posterColor(asset.id)}`;
  }

  function openAssetMenu(x: number, y: number, asset: Asset) {
    const kind: 'video' | 'audio' = asset.kind === 'audio' ? 'audio' : 'video';
    openMenu(x, y, [
      { label: 'Add to timeline', onClick: () => onAddToTimeline?.(asset) },
      {
        label: `Add to new ${kind} track`,
        onClick: () => onAddToNewTrack?.(asset, kind)
      },
      { divider: true },
      {
        label: 'Remove asset',
        danger: true,
        onClick: () => removeAsset(asset.id)
      }
    ]);
  }

  function assetSub(asset: Asset): string {
    if (asset.kind === 'audio') return `AUD · ${formatTC(asset.duration)}`;
    if (asset.kind === 'image') return `IMG · ${formatTC(asset.duration)}`;
    return `${asset.width}×${asset.height} · ${formatTC(asset.duration)}`;
  }

  async function discardAsset(e: MouseEvent, id: string) {
    e.stopPropagation();
    // Shift+click skips the confirmation dialog (power-user quick delete).
    if (e.shiftKey) {
      removeAsset(id);
      return;
    }
    const a = assets.find((x: Asset) => x.id === id);
    const used = a ? `\n\nAny clips using "${a.name}" will be removed (this is undoable).` : '';
    const ok = await askConfirm(`Remove this asset from the bin?${used}`, {
      title: 'Remove asset',
      confirmLabel: 'REMOVE',
      danger: true
    });
    if (ok) removeAsset(id);
  }

  async function handleClearAssets() {
    if (assets.length === 0) return;
    const ok = await askConfirm(
      `Remove all ${assets.length} asset${assets.length === 1 ? '' : 's'} from the bin?\n\nEvery clip on the timeline will be removed (this is undoable).`,
      { title: 'Clear assets', confirmLabel: 'CLEAR ALL', danger: true }
    );
    if (ok) clearAssets();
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
  async function onRailDrop(e: DragEvent) {
    isDragOver = false;
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    const files = await droppedMediaFiles(e.dataTransfer);
    if (files.length) onImport(files);
  }
</script>

{#if ui.railOpen}
  <aside class="rail" ondragover={onRailDragOver} ondragleave={onRailDragLeave} ondrop={onRailDrop}>
    <div class="rail-head">
      <div class="rail-head-title">
        <span class="mono-caps rail-head-label"
          >Assets {#if assets.length}<span class="rail-count">{assets.length}</span>{/if}</span
        >
        <button
          class="btn btn--icon"
          onclick={() => {
            ui.railOpen = false;
            ui.tour.resized = true;
          }}
          aria-label="Collapse asset rail"
          data-tip="Collapse rail"><ChevronLeft size={14} /></button
        >
      </div>
      <div class="rail-head-actions">
        <button
          class="btn btn--mono rail-head-import"
          onclick={handleImportClick}
          data-tip="Import media files"><ImportIcon size={14} aria-hidden="true" /> IMPORT</button
        >
        <button
          class="btn btn--mono"
          disabled={assets.length === 0}
          onclick={handleClearAssets}
          data-tip="Remove all assets from the bin">CLEAR</button
        >
      </div>
    </div>

    <div class="rail-list">
      {#if assets.length === 0}
        <div class="rail-empty">DROP VIDEO, AUDIO<br />OR IMAGE FILES<br />TO IMPORT</div>
      {:else}
        {#each assets as asset (asset.id)}
          <div
            class="asset-row{ui.selectedAssetId === asset.id ? ' is-active' : ''}{asset.missing ||
            asset.unsupported
              ? ' asset-row--missing'
              : ''}"
            role="button"
            tabindex="0"
            draggable="true"
            onclick={() => selectAsset(asset.id)}
            onkeydown={(e) => {
              if (e.key === 'Enter') selectAsset(asset.id);
            }}
            ondragstart={(e) => handleDragAsset(e, asset)}
            ondragend={handleDragEnd}
            use:longpress={(x, y) => openAssetMenu(x, y, asset)}
            title={asset.missing || asset.unsupported
              ? `${asset.name} — re-import this file to relink`
              : asset.name}
          >
            <div
              class="asset-thumb{asset.kind === 'audio' ? ' asset-thumb--audio' : ''}"
              style={thumbStyle(asset)}
            >
              {#if asset.kind === 'audio'}<div class="wavebars"></div>{/if}
              {#if asset.missing || asset.unsupported}<span
                  class="asset-badge asset-badge--missing"
                  title="Needs binding — re-import this file"
                ></span>{/if}
              {#if asset.loading}<span class="asset-badge asset-badge--loading">…</span>{/if}
            </div>
            <div class="asset-meta">
              <div class="asset-name">{asset.name}</div>
              <div
                class="asset-sub{asset.missing || asset.unsupported ? ' asset-sub--missing' : ''}"
              >
                {assetSub(asset)}{asset.unsupported
                  ? ' · UNSUPPORTED'
                  : asset.missing
                    ? ' · OFFLINE'
                    : ''}{asset.loading
                  ? ' · LOADING…'
                  : asset.audioStatus === 'loading'
                    ? ' · PREPARING AUDIO…'
                    : asset.audioStatus === 'error'
                      ? ' · AUDIO UNAVAILABLE'
                      : ''}
              </div>
            </div>
            {#if asset.missing || asset.unsupported}
              <button
                class="asset-relink"
                data-tip="Rebind — pick the media file for this asset (any filename)"
                onclick={(e) => startRebind(e, asset.id)}
                onmousedown={(e) => e.stopPropagation()}
                ><Link2 size={12} aria-hidden="true" /> RELINK</button
              >
            {:else}
              <button
                class="asset-add"
                data-tip="Add to timeline"
                onclick={(e) => {
                  e.stopPropagation();
                  onAddToTimeline?.(asset);
                }}
                onmousedown={(e) => e.stopPropagation()}
                ><Plus size={12} aria-hidden="true" /> ADD</button
              >
            {/if}
            <button
              class="asset-remove th-btn"
              aria-label={`Remove ${asset.name}`}
              data-tip="Remove asset (Shift-click to skip confirm)"
              onclick={(e) => discardAsset(e, asset.id)}
              onmousedown={(e) => e.stopPropagation()}><X size={14} /></button
            >
          </div>
        {/each}
      {/if}
    </div>

    {#if isDragOver}
      <div class="rail-dropzone"><span class="mono">DROP TO IMPORT</span></div>
    {/if}

    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="rail-resize-handle"
      role="separator"
      aria-label="Resize asset panel"
      onmousedown={startResize}
    ></div>
  </aside>
{:else}
  <div
    class="rail rail--closed"
    role="button"
    tabindex="0"
    onclick={() => {
      ui.railOpen = true;
    }}
    onkeydown={(e) => {
      if (e.key === 'Enter') ui.railOpen = true;
    }}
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

<input
  bind:this={rebindInput}
  type="file"
  accept="video/*,audio/*,image/*"
  style="display:none"
  onchange={handleRebindFile}
/>
