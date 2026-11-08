<script lang="ts">
  import { ui, getLoopRange } from '../state/ui.svelte.js';
  import { project } from '../state/document.svelte.js';
  import { fileStore } from '../engine/mediaStore.js';
  import { sizeWarning, savePickerAvailable } from '../engine/exportDestinations.js';
  import { estimateExport, type ExportEstimate } from '../engine/exportEstimate.js';
  import type { ExportClip } from '../engine/Exporter.js';
  import { formatRuler } from '../utils/helpers.js';
  import CanvasSettingsFields from './CanvasSettingsFields.svelte';
  import ExportSettingsFields from './ExportSettingsFields.svelte';
  import { X, CircleCheck, TriangleAlert, Download, Copy, Check } from '@lucide/svelte';

  function fmtSize(bytes: number | undefined): string {
    if (!bytes) return '';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
    return bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MiB`
      : `${(bytes / 1024).toFixed(0)} KiB`;
  }

  function fmtDuration(seconds: number | null | undefined): string {
    if (seconds == null || !Number.isFinite(seconds)) return 'Unavailable';
    if (seconds < 1) return '<1s';
    const total = Math.ceil(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remainder = total % 60;
    if (hours) return `≈ ${hours}h ${minutes}m`;
    if (minutes) return `≈ ${minutes}m ${String(remainder).padStart(2, '0')}s`;
    return `≈ ${remainder}s`;
  }

  let {
    onStart,
    onCancel,
    onClose,
    onRefine,
    onRetryWebm,
    dimensions,
    totalDuration,
    clips
  }: {
    onStart: () => void;
    onRetryWebm: () => void;
    onCancel: () => void;
    onClose: () => void;
    onRefine: (
      settings: typeof project.settings,
      dimensions: { width: number; height: number },
      duration: number,
      clips: ExportClip[],
      shouldCancel?: () => boolean,
      signal?: AbortSignal
    ) => Promise<ExportEstimate | null>;
    dimensions: { width: number; height: number };
    totalDuration: number;
    clips: ExportClip[];
  } = $props();

  const markerRange = $derived(getLoopRange());

  let estimate = $state<ExportEstimate | null>(null);
  let settingsRevision = 0;
  let estimating = $state(false);
  let minimized = $state(false);
  $effect(() => {
    if (ui.exportJob?.status !== 'running') minimized = false;
  });
  $effect(() => {
    if (ui.exportJob?.status !== 'setup') return;
    settingsRevision++;
    const revision = settingsRevision;
    const settings = { ...project.settings };
    const size = { ...dimensions };
    const duration = totalDuration;
    const plan = clips.map((c) => ({ ...c }));
    const files = new Map(fileStore);
    estimate = null;
    estimating = true;
    let stale = false;
    const controller = new AbortController();
    // Debounce edits and ignore results from superseded settings or closed dialogs.
    const timer = setTimeout(async () => {
      if (stale || revision !== settingsRevision) return;

      // Show a quick bitrate estimate while the sample measures actual export speed.
      try {
        const quick = await estimateExport(
          { ...settings, fastConcat: false },
          size,
          plan,
          duration,
          files,
          controller.signal
        );
        if (quick && !stale) estimate = quick;
        if (stale || revision !== settingsRevision) return;
      } catch {
        // Sampling can still provide an estimate if source metadata is unavailable.
      }

      // 2. Automatically run content-aware sample encode for re-encoded timeline.
      try {
        const sampleResult = await onRefine(
          settings,
          size,
          duration,
          plan,
          () => stale || revision !== settingsRevision,
          controller.signal
        );
        if (stale || revision !== settingsRevision) return;
        if (sampleResult) {
          estimate = sampleResult;
          estimating = false;
          return;
        }
      } catch (err) {
        console.warn('[Export] sample size estimate failed', err);
      }

      if (!stale && revision === settingsRevision) estimating = false;
    }, 150);
    return () => {
      stale = true;
      controller.abort();
      clearTimeout(timer);
    };
  });

  // Keep the log scrolled to the newest line as it grows.
  let logEl: HTMLDivElement | undefined = $state();
  let logCopyState = $state<'idle' | 'copied' | 'failed'>('idle');
  let logCopyTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- registers the dep
    ui.exportLog.length;
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  });

  async function copyExportLog() {
    const text = ui.exportLog.join('\n');
    try {
      try {
        if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
        await navigator.clipboard.writeText(text);
      } catch {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.append(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        textarea.remove();
        if (!copied) throw new Error('Clipboard access is unavailable');
      }
      logCopyState = 'copied';
    } catch {
      logCopyState = 'failed';
    }
    if (logCopyTimer) clearTimeout(logCopyTimer);
    logCopyTimer = setTimeout(() => (logCopyState = 'idle'), 1800);
  }

  function fmtEta(sec: number | null): string {
    if (sec == null) return 'estimating…';
    if (sec < 1) return 'almost done';
    const s = Math.ceil(sec);
    if (s < 60) return `~${s}s remaining`;
    const m = Math.floor(s / 60),
      r = s % 60;
    return `~${m}m ${String(r).padStart(2, '0')}s remaining`;
  }

  function download() {
    const job = ui.exportJob;
    if (!job?.url) return;
    const a = document.createElement('a');
    a.href = job.url;
    a.download = job.filename ?? 'export.mp4';
    document.body.append(a);
    a.click();
    a.remove();
  }
</script>

{#if ui.exportJob && !(ui.exportJob.status === 'running' && minimized)}
  <div class="shortcuts-overlay">
    <div
      class="shortcuts-dialog export-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-title"
      tabindex="-1"
    >
      <div class="shortcuts-head">
        <span class="mono-caps" id="export-title">Export</span>
        {#if ui.exportJob.status !== 'running'}
          <button class="btn btn--icon" aria-label="Close export" onclick={onClose}
            ><X size={16} /></button
          >
        {:else}
          <button class="export-minimize btn btn--mono" onclick={() => (minimized = true)}
            >MINIMIZE</button
          >
        {/if}
      </div>

      <div class="export-body">
        {#if ui.exportJob.status === 'setup'}
          <div class="export-form">
            <section class="export-section" aria-labelledby="export-output-title">
              <h2 class="project-section-title" id="export-output-title">Output</h2>
              {#if markerRange}
                <label class="export-field export-field--check">
                  <span class="export-label mono">EXPORT SELECTED MARKER RANGE</span>
                  <input type="checkbox" class="export-check" bind:checked={ui.exportRangeOnly} />
                </label>
                <div class="export-note">
                  {formatRuler(markerRange.start)} → {formatRuler(markerRange.end)} · {formatRuler(
                    markerRange.end - markerRange.start
                  )} duration. Video and audio start at 0 in the exported file.
                </div>
              {:else if ui.exportRangeOnly}
                <div class="export-note">
                  Selected range is unavailable. Close this dialog and select two distinct markers
                  again.
                </div>
              {/if}
              <div class="export-field">
                <span class="export-label mono">EXPORT DURATION</span><span
                  class="mono"
                  data-testid="export-duration">{formatRuler(totalDuration)}</span
                >
              </div>

              <div class="export-field">
                <span class="export-label mono">PROJECT CANVAS</span>
                <span class="mono"
                  >{dimensions.width} × {dimensions.height} · {project.settings.fps} fps</span
                >
              </div>
            </section>

            <section class="export-section" aria-labelledby="export-settings-title">
              <h2 class="project-section-title" id="export-settings-title">Export defaults</h2>
              <p class="export-note">Saved with this project and used for future exports.</p>
              <CanvasSettingsFields resolutionOnly />
              <ExportSettingsFields />
              <p class="export-note">
                {#if project.settings.format === 'auto'}
                  Auto prefers MP4 when H.264 video encoding is supported, with WebM as a fallback.
                  AAC audio may use a software encoder.
                {:else if project.settings.format === 'mp4'}
                  MP4 uses H.264 video and AAC audio, with software encoders when needed. If MP4
                  encoding fails, you can choose a WebM retry.
                {:else}
                  WebM uses VP9, VP8 or AV1 video with Opus audio, depending on browser support.
                {/if}
                Encoding speed depends on your browser, device and media.
              </p>
            </section>
            <p class="export-note" aria-live="polite">{ui.exportPreparation}</p>
            <section
              class="export-section export-estimate"
              aria-label="Estimated file size and export time"
              aria-live="polite"
            >
              <div class="export-field">
                <span class="export-label mono">SIZE ESTIMATE</span>
                <span class="mono"
                  >{estimate
                    ? `≈ ${fmtSize(estimate.bytes)}`
                    : estimating
                      ? 'Estimating…'
                      : 'Unavailable'}</span
                >
              </div>
              <div class="export-field">
                <span class="export-label mono">EXPORT TIME</span>
                <span class="mono"
                  >{estimate?.durationSeconds != null
                    ? fmtDuration(estimate.durationSeconds)
                    : estimating
                      ? 'Estimating…'
                      : 'Unavailable'}</span
                >
              </div>
              {#if sizeWarning(estimate?.bytes)}<p class="export-note">
                  {sizeWarning(estimate?.bytes)}
                </p>{/if}
              <p class="export-note">
                {#if savePickerAvailable()}
                  Save to Disk opens a file picker and writes directly to the chosen file. Keep this
                  tab in the foreground; browser or device suspension can interrupt export.
                {:else}
                  This browser uses its standard download flow. Keep this tab in the foreground;
                  browser or device suspension can interrupt export.
                {/if}
                Decoded source audio remains cached. Software MP4 retains an encoded intermediate and
                full mixed audio.
              </p>
            </section>
          </div>
        {:else if ui.exportJob.status === 'running'}
          <div class="export-note">
            Keep this tab open. Refreshing or leaving stops the export. Your media will need to be
            re-imported after a reload.
          </div>
          <div class="export-status mono">
            {ui.exportJob.message ?? 'ENCODING…'}
            {ui.exportJob.pct}%
          </div>
          <div class="export-bar">
            <div class="export-bar-fill" style="width:{ui.exportJob.pct}%"></div>
          </div>
          <div class="export-eta mono">{fmtEta(ui.exportJob.etaSec)}</div>
          <div class="export-actions">
            <button
              class="btn btn--mono btn--danger-ghost"
              disabled={ui.exportJob.committing}
              onclick={onCancel}>CANCEL</button
            >
          </div>
        {:else if ui.exportJob.status === 'done'}
          <div class="export-status mono">
            <CircleCheck size={16} />
            {ui.exportJob.saved ? 'SAVED' : 'EXPORT COMPLETE'}
          </div>
          <div class="export-sub">
            {ui.exportJob.filename}{ui.exportJob.sizeBytes
              ? ` · ${fmtSize(ui.exportJob.sizeBytes)}`
              : ''}
          </div>
          {#if ui.exportJob.note}<div class="export-note">
              <TriangleAlert size={14} />
              {ui.exportJob.note}
            </div>{/if}
          <div class="export-actions">
            <button class="btn btn--mono" onclick={onClose}>CLOSE</button>
            {#if !ui.exportJob.saved}<button class="btn btn--mono btn--solid" onclick={download}
                ><Download size={14} /> DOWNLOAD</button
              >{/if}
          </div>
        {:else if ui.exportJob.status === 'format-retry'}
          <div class="export-status mono">MP4 UNAVAILABLE</div>
          <p class="export-note">{ui.exportJob.message}</p>
          <div class="export-actions">
            <button class="btn btn--mono" onclick={onClose}>CLOSE</button>
            <button class="btn btn--mono" onclick={onRetryWebm}>CHOOSE WEBM RETRY</button>
          </div>
        {:else if ui.exportJob.status === 'canceled'}
          <div class="export-status mono">EXPORT CANCELED</div>
          <div class="export-actions">
            <button class="btn btn--mono" onclick={onClose}>CLOSE</button>
          </div>
        {:else}
          <div class="export-status mono export-status--err">EXPORT FAILED</div>
          <div class="export-sub">{ui.exportJob.message}</div>
          <div class="export-actions">
            <button class="btn btn--mono" onclick={onClose}>CLOSE</button>
          </div>
        {/if}

        <!-- Progress log — a running narrative of the export stages so a long render
             isn't an opaque bar. Shown once the export has started. -->
        {#if ui.exportLog.length && ui.exportJob.status !== 'setup'}
          <div class="export-log-wrap">
            <div class="export-log-head">
              <div class="export-log-label mono">LOG</div>
              <button
                class="btn btn--mono export-log-copy"
                aria-label="Copy export log"
                aria-live="polite"
                onclick={copyExportLog}
              >
                {#if logCopyState === 'copied'}<Check size={12} /> COPIED
                {:else if logCopyState === 'failed'}COPY FAILED
                {:else}<Copy size={12} /> COPY LOG{/if}
              </button>
            </div>
            <div class="export-log mono" bind:this={logEl}>
              {#each ui.exportLog as line}
                <div class="export-log-line">{line}</div>
              {/each}
            </div>
          </div>
        {/if}
      </div>
      {#if ui.exportJob.status === 'setup'}
        <footer class="project-dialog-footer export-footer">
          <button class="btn btn--mono" onclick={onClose}>CANCEL</button>
          <button
            class="btn btn--mono btn--solid"
            disabled={!ui.exportReady || (ui.exportRangeOnly && !markerRange)}
            onclick={onStart}>{savePickerAvailable() ? 'SAVE TO DISK' : 'DOWNLOAD EXPORT'}</button
          >
        </footer>
      {/if}
    </div>
  </div>
{/if}

{#if ui.exportJob?.status === 'running' && minimized}
  <aside class="export-pill" aria-label="Export progress">
    <button class="export-pill__restore" onclick={() => (minimized = false)}>
      <span class="mono">{ui.exportJob.message ?? 'Exporting'}</span>
      <span class="mono">{ui.exportJob.pct}%</span>
      <span class="export-pill__bar" aria-hidden="true">
        <span style="width: {ui.exportJob.pct}%"></span>
      </span>
      <span class="export-pill__hint">SHOW PROGRESS</span>
    </button>
    <button
      class="export-pill__cancel btn btn--mono btn--danger-ghost"
      aria-label="Cancel export"
      disabled={ui.exportJob.committing}
      onclick={onCancel}>CANCEL</button
    >
  </aside>
{/if}

<style>
  .export-dialog {
    width: min(560px, 92vw);
  }
  .export-minimize {
    min-height: 32px;
    padding: 4px 8px;
    font-size: 10px;
  }
  .export-pill {
    position: fixed;
    right: max(16px, env(safe-area-inset-right));
    bottom: max(16px, env(safe-area-inset-bottom));
    z-index: 2001;
    width: min(360px, calc(100vw - 32px));
    display: flex;
    align-items: stretch;
    gap: 8px;
    padding: 8px;
    background: var(--surface);
    border: 2px solid var(--ink);
    box-shadow: 4px 4px 0 var(--ink);
  }
  .export-pill__restore {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 5px 10px;
    align-items: center;
    border: 0;
    padding: 2px 4px;
    color: var(--ink);
    text-align: left;
    background: transparent;
    cursor: pointer;
  }
  .export-pill__restore > .mono:first-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 10px;
  }
  .export-pill__restore > .mono:nth-child(2) {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .export-pill__bar {
    grid-column: 1 / -1;
    height: 5px;
    overflow: hidden;
    background: var(--bg);
    border: 1px solid var(--divider);
  }
  .export-pill__bar > span {
    display: block;
    height: 100%;
    background: var(--ink);
    transition: width 0.15s linear;
  }
  .export-pill__hint {
    grid-column: 1 / -1;
    color: var(--muted);
    font: 9px var(--mono);
    letter-spacing: 0.08em;
  }
  .export-pill__cancel {
    align-self: center;
    min-height: 36px;
    padding: 4px 7px;
    font-size: 9px;
  }
  .export-body {
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    /* The dialog is a flex column capped at 82vh; let the body take the remaining
       height and scroll VERTICALLY instead of overflowing past the viewport on short
       screens (e.g. landscape phones). overflow-x stays hidden so it fits the width and
       never sideways-scrolls. Mirrors ProjectSettings' body. */
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden auto;
  }
  .export-form {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .export-section {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .export-field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .export-label {
    font-size: var(--font-size-label);
    color: var(--ink);
    letter-spacing: 0.06em;
    color: var(--ink);
  }
  .export-field--check {
    cursor: pointer;
  }
  .export-footer {
    justify-content: flex-end;
  }
  .export-estimate .export-field > .mono:last-child {
    font-size: 16px;
    font-variant-numeric: tabular-nums;
  }

  .export-check {
    width: 16px;
    height: 16px;
    accent-color: var(--ink);
    cursor: pointer;
  }
  .export-note {
    margin: 0;
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
  }
  .export-status {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    letter-spacing: 0.06em;
  }
  .export-status--err {
    color: var(--danger);
  }
  .export-sub {
    font-size: 11px;
    color: var(--muted);
    word-break: break-word;
  }
  .export-bar {
    height: 14px;
    border: 2px solid var(--ink);
    background: var(--bg);
  }
  .export-bar-fill {
    height: 100%;
    background: var(--ink);
    transition: width 0.15s linear;
  }
  .export-eta {
    font-size: 11px;
    color: var(--muted);
  }
  .export-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }

  .export-log-wrap {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: 4px;
  }
  .export-log-label {
    font-size: 9px;
    letter-spacing: 0.14em;
    color: var(--muted);
  }
  .export-log-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .export-log-copy {
    align-self: flex-start;
    min-height: 24px;
    padding: 3px 6px;
    font-size: 9px;
  }
  .export-log {
    max-height: 140px;
    overflow: hidden auto;
    background: var(--bg);
    border: 2px solid var(--ink);
    padding: 8px 10px;
    font-size: 10px;
    line-height: 1.6;
    color: var(--muted);
    overscroll-behavior: contain;
    user-select: text;
    -webkit-user-select: text;
  }
  .export-log-line {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .export-log-line:last-child {
    color: var(--ink);
  }

  /* Narrow viewports: a label + fixed-width select can't share one row inside a
     ~330px dialog, so stack each field (label above a full-width control) and let
     the wrapped controls fit the width instead of being clipped. */
  @media (max-width: 480px) {
    /* the checkbox stays inline next to its label */
    .export-field--check {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
    }
    .export-actions {
      flex-wrap: wrap;
    }
  }
</style>
