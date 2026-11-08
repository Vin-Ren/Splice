<script lang="ts">
  import { assets, doc, project } from '../state/document.svelte.js';
  import Select from './ui/Select.svelte';
  import type { ExportResolution } from '../utils/helpers.js';
  import {
    evenFloorDimension,
    evenDimension,
    formatAspectRatio,
    resolveProjectDimensions
  } from '../utils/projectDimensions.js';

  let {
    includeSourceSelector = false,
    resolutionOnly = false
  }: { includeSourceSelector?: boolean; resolutionOnly?: boolean } = $props();

  const sourceAsset = $derived.by(() => {
    const base = assets.find(
      (asset) =>
        asset.id === project.settings.baseAssetId &&
        (asset.kind === 'video' || asset.kind === 'image') &&
        asset.width > 0 &&
        asset.height > 0
    );
    if (base) return base;
    for (const clip of doc.clips) {
      if (clip.missing) continue;
      const asset = assets.find(
        (candidate) =>
          candidate.id === clip.sourceId &&
          !candidate.missing &&
          (candidate.kind === 'video' || candidate.kind === 'image') &&
          candidate.width > 0 &&
          candidate.height > 0
      );
      if (asset) return asset;
    }
    return (
      assets.find(
        (asset) =>
          (asset.kind === 'video' || asset.kind === 'image') && asset.width > 0 && asset.height > 0
      ) ?? null
    );
  });
  const sourceDimensions = $derived(
    sourceAsset ? { width: sourceAsset.width, height: sourceAsset.height } : null
  );
  const sourceResolution = $derived(
    sourceAsset
      ? `${evenFloorDimension(sourceAsset.width)}x${evenFloorDimension(sourceAsset.height)}`
      : null
  );
  const sourceOptionName = $derived(resolutionOnly ? 'Canvas' : 'Source');
  const resolutions = $derived<{ value: ExportResolution; label: string }[]>([
    {
      value: 'source',
      label: sourceResolution ? `${sourceOptionName} (${sourceResolution})` : sourceOptionName
    },
    { value: '480p', label: '480p' },
    { value: '720p', label: '720p' },
    { value: '1080p', label: '1080p' },
    { value: '1440p', label: '1440p' },
    { value: '2160p', label: '2160p (4K)' },
    { value: 'custom', label: 'Custom' }
  ]);
  const fpsOptions = [24, 25, 30, 60];
  const dimensions = $derived(resolveProjectDimensions(project.settings, sourceDimensions));
  const aspectRatio = $derived(formatAspectRatio(dimensions));

  function onResolution(value: string) {
    if (value === 'custom') {
      if (project.settings.resolution !== 'custom') {
        project.settings.customWidth = dimensions.width;
        project.settings.customHeight = dimensions.height;
      }
      project.settings.aspectRatio = 'custom';
    } else if (value === 'source') {
      project.settings.aspectRatio = 'source';
    } else {
      project.settings.aspectRatio = '16:9';
    }
    project.settings.resolution = value as ExportResolution;
  }

  function onCustomDimension(key: 'customWidth' | 'customHeight', event: Event) {
    const value = parseInt((event.target as HTMLInputElement).value, 10);
    if (!Number.isFinite(value) || value < 2) return;
    const even = evenDimension(value);
    project.settings[key] = even;
    project.settings.aspectRatio = 'custom';
  }
</script>

{#if resolutionOnly}
  <div class="project-field">
    <span class="project-field-label">RESOLUTION</span>
    <Select
      label="Resolution"
      value={project.settings.resolution}
      options={resolutions}
      onchange={onResolution}
    />
  </div>
{:else}
  <div class="project-field">
    <span class="project-field-label">RESOLUTION</span>
    <Select
      label="Resolution"
      value={project.settings.resolution}
      options={resolutions}
      onchange={onResolution}
    />
  </div>
{/if}

{#if !resolutionOnly}
  <div class="project-field">
    <span class="project-field-label">ASPECT RATIO</span>
    <span class="project-note mono" data-testid="canvas-aspect-ratio">{aspectRatio}</span>
  </div>
{/if}

{#if project.settings.resolution === 'custom'}
  <div class="project-field">
    <span class="project-field-label">CANVAS DIMENSIONS</span>
    <span class="settings-res">
      <input
        class="project-field-input settings-dim-input"
        type="number"
        min="2"
        step="2"
        value={project.settings.customWidth ?? 1920}
        aria-label="Canvas width pixels"
        onchange={(event) => onCustomDimension('customWidth', event)}
        data-tip="Canvas width in pixels"
      />
      <span class="mono settings-dim-sep">×</span>
      <input
        class="project-field-input settings-dim-input"
        type="number"
        min="2"
        step="2"
        value={project.settings.customHeight ?? 1080}
        aria-label="Canvas height pixels"
        onchange={(event) => onCustomDimension('customHeight', event)}
        data-tip="Canvas height in pixels"
      />
    </span>
  </div>
{/if}

{#if !resolutionOnly && includeSourceSelector && assets.some((asset) => asset.kind === 'video' || asset.kind === 'image')}
  <div class="project-field">
    <span class="project-field-label">SELECTED SOURCE</span>
    <Select
      label="Selected source"
      value={project.settings.baseAssetId ?? ''}
      options={[
        { value: '', label: 'Auto (first clip)' },
        ...assets
          .filter(
            (asset) =>
              (asset.kind === 'video' || asset.kind === 'image') &&
              asset.width > 0 &&
              asset.height > 0
          )
          .map((asset) => ({
            value: asset.id,
            label: `${asset.name} (${asset.width}×${asset.height})`
          }))
      ]}
      onchange={(value) => (project.settings.baseAssetId = value || null)}
    />
    <span class="project-note source-note">Used for Canvas resolution.</span>
  </div>
{/if}

{#if !resolutionOnly}
  <div class="project-field">
    <span class="project-field-label">FRAME RATE</span>
    <Select
      label="FRAME RATE"
      value={String(project.settings.fps)}
      options={fpsOptions.map((fps) => ({ value: String(fps), label: `${fps} fps` }))}
      onchange={(value) => (project.settings.fps = Number(value))}
    />
  </div>
{/if}

<style>
  .settings-res {
    display: flex;
    align-items: stretch;
    gap: 6px;
    min-width: 0;
  }
  .source-note {
    grid-column: 2;
    white-space: nowrap;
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
  @media (max-width: 480px) {
    .source-note {
      grid-column: 1;
    }
  }
</style>
