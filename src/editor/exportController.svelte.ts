import { onMount } from 'svelte';
import { assets, doc, project, flushProjectSave } from '../state/document.svelte.js';
import { ui, getLoopRange, getDuration } from '../state/ui.svelte.js';
import { trimToExportRange } from '../utils/exportRange.js';
import type { Asset, ExportSettings } from '../utils/helpers.js';
import type { AudioMixer } from '../engine/AudioMixer.js';
import { audibleClips } from '../engine/audioTimeline.js';
import { ExportCanceled, type ExportClip } from '../engine/Exporter.js';
import {
  prepareExport,
  matchesExportSnapshot,
  type ExportPlan,
  type ExportSnapshot
} from '../engine/exportPlan.js';
import { executeExport } from '../engine/exportPipeline.js';
import {
  TransactionalDestination,
  pickExportFile,
  savePickerDiagnostics,
  type ExportFileHandle
} from '../engine/exportDestinations.js';
import { ExportError, checkExport, codecFailure } from '../engine/exportErrors.js';
import { retainedAudioBytes } from '../engine/exportAudio.js';
import { disposeExportWorker } from '../engine/exportWorker.js';
import { recheckExportPerformance } from '../engine/exportCapabilities.js';
import { fileStore } from '../engine/mediaStore.js';
import { isClipMissing } from './media.js';
import { resolveProjectDimensions } from '../utils/projectDimensions.js';

/** Editor export setup, sampling, cancellation and page-lifecycle protection.
 * Called during component initialization so Svelte owns effect cleanup.
 * Read the mixer lazily: it is created after the component mounts.
 */
