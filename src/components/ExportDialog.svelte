<script lang="ts">
  import { ui, getLoopRange } from '../state/ui.svelte.js';
  import { project } from '../state/document.svelte.js';
  import { fileStore } from '../engine/mediaStore.js';
  import { estimateExport, type ExportEstimate } from '../engine/exportEstimate.js';
  import type { ExportClip } from '../engine/Exporter.js';
  import { formatRuler } from '../utils/helpers.js';
  import ExportSettingsFields from './ExportSettingsFields.svelte';
  import { canEncodeVideo, canEncodeAudio } from 'mediabunny';
  import { X, Zap, CircleCheck, TriangleAlert, Download } from '@lucide/svelte';

  // Probe whether this browser can ENCODE H.264/AAC *natively* (fast path). Many
  // Chromium builds can decode but not encode avc1/aac; when native encode is missing
  // MP4 still works via the bundled software encoder, just slower. Probed once, lazily.
  let mp4Cap = $state<null | boolean>(null);
  $effect(() => {
    if (ui.exportJob?.status === 'setup' && mp4Cap === null) {
      (async () => {
        const v = await canEncodeVideo('avc', { width: 1920, height: 1080 }).catch(() => false);
        const a = await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000 }).catch(
          () => false
        );
        mp4Cap = v && a;
      })();
    }
  });

  function fmtSize(bytes: number | undefined): string {
    if (!bytes) return '';
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    return bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${(bytes / 1024).toFixed(0)} KB`;
  }

  let {
    onStart,
    onCancel,
    onClose,
    onRefine,
    dimensions,
    totalDuration,
    clips
  }: {
    onStart: () => void;
    onCancel: () => void;
    onClose: () => void;
    onRefine: (
      settings: typeof project.settings,
      dimensions: { width: number; height: number },
      duration: number,
      clips: ExportClip[],
      shouldCancel?: () => boolean
    ) => Promise<ExportEstimate | null>;
    dimensions: { width: number; height: number };
    totalDuration: number;
    clips: ExportClip[];
  } = $props();

  const markerRange = $derived(getLoopRange());

  let estimate = $state<ExportEstimate | null>(null);
  let settingsRevision = 0;
  let estimating = $state(false);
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
    // Debounce edits and ignore results from superseded settings or closed dialogs.
    const timer = setTimeout(async () => {
      if (stale || revision !== settingsRevision) return;

      // 1. If fastConcat is enabled, check if fast remux can be used (instant lossless packet calculation).
      if (settings.fastConcat) {
        try {
          const quick = await estimateExport(settings, size, plan, duration, files);
          if (stale || revision !== settingsRevision) return;
          if (quick?.note.startsWith('Fast Remux')) {
            estimate = quick;
            estimating = false;
            return;
          }
        } catch {
          /* continue to sample encode */
        }
      }

      // 2. Automatically run content-aware sample encode for re-encoded timeline.
      try {
        const sampleResult = await onRefine(
          settings,
          size,
          duration,
          plan,
          () => stale || revision !== settingsRevision
        );
        if (stale || revision !== settingsRevision) return;
        if (sampleResult) {
          estimate = sampleResult;
          estimating = false;
          return;
        }
      } catch (err) {
        console.warn('[Export] auto sample encode failed, falling back to bitrate estimate', err);
      }

      // 3. Fallback to analytical bitrate estimate if sample encode returned null or failed.
      try {
        const fallback = await estimateExport(settings, size, plan, duration, files);
        if (!stale && revision === settingsRevision) {
          estimate = fallback;
          estimating = false;
        }
      } catch {
        if (!stale && revision === settingsRevision) {
          estimate = null;
          estimating = false;
        }
      }
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  });

  // Keep the log scrolled to the newest line as it grows.
  let logEl: HTMLDivElement | undefined = $state();
  $effect(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- registers the dep
    ui.exportLog.length;
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  });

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
    a.click();
  }
</script>

{#if ui.exportJob}
  <div class="shortcuts-overlay">
    <div class="shortcuts-dialog export-dialog">
      <div class="shortcuts-head">
        <span class="mono-caps">Export</span>
        {#if ui.exportJob.status !== 'running'}
          <button class="btn btn--icon" aria-label="Close export" onclick={onClose}
            ><X size={16} /></button
          >
        {/if}
      </div>

      <div class="export-body">
        {#if ui.exportJob.status === 'setup'}
          <div class="export-form">
            {#if markerRange}
              <label class="export-field export-field--check">
                <span class="export-label mono">EXPORT SELECTED MARKER RANGE</span>
                <input type="checkbox" class="export-check" bind:checked={ui.exportRangeOnly} />
              </label>
              <div class="export-note mono">
                {formatRuler(markerRange.start)} → {formatRuler(markerRange.end)} · {formatRuler(
                  markerRange.end - markerRange.start
                )} duration. Video and audio start at 0 in the exported file.
              </div>
            {:else if ui.exportRangeOnly}
              <div class="export-note mono">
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

            <ExportSettingsFields />
            <label class="export-field export-field--check">
              <span class="export-label mono"><Zap size={14} /> FAST REMUX</span>
              <input
                type="checkbox"
                class="export-check"
                bind:checked={project.settings.fastConcat}
              />
            </label>
            <div class="export-note mono">
              When clips share one codec &amp; size and only need joining or keyframe trims, they're
              copied without re-encoding — fast, lossless, and keeps the source format (a real MP4
              from MP4 sources, even when this browser can't encode H.264). Anything else re-encodes
              automatically.
            </div>
            <div class="export-field" aria-live="polite">
              <span class="export-label mono"
                >{estimate?.note.startsWith('Sampled') ? 'SAMPLED SIZE' : 'SIZE ESTIMATE'}</span
              >
              <span class="mono"
                >{estimating
                  ? 'Computing...'
                  : estimate
                    ? `≈ ${fmtSize(estimate.bytes)}`
                    : 'Unavailable'}</span
              >
            </div>
            <div class="export-note mono">
              {estimate?.note ??
                (estimating
                  ? 'Sampling timeline windows for content-aware size prediction…'
                  : 'Estimate includes video, audio and approximate container overhead.')}
            </div>
            {#if mp4Cap === false}
              <div class="export-cap mono">
                This browser can't <b>natively</b> encode H.264/AAC. Choosing <b>MP4</b> uses a
                built-in software H.264 encoder (single-pass, ~1.7 MB one-time download) plus AAC
                audio — a real MP4, just slower (CPU-bound). For the <b>fastest</b> re-encode, pick
                <b>WebM</b> (GPU-accelerated VP9), or use Fast Remux to make an MP4 instantly from compatible
                clips.
              </div>
            {:else if mp4Cap === true}
              <div class="export-cap export-cap--ok mono">
                <CircleCheck size={14} /> This browser can natively encode H.264/AAC — fast MP4 export
                available.
              </div>
            {/if}
          </div>
          <div class="export-actions">
            <button class="btn btn--mono" onclick={onClose}>CANCEL</button>
            <button
              class="btn btn--mono btn--solid"
              disabled={ui.exportRangeOnly && !markerRange}
              onclick={onStart}>START EXPORT</button
            >
          </div>
        {:else if ui.exportJob.status === 'running'}
          <div class="export-note mono">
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
            <button class="btn btn--mono btn--danger-ghost" onclick={onCancel}>CANCEL</button>
          </div>
        {:else if ui.exportJob.status === 'done'}
          <div class="export-status mono"><CircleCheck size={16} /> EXPORT COMPLETE</div>
          <div class="export-sub">
            {ui.exportJob.filename}{ui.exportJob.sizeBytes
              ? ` · ${fmtSize(ui.exportJob.sizeBytes)}`
              : ''}
          </div>
          {#if ui.exportJob.note}<div class="export-note mono">
              <TriangleAlert size={14} />
              {ui.exportJob.note}
            </div>{/if}
          <div class="export-actions">
            <button class="btn btn--mono" onclick={onClose}>CLOSE</button>
            <button class="btn btn--mono btn--solid" onclick={download}
              ><Download size={14} /> DOWNLOAD</button
            >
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
            <div class="export-log-label mono">LOG</div>
            <div class="export-log mono" bind:this={logEl}>
              {#each ui.exportLog as line}
                <div class="export-log-line">{line}</div>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .export-dialog {
    width: min(440px, 92vw);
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
    gap: 10px;
  }
  .export-field--check {
    cursor: pointer;
  }
  .export-check {
    width: 16px;
    height: 16px;
    accent-color: var(--ink);
    cursor: pointer;
  }
  .export-note {
    font-size: 10px;
    line-height: 1.5;
    color: var(--muted);
  }
  .export-cap {
    font-size: 10px;
    line-height: 1.5;
    color: var(--danger);
  }
  .export-cap--ok {
    color: var(--muted);
  }
  .export-status {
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
