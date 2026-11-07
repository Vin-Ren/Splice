<script lang="ts">
  import { assets, project } from '../state/document.svelte.js';
  import type { ExportResolution } from '../state/ui.svelte.js';

  let { includeBaseAsset = false }: { includeBaseAsset?: boolean } = $props();

  const resolutions: { value: ExportResolution; label: string }[] = [
    { value: 'source', label: 'Source' },
    { value: '480p', label: '480p' },
    { value: '720p', label: '720p' },
    { value: '1080p', label: '1080p' },
    { value: '1440p', label: '1440p' },
    { value: '2160p', label: '2160p (4K)' },
    { value: 'custom', label: 'Custom W×H' }
  ];
  const videoAssets = $derived(
    assets.filter((asset) => asset.kind === 'video' || asset.kind === 'image')
  );
  const fpsOptions = [24, 25, 30, 60];

  function onCustomDimension(key: 'customWidth' | 'customHeight', event: Event) {
    const value = parseInt((event.target as HTMLInputElement).value, 10);
    if (Number.isFinite(value) && value > 0) project.settings[key] = value;
  }
</script>

<label class="export-field">
  <span class="export-label mono">RESOLUTION</span>
  <span class="settings-res">
    <select class="export-select mono" bind:value={project.settings.resolution}>
      {#each resolutions as resolution}
        <option value={resolution.value}>{resolution.label}</option>
      {/each}
    </select>
    <button
      class="btn btn--mono"
      onclick={() => (project.settings.resolution = 'source')}
      disabled={project.settings.resolution === 'source'}
      data-tip="Match the first source clip's resolution">USE SOURCE</button
    >
  </span>
</label>

{#if project.settings.resolution === 'custom'}
  <div class="export-field">
    <span class="export-label mono">W × H</span>
    <span class="settings-res">
      <input
        class="export-select mono settings-dim-input"
        type="number"
        min="2"
        step="2"
        value={project.settings.customWidth ?? 1920}
        onchange={(event) => onCustomDimension('customWidth', event)}
        data-tip="Output width in pixels (must be even)"
      />
      <span class="mono settings-dim-sep">×</span>
      <input
        class="export-select mono settings-dim-input"
        type="number"
        min="2"
        step="2"
        value={project.settings.customHeight ?? 1080}
        onchange={(event) => onCustomDimension('customHeight', event)}
        data-tip="Output height in pixels (must be even)"
      />
    </span>
  </div>
{:else if includeBaseAsset && videoAssets.length > 0}
  <label class="export-field">
    <span class="export-label mono">BASE ASSET</span>
    <select
      class="export-select mono"
      value={project.settings.baseAssetId ?? ''}
      onchange={(event) => {
        project.settings.baseAssetId = (event.target as HTMLSelectElement).value || null;
      }}
      data-tip="Asset whose dimensions define the source aspect for presets"
    >
      <option value="">Auto (first clip)</option>
      {#each videoAssets as asset}
        <option value={asset.id}>{asset.name} ({asset.width}×{asset.height})</option>
      {/each}
    </select>
  </label>
{/if}

<label class="export-field">
  <span class="export-label mono">FRAME RATE</span>
  <select class="export-select mono" bind:value={project.settings.fps}>
    {#each fpsOptions as fps}<option value={fps}>{fps} fps</option>{/each}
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

<style>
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
    min-width: 200px;
    padding: 5px 8px;
    border: 2px solid var(--ink);
    border-radius: 0;
    background: var(--surface);
    color: var(--ink);
    font-family: var(--mono);
    font-size: 12px;
  }
  .settings-res {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .settings-res .export-select {
    min-width: 120px;
  }
  .settings-dim-input {
    min-width: 0;
    width: 80px;
    text-align: center;
  }
  .settings-dim-sep {
    flex: 0 0 auto;
    color: var(--muted);
  }
  @media (max-width: 480px) {
    .export-field {
      flex-direction: column;
      align-items: stretch;
      gap: 4px;
    }
    .settings-res {
      width: 100%;
      flex-wrap: wrap;
    }
    .settings-res .export-select {
      min-width: 0;
      flex: 1 1 140px;
      width: auto;
    }
  }
</style>