export function createExportController(getMixer: () => AudioMixer | null) {
  // ── Export (main thread — see engine/Exporter.ts) ──
  let active = false;
  let jobId = 0;
  let committing = false;
  let prepared: ExportPlan | null = null;
  let preparation: Promise<unknown> = Promise.resolve();
  let prepareRevision = 0;
  let estimateController: AbortController | null = null;
  let estimateTask: Promise<unknown> = Promise.resolve();
  let recalibration = $state(0);
  let exportController: AbortController | null = null;

  // Native browser warning only while rendering. Browsers control its wording.
  $effect(() => {
    if (ui.exportJob?.status !== 'running') return;
    const protectExport = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', protectExport);
    return () => window.removeEventListener('beforeunload', protectExport);
  });

  onMount(() => {
    const flush = () => flushProjectSave();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
      if (!committing) exportController?.abort();
      estimateController?.abort();
    };
  });

  // Append a timestamped line to the export log shown in the dialog.
  function logExport(msg: string) {
    const t = new Date().toLocaleTimeString([], { hour12: false });
    ui.exportLog.push(`${t}  ${msg}`);
  }

  // EXPORT button opens the dialog in its settings step; the user picks options then starts.
  function openExport() {
    if (active) return;
    recheckPerformance();
    ui.exportRangeOnly = getLoopRange() !== null;
    ui.exportJob = { status: 'setup', pct: 0, etaSec: null };
  }

  // Resolve the project canvas size from its resolution and aspect settings.
  // This drives BOTH export and the live preview canvas, so the two always match.
  function projectDimensions(): { width: number; height: number } {
    // Resolve the source asset — prefer the explicit base asset, then fall back to
    // the first online video/image clip on the timeline.
    const baseId = project.settings.baseAssetId;
    const baseAsset = baseId
      ? assets.find(
          (a: Asset) =>
            a.id === baseId &&
            (a.kind === 'video' || a.kind === 'image') &&
            a.width > 0 &&
            a.height > 0
        )
      : null;
    const firstVideo =
      baseAsset ??
      doc.clips
        .filter((c) => !isClipMissing(c))
        .map((c) => assets.find((a: Asset) => a.id === c.sourceId))
        .find(
          (a) => a && (a.kind === 'video' || a.kind === 'image') && a.width > 0 && a.height > 0
        ) ??
      assets.find(
        (a: Asset) => (a.kind === 'video' || a.kind === 'image') && a.width > 0 && a.height > 0
      ) ??
      null;
    return resolveProjectDimensions(
      project.settings,
      firstVideo ? { width: firstVideo.width, height: firstVideo.height } : null
    );
  }

  function buildExportClips(): ExportClip[] {
    const clips: ExportClip[] = doc.clips
      .filter((c) => !isClipMissing(c))
      .map((c) => {
        const track = doc.tracks.find((t) => t.id === c.trackId);
        const asset = assets.find((a: Asset) => a.id === c.sourceId);
        return {
          clipId: c.id,
          trackId: c.trackId,
          assetId: c.sourceId,
          kind: asset?.kind ?? 'video',
          trackKind: track?.kind ?? 'video',
          trackIndex: doc.tracks.findIndex((t) => t.id === c.trackId),
          trackStart: c.trackStart,
          in: c.in,
          out: c.out,
          speed: c.speed,
          pitchSemitones: c.pitchSemitones ?? 0,
          transform: c.transform,
          gain: c.audioDisabled ? 0 : c.gain,
          leftGain: c.leftGain,
          rightGain: c.rightGain,
          muted: track?.muted ?? false
        };
      });
    const range = ui.exportRangeOnly ? getLoopRange() : null;
    return range ? trimToExportRange(clips, range) : clips;
  }

  function exportDuration() {
    const range = ui.exportRangeOnly ? getLoopRange() : null;
    return range ? range.end - range.start : getDuration();
  }

  function audioSourceRanges(clips: ExportClip[], assetIds: Iterable<string>, duration: number) {
    const ids = new Set(assetIds);
    const ranges = new Map<string, { start: number; end: number }>();
    for (const clip of audibleClips(clips, 0, duration)) {
      if (!ids.has(clip.assetId) || ((clip.leftGain ?? 1) === 0 && (clip.rightGain ?? 1) === 0))
        continue;
      const timelineStart = Math.max(0, clip.trackStart);
      const timelineEnd = Math.min(duration, clip.trackStart + (clip.out - clip.in) / clip.speed);
      if (timelineEnd <= timelineStart) continue;
      const start = Math.max(0, clip.in + (timelineStart - clip.trackStart) * clip.speed);
      const end = Math.min(clip.out, clip.in + (timelineEnd - clip.trackStart) * clip.speed);
      if (end <= start) continue;
      const previous = ranges.get(clip.assetId);
      ranges.set(clip.assetId, {
        start: Math.min(previous?.start ?? start, start),
        end: Math.max(previous?.end ?? end, end)
      });
    }
    return ranges;
  }

  function captureSnapshot(): ExportSnapshot {
    const range = ui.exportRangeOnly ? getLoopRange() : null;
    const base =
      (project.name || 'export')
        .trim()
        .replace(/[^\w.-]+/g, '_')
        .replace(/^[_.]+|_+$/g, '') || 'export';
    return {
      clips: buildExportClips(),
      files: new Map(fileStore),
      // Source copy is an automatic optimization, never a persisted user mode.
      settings: { ...project.settings, fastConcat: true },
      ...projectDimensions(),
      totalDuration: exportDuration(),
      filename: `${base}${range ? '_range' : ''}`,
      range
    };
  }
  $effect(() => {
    if (ui.exportJob?.status !== 'setup') return;
    // Asset import/replacement also invalidates plans, including identical asset IDs.
    assets.map((a) => [a.id, a.loading, a.missing]);
    void recalibration;
    const snapshot = captureSnapshot();
    const revision = ++prepareRevision;
    const controller = new AbortController();
    prepared = null;
    ui.exportReady = false;
    ui.exportPreparation = 'Preparing and probing…';
    const previous = preparation;
    preparation = (async () => {
      await previous.catch(() => {});
      try {
        checkExport(controller.signal);
        if (ui.exportRangeOnly && !snapshot.range)
          throw new ExportError('invalid-plan', 'Select a valid marker range.');
        if (assets.some((a) => a.loading && snapshot.clips.some((c) => c.assetId === a.id)))
          throw new ExportError('invalid-plan', 'Wait for media import to finish.');
        const plan = await prepareExport(snapshot, controller.signal);
        if (!plan.files.every(([id, file]) => fileStore.get(id) === file))
          throw new ExportError('invalid-plan', 'Source media changed during preparation.');
        if (revision !== prepareRevision || controller.signal.aborted) return;
        prepared = plan;
        ui.exportReady = true;
        ui.exportPreparation = `${plan.video === 'copy' ? `Source video: ${plan.videoCodec} · ${snapshot.width}×${snapshot.height} · ${plan.sourceFrameRate?.toFixed(3) ?? 'source'} fps · source quality. Frame-rate and quality settings are bypassed.` : `${plan.video === 'direct' ? 'Direct frames' : 'Composited video'} · ${snapshot.settings.fps} fps`} ${plan.audio === 'omit' ? 'No audio track.' : `${plan.audio === 'copy' ? 'Copied' : 'Processed'} audio.`} ${plan.container.toUpperCase()}`;
      } catch (error) {
        if (revision === prepareRevision && !controller.signal.aborted)
          ui.exportPreparation = String(error);
      }
    })();
    return () => {
      controller.abort();
    };
  });

  async function refineExportEstimate(
    settings: ExportSettings,
    dimensions: { width: number; height: number },
    duration: number,
    clips: ExportClip[],
    shouldCancel = () => false,
    outerSignal?: AbortSignal
  ) {
    estimateController?.abort();
    const previous = estimateTask;
    const controller = new AbortController();
    estimateController = controller;
    const abort = () => controller.abort();
    outerSignal?.addEventListener('abort', abort, { once: true });
    if (outerSignal?.aborted) abort();
    const task = (async () => {
      await previous.catch(() => {});
      checkExport(controller.signal);
      if (active || shouldCancel()) return null;
      return sampleEstimate(
        { ...settings, format: prepared?.container ?? settings.format },
        dimensions,
        duration,
        clips,
        () => controller.signal.aborted || shouldCancel(),
        controller.signal
      );
    })();
    estimateTask = task;
    try {
      return await task;
    } finally {
      outerSignal?.removeEventListener('abort', abort);
    }
  }

  async function sampleEstimate(
    settings: ExportSettings,
    dimensions: { width: number; height: number },
    totalDuration: number,
    clips: ExportClip[],
    shouldCancel: () => boolean,
    signal: AbortSignal
  ): Promise<{ bytes: number; durationSeconds: number | null; note: string } | null> {
    const mixer = getMixer();
    if (!mixer || !clips.length || totalDuration <= 0) return null;
    // Encode at most five seconds. Spread longer edits over five one-second
    // windows so the estimate includes different scenes without a long preview encode.
    const sampleDuration = totalDuration <= 5 ? totalDuration : 1;
    const samplePositions = [0.04, 0.27, 0.5, 0.73, 0.96];
    const starts =
      totalDuration <= 5 ? [0] : samplePositions.map((p) => p * (totalDuration - sampleDuration));
    const sampledClips: ExportClip[] = [];
    starts.forEach((start, sampleIndex) => {
      const end = Math.min(totalDuration, start + sampleDuration);
      const offset = sampleIndex * sampleDuration;
      for (const clip of clips) {
        const clipStart = Math.max(0, clip.trackStart);
        const clipEnd = clip.trackStart + (clip.out - clip.in) / clip.speed;
        const from = Math.max(start, clipStart);
        const to = Math.min(end, totalDuration, clipEnd);
        if (to <= from) continue;
        const inPoint = Math.max(0, clip.in + (from - clip.trackStart) * clip.speed);
        sampledClips.push({
          ...clip,
          clipId: `${clip.clipId}-sample-${sampleIndex}`,
          in: inPoint,
          out: Math.max(inPoint, Math.min(clip.out, inPoint + (to - from) * clip.speed)),
          trackStart: offset + from - start
        });
      }
    });
    if (!sampledClips.length) return null;
    const sampledDuration = sampleDuration * starts.length;
    const audioIds = [
      ...new Set(
        audibleClips(sampledClips, 0, sampledDuration)
          .filter((c) => c.kind !== 'image')
          .map((c) => c.assetId)
      )
    ];
    const audioBuffers = await mixer.getExportBuffers(
      audioIds,
      signal,
      audioSourceRanges(sampledClips, audioIds, sampledDuration)
    );
    checkExport(signal);
    const samplePlan = await prepareExport(
      {
        clips: sampledClips,
        files: new Map(fileStore),
        settings: { ...settings, fastConcat: true },
        width: dimensions.width,
        height: dimensions.height,
        totalDuration: sampledDuration,
        filename: 'estimate'
      },
      signal
    );
    const sampleStarted = performance.now();
    const result = await executeExport(samplePlan, new TransactionalDestination(), {
      signal,
      audioBuffers,
      worker: false,
      onProgress: () => {}
    });
    const sampleSeconds = Math.max(0, (performance.now() - sampleStarted) / 1000);
    return {
      bytes: Math.round((result.sizeBytes / sampledDuration) * totalDuration),
      durationSeconds: sampleSeconds * (totalDuration / sampledDuration),
      note: `Sampled estimate · processed ${sampledDuration.toFixed(1)}s across ${starts.length} timeline position(s) using the selected settings. Actual size and time can vary with scene complexity.`
    };
  }

  async function startExport() {
    if (active) return;
    const plan = prepared;
    const currentSnapshot = captureSnapshot();
    const snapshotMatches = !!plan && matchesExportSnapshot(plan, currentSnapshot);
    if (!plan || !ui.exportReady || !snapshotMatches) {
      ui.exportReady = false;
      recalibration++;
      return;
    }
    // Invoke the picker before the first await to preserve transient user activation.
    let handleTask: Promise<ExportFileHandle> | undefined;
    const saveSupport = savePickerDiagnostics();
    if (saveSupport.supported) {
      handleTask = pickExportFile(`${plan.snapshot.filename}.${plan.container}`, plan.container);
    }
    active = true;
    committing = false;
    const id = ++jobId;
    exportController = new AbortController();
    const signal = exportController.signal;
    estimateController?.abort();
    ui.exportJob = {
      status: 'running',
      pct: 0,
      etaSec: null,
      message: handleTask ? 'Choose destination…' : 'Preparing export…'
    };
    ui.exportLog = [];
    logExport(`Export · ${plan.container.toUpperCase()} · captured timeline`);
    let destination: TransactionalDestination | undefined;
    let audioBuffers = new Map<string, AudioBuffer>();
    let lastUpdate = 0,
      lastStage = '';
    const onProgress = (pct: number, etaSec: number | null, message?: string) => {
      if (id !== jobId) return;
      const now = performance.now();
      if (message && lastStage !== message) {
        lastStage = message;
        logExport(message);
      }
      if (now - lastUpdate < 100 && pct < 99) return;
      lastUpdate = now;
      ui.exportJob = { status: 'running', pct: Math.min(99, pct), etaSec, message };
    };
    try {
      let handle: ExportFileHandle | undefined;
      try {
        handle = await handleTask;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          ui.exportJob = { status: 'setup', pct: 0, etaSec: null };
          return;
        }
        // If direct file access fails, continue through the browser's normal download path.
        handle = undefined;
      }
      await estimateTask.catch(() => {});
      await preparation.catch(() => {});
      checkExport(signal);
      if (plan.audio === 'encode') {
        ui.exportJob = { ...ui.exportJob!, message: 'Preparing audio…' };
        const mixer = getMixer();
        const sourceAudio = await mixer?.getExportBuffers(
          plan.audioAssetIds,
          signal,
          audioSourceRanges(plan.snapshot.clips, plan.audioAssetIds, plan.snapshot.totalDuration),
          { loadFullInBackground: true }
        );
        if (!sourceAudio) throw new ExportError('invalid-plan', 'Audio engine is not ready.');
        audioBuffers = sourceAudio;
      }
      destination = new TransactionalDestination(handle);
      flushProjectSave();
      checkExport(signal);
      logExport(
        `Source PCM · export working set ${(retainedAudioBytes(audioBuffers) / 1024 ** 2).toFixed(
          1
        )} MiB · mixer cache ${((getMixer()?.retainedBytes ?? 0) / 1024 ** 2).toFixed(1)} MiB. ${plan.qualifications.join(' ')}`
      );
      const result = await executeExport(plan, destination, {
        signal,
        audioBuffers,
        onProgress,
        onLog: logExport,
        onCommit: () => {
          committing = true;
          if (ui.exportJob) ui.exportJob.committing = true;
        }
      });
      const url = result.kind === 'download' ? URL.createObjectURL(result.blob) : undefined;
      logExport(`Exported · ${result.filename} · ${(result.sizeBytes / 1024 ** 2).toFixed(1)} MiB`);
      ui.exportJob = {
        status: 'done',
        pct: 100,
        etaSec: 0,
        url,
        filename: result.filename,
        saved: result.kind === 'saved',
        sizeBytes: result.sizeBytes
      };
      ui.tour.exported = true;
    } catch (error) {
      if (
        error instanceof ExportCanceled ||
        signal.aborted ||
        (error instanceof ExportError && error.code === 'canceled')
      ) {
        logExport('Export canceled.');
        ui.exportJob = { status: 'canceled', pct: 0, etaSec: null };
      } else {
        console.error('[Export]', error);
        logExport(`Failed: ${String(error)}`);
        ui.exportJob = {
          status: plan.container === 'mp4' && codecFailure(error) ? 'format-retry' : 'error',
          pct: 0,
          etaSec: null,
          message: String(error)
        };
      }
    } finally {
      active = false;
      committing = false;
      exportController = null;
    }
  }
  function cancelExport() {
    if (!committing) exportController?.abort();
  }
  function retryWebm() {
    project.settings.format = 'webm';
    ui.exportJob = { status: 'setup', pct: 0, etaSec: null };
  }
  function recheckPerformance() {
    disposeExportWorker();
    recheckExportPerformance();
    recalibration++;
  }

  function closeExport() {
    if (active) return;
    estimateController?.abort();
    if (ui.exportJob?.url) {
      const url = ui.exportJob.url;
      setTimeout(() => URL.revokeObjectURL(url), 5_000);
    }
    prepared = null;
    ui.exportJob = null;
    ui.exportRangeOnly = false;
  }

  return {
    retryWebm,
    openExport,
    projectDimensions,
    buildExportClips,
    exportDuration,
    refineExportEstimate,
    startExport,
    cancelExport,
    closeExport
  };
}
