<script lang="ts">
  import { project } from '../state/document.svelte.js';
  import Select from './ui/Select.svelte';
</script>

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
