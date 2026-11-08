<script lang="ts">
  import { assets, project } from '../state/document.svelte.js';
  import Select from './ui/Select.svelte';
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

<div class="project-field">
  <span class="project-field-label">RESOLUTION</span>
  <span class="settings-res">
    <Select
      label="RESOLUTION"
      value={project.settings.resolution}
      options={resolutions}
      onchange={(value) => (project.settings.resolution = value as ExportResolution)}
    />
    <button
      class="btn btn--mono"
      onclick={() => (project.settings.resolution = 'source')}
      disabled={project.settings.resolution === 'source'}
      data-tip="Match the first source clip's resolution">USE SOURCE</button
    >
  </span>
</div>

{#if project.settings.resolution === 'custom'}
  <div class="project-field">
    <span class="project-field-label">W × H</span>
    <span class="settings-res">
      <input
        class="project-field-input settings-dim-input"
        type="number"
        min="2"
        step="2"
        value={project.settings.customWidth ?? 1920}
        onchange={(event) => onCustomDimension('customWidth', event)}
        data-tip="Output width in pixels (must be even)"
      />
      <span class="mono settings-dim-sep">×</span>
      <input
        class="project-field-input settings-dim-input"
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
  <div class="project-field">
    <span class="project-field-label">BASE ASSET</span>
    <Select
      label="BASE ASSET"
      value={project.settings.baseAssetId ?? ''}
      options={[
        { value: '', label: 'Auto (first clip)' },
        ...videoAssets.map((asset) => ({
          value: asset.id,
          label: `${asset.name} (${asset.width}×${asset.height})`
        }))
      ]}
      onchange={(value) => (project.settings.baseAssetId = value || null)}
    />
  </div>
{/if}

<div class="project-field">
  <span class="project-field-label">FRAME RATE</span>
  <Select
    label="FRAME RATE"
    value={String(project.settings.fps)}
    options={fpsOptions.map((fps) => ({ value: String(fps), label: `${fps} fps` }))}
    onchange={(value) => (project.settings.fps = Number(value))}
  />
</div>

<div class="project-field">
  <span class="project-field-label">QUALITY</span>
  <Select
    label="QUALITY"
    value={project.settings.quality}
    options={[
      { value: 'source', label: 'Match source bitrate' },
      { value: 'high', label: 'High' },
      { value: 'medium', label: 'Medium' },
      { value: 'low', label: 'Low' }
    ]}
    onchange={(value) => (project.settings.quality = value as typeof project.settings.quality)}
  />
</div>

<div class="project-field">
  <span class="project-field-label">FORMAT</span>
  <Select
    label="FORMAT"
    value={project.settings.format}
    options={[
      { value: 'auto', label: 'Auto (MP4 if supported)' },
      { value: 'mp4', label: 'MP4 · H.264/AAC' },
      { value: 'webm', label: 'WebM · VP9/Opus' }
    ]}
    onchange={(value) => (project.settings.format = value as typeof project.settings.format)}
  />
</div>

<style>
  .settings-res {
    display: flex;
    align-items: stretch;
    gap: 6px;
    min-width: 0;
  }
  .settings-res :global(.ds-select-trigger),
  .settings-res .project-field-input {
    flex: 1;
    width: 0;
  }
  .settings-dim-input {
    text-align: center;
  }
  .settings-dim-sep {
    flex: 0 0 auto;
    align-self: center;
    color: var(--muted);
  }
</style>
