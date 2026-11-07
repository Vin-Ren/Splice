import { onMount } from 'svelte';
import { assets, doc, project, flushProjectSave } from '../state/document.svelte.js';
import { ui, getLoopRange, getDuration, RESOLUTION_HEIGHTS } from '../state/ui.svelte.js';
import { trimToExportRange } from '../utils/exportRange.js';
import type { Asset, ExportSettings } from '../utils/helpers.js';
import type { AudioMixer } from '../engine/AudioMixer.js';
import { audibleClips } from '../engine/audioTimeline.js';
import {
  exportTimeline,
  ExportCanceled,
  lastExportFailures,
  type ExportClip
} from '../engine/Exporter.js';
import { fastConcatExport, FastConcatIneligible, type FastClip } from '../engine/FastConcat.js';
import { fileStore } from '../engine/mediaStore.js';
import { isClipMissing } from './media.js';

/** Editor export setup, sampling, cancellation and page-lifecycle protection.
 * Called during component initialization so Svelte owns effect cleanup.
 * Read the mixer lazily: it is created after the component mounts.
 */
export function createExportController(getMixer: () => AudioMixer | null) {
  // ── Export (main thread — see engine/Exporter.ts) ──
  let exportCancelFlag = false;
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
    };
  });

  // Append a timestamped line to the export log shown in the dialog.
  function logExport(msg: string) {
    const t = new Date().toLocaleTimeString([], { hour12: false });
    ui.exportLog.push(`${t}  ${msg}`);
  }

  // EXPORT button opens the dialog in its settings step; the user picks options then starts.
  function openExport() {
    if (ui.exportJob?.status === 'running') return;
    ui.exportRangeOnly = getLoopRange() !== null;
    ui.exportJob = { status: 'setup', pct: 0, etaSec: null };
  }

  // Compute the project resolution from the chosen preset, keeping source aspect.
  // This drives BOTH the export and the live preview canvas (encoders + the preview
  // compositor require even dimensions), so the two always match.
  function projectDimensions(): { width: number; height: number } {
    const res = project.settings.resolution;

    // Custom: use the explicit W×H if valid, otherwise fall back to 1920×1080.
    if (res === 'custom') {
      const cw = project.settings.customWidth ?? 1920;
      const ch = project.settings.customHeight ?? 1080;
      if (Number.isFinite(cw) && cw > 0 && Number.isFinite(ch) && ch > 0) {
        return { width: cw - (cw % 2), height: ch - (ch % 2) };
      }
      return { width: 1920, height: 1080 };
    }

    // Resolve the source asset — prefer the explicit base asset, then fall back to
    // the first online video/image clip on the timeline.
    const baseId = project.settings.baseAssetId;
    const baseAsset = baseId ? assets.find((a: Asset) => a.id === baseId && a.width > 0) : null;
    const firstVideo =
      baseAsset ??
      doc.clips
        .filter((c) => !isClipMissing(c))
        .map((c) => assets.find((a: Asset) => a.id === c.sourceId))
        .find((a) => a && (a.kind === 'video' || a.kind === 'image') && a.width > 0);
    const srcW = firstVideo?.width || 1280;
    const srcH = firstVideo?.height || 720;

    if (res === 'source') {
      return { width: srcW - (srcW % 2), height: srcH - (srcH % 2) };
    }
    const targetH = RESOLUTION_HEIGHTS[res as Exclude<typeof res, 'source' | 'custom'>];
    const w = Math.round((srcW / srcH) * targetH);
    return { width: w - (w % 2), height: targetH - (targetH % 2) };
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

  async function refineExportEstimate(
    settings: ExportSettings,
    dimensions: { width: number; height: number },
    totalDuration: number,
    clips: ExportClip[],
    shouldCancel?: () => boolean
  ): Promise<{ bytes: number; note: string } | null> {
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
    const audioBuffers = await mixer.getExportBuffers(audioIds);
    const blob = await exportTimeline({
      width: dimensions.width,
      height: dimensions.height,
      frameRate: settings.fps,
      quality: settings.quality,
      format: settings.format,
      totalDuration: sampledDuration,
      clips: sampledClips,
      files: new Map(fileStore),
      audioBuffers,
      onProgress: () => {},
      shouldCancel: shouldCancel ?? (() => false)
    });
    return {
      bytes: Math.round((blob.size / sampledDuration) * totalDuration),
      note: `Sampled estimate · encoded ${sampledDuration.toFixed(1)}s across ${starts.length} timeline position(s) using the selected settings. Actual size can still vary with scene complexity.`
    };
  }

  async function startExport() {
    const mixer = getMixer();
    if (ui.exportJob?.status === 'running') return;

    const range = ui.exportRangeOnly ? getLoopRange() : null;
    if (ui.exportRangeOnly && !range) {
      ui.exportJob = {
        status: 'error',
        pct: 0,
        etaSec: null,
        message:
          'The selected marker range is no longer available. Select a valid range and try again.'
      };
      return;
    }
    const relevantClips = range ? trimToExportRange(doc.clips, range) : doc.clips;
    if (relevantClips.some((c) => assets.find((a: Asset) => a.id === c.sourceId)?.loading)) {
      ui.exportJob = {
        status: 'error',
        pct: 0,
        etaSec: null,
        message: 'Media is still loading. Wait for import to finish before exporting.'
      };
      return;
    }
    const onlineClips = relevantClips.filter((c) => !isClipMissing(c));
    if (!onlineClips.length) {
      ui.exportJob = {
        status: 'error',
        pct: 0,
        etaSec: null,
        message: range
          ? 'No online clips overlap the selected marker range.'
          : 'Nothing to export — add online clips to the timeline first.'
      };
      return;
    }

    const { width, height } = projectDimensions();
    const totalDuration = exportDuration() || 0;
    const exportFiles = new Map(fileStore);

    // Ensure the latest timeline/settings survive a refresh during rendering.
    flushProjectSave();

    const exportClips = buildExportClips();

    exportCancelFlag = false;
    exportController = new AbortController();
    const signal = exportController.signal;
    ui.exportJob = { status: 'running', pct: 0, etaSec: null };
    ui.exportLog = [];
    logExport(
      `Export started · ${project.settings.format.toUpperCase()} · ${width}×${height} · ${onlineClips.length} clip(s)`
    );

    if (range)
      logExport(
        `Marker range · ${range.start.toFixed(3)}s → ${range.end.toFixed(3)}s · ${totalDuration.toFixed(3)}s duration`
      );

    // Throttle the per-frame progress into the log: one line per ~20% step plus any
    // stage message change, so the log narrates without flooding.
    let lastBucket = -1;
    let lastMsg = '';
    const onProgress = (pct: number, etaSec: number | null, message?: string) => {
      if (ui.exportJob?.status === 'running')
        ui.exportJob = { status: 'running', pct, etaSec, message };
      if (message && message !== lastMsg) {
        lastMsg = message;
        logExport(message);
      }
      const bucket = Math.floor(pct / 20);
      if (pct > 0 && pct < 100 && bucket > lastBucket) {
        lastBucket = bucket;
        logExport(`${pct}%${etaSec != null ? ` · ~${Math.ceil(etaSec)}s left` : ''}`);
      }
    };
    const shouldCancel = () => exportCancelFlag;

    try {
      let blob: Blob | null = null;
      let usedFast = false;
      let fastSkip: string | undefined;

      // ── Fast path: stream-copy / remux when the timeline is concat-compatible ──
      // No decode/encode → fast, lossless, and keeps the source codec (so H.264
      // sources export as a real MP4 even when the browser can't encode H.264).
      // Analysis happens once inside fastConcatExport; ineligibility throws a typed
      // error we catch to fall back silently to the re-encoder.
      if (project.settings.fastConcat) {
        logExport('Trying Fast Remux (stream copy, no re-encode)…');
        const fastClips: FastClip[] = exportClips.map((c) => ({ ...c, trackId: c.trackId ?? '' }));
        try {
          blob = await fastConcatExport({
            clips: fastClips,
            files: exportFiles,
            totalDuration,
            resolution: project.settings.resolution,
            format: project.settings.format,
            onProgress: (pct, eta) => onProgress(pct, eta, 'Fast remux — no re-encode'),
            shouldCancel
          });
          usedFast = true;
          logExport('Fast Remux succeeded — lossless, no re-encode.');
        } catch (err) {
          if (err instanceof ExportCanceled) throw err;
          if (err instanceof FastConcatIneligible) {
            fastSkip = err.reason;
            console.log('[Export] fast remux not eligible —', err.reason);
            logExport(`Fast Remux skipped: ${err.reason}`);
          } else {
            fastSkip = 'fast remux failed';
            console.warn('[Export] fast remux errored, falling back to re-encode', err);
            logExport('Fast Remux failed — falling back to re-encode.');
          }
        }
      }

      // ── Fallback: full decode → composite → single-encode ──
      // The Exporter chooses the encoder internally: native H.264/AAC when the browser
      // can encode AVC, software openh264 + AAC otherwise, or WebM for format 'webm' /
      // 'auto' without native AVC. It self-falls-back to WebM if an MP4 path errors, so
      // the export never hard-fails on a codec gap.
      if (!blob) {
        logExport('Preparing audio…');
        if (!mixer) throw new Error('Audio engine is not ready.');
        const audioBuffers = await mixer.getExportBuffers(
          audibleClips(exportClips, 0, totalDuration)
            .filter((c) => c.kind !== 'image')
            .map((c) => c.assetId),
          signal
        );
        if (shouldCancel()) throw new ExportCanceled();
        logExport(
          `Re-encoding ${width}×${height} @ ${project.settings.fps}fps (${project.settings.quality})…`
        );
        blob = await exportTimeline({
          width,
          height,
          frameRate: project.settings.fps,
          quality: project.settings.quality,
          format: project.settings.format,
          totalDuration,
          clips: exportClips,
          files: exportFiles,
          audioBuffers,
          onProgress: (pct, etaSec) => onProgress(pct, etaSec),
          shouldCancel,
          signal
        });
      }

      const ext = blob.type.includes('webm') ? 'webm' : 'mp4';
      // Name the download after the project (sanitised for the filesystem).
      const base =
        (project.name || 'export')
          .trim()
          .replace(/[^\w.-]+/g, '_')
          .replace(/^[_.]+|_+$/g, '') || 'export';
      const filename = `${base}${range ? '_range' : ''}.${ext}`;
      let note: string | undefined;

      // Asked for MP4 but got WebM → both the native and software H.264 paths failed.
      if (!usedFast && ext === 'webm' && project.settings.format === 'mp4') {
        const why = lastExportFailures();
        note =
          'MP4 encoding failed on this browser — exported WebM instead.' + (why ? ` (${why})` : '');
      }
      // Auto uses WebM when its MP4 path is unavailable or fails.
      if (!note && !usedFast && ext === 'webm' && project.settings.format === 'auto') {
        note =
          'Auto exported WebM. Choose MP4 to also try software H.264 encoding' +
          (fastSkip ? ` (Fast Remux skipped: ${fastSkip}).` : '.');
      }

      const url = URL.createObjectURL(blob);
      const sizeMB = (blob.size / 1_000_000).toFixed(1);
      logExport(`Complete · ${filename} · ${sizeMB} MB`);
      if (note) logExport(`Note: ${note}`);
      ui.exportJob = {
        status: 'done',
        pct: 100,
        etaSec: 0,
        url,
        filename,
        note,
        sizeBytes: blob.size
      };
      ui.tour.exported = true;
    } catch (err) {
      if (err instanceof ExportCanceled || signal.aborted) {
        logExport('Export canceled.');
        ui.exportJob = { status: 'canceled', pct: 0, etaSec: null };
      } else {
        console.error('[Export]', err);
        logExport(`Failed: ${String(err)}`);
        ui.exportJob = { status: 'error', pct: 0, etaSec: null, message: String(err) };
      }
    } finally {
      exportController = null;
    }
  }

  function cancelExport() {
    exportCancelFlag = true;
    exportController?.abort();
  }

  function closeExport() {
    if (ui.exportJob?.url) {
      const url = ui.exportJob.url;
      setTimeout(() => URL.revokeObjectURL(url), 5_000);
    }
    ui.exportJob = null;
    ui.exportRangeOnly = false;
  }

  return {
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
