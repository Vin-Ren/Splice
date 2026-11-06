import type { ExportClip } from './Exporter.js';
import { analyzeFastConcat } from './FastConcat.js';
import { audibleClips } from './audioTimeline.js';
import {
  audioBitrate,
  clipExportDuration,
  loadSourceRates,
  resolveVideoBitrate
} from './exportBitrate.js';
import type { ExportSettings } from '../utils/helpers.js';

export interface ExportEstimate {
  bytes: number;
  note: string;
}

export async function estimateExport(
  settings: ExportSettings,
  dimensions: { width: number; height: number },
  clips: ExportClip[],
  totalDuration: number,
  files: Map<string, File>
): Promise<ExportEstimate | null> {
  if (
    !clips.length ||
    !Number.isFinite(totalDuration) ||
    totalDuration <= 0 ||
    !Number.isFinite(settings.fps) ||
    settings.fps <= 0 ||
    !Number.isFinite(dimensions.width) ||
    !Number.isFinite(dimensions.height)
  )
    return null;
  // Use the same even canvas dimensions as the encoder.
  dimensions = {
    width: Math.max(2, dimensions.width & ~1),
    height: Math.max(2, dimensions.height & ~1)
  };
  const activeClips = clips.filter((c) => clipExportDuration(c, totalDuration) > 0);
  const rates = await loadSourceRates(activeClips, files);
  if (settings.fastConcat) {
    try {
      const analysis = await analyzeFastConcat({
        clips: clips.map((c) => ({ ...c, trackId: c.trackId ?? String(c.trackIndex) })),
        files,
        totalDuration,
        resolution: settings.resolution,
        format: settings.format,
        onProgress: () => {},
        shouldCancel: () => false
      });
      if (analysis.eligible) {
        let bits = 0;
        let known = true;
        for (const clip of clips) {
          const rate = rates.get(clip.assetId);
          if (!rate?.video || (analysis.audioCodec && !rate.audio)) {
            known = false;
            break;
          }
          bits += (rate.video + (rate.audio ?? 0)) * clipExportDuration(clip, totalDuration);
        }
        if (known)
          return {
            bytes: (bits / 8) * 1.01,
            note: 'Fast Remux estimate · original streams copied; quality and frame rate settings do not change their size.'
          };
        return null;
      }
    } catch {
      // Export also falls back to re-encoding if remux analysis fails.
    }
  }
  const video = resolveVideoBitrate(
    dimensions.width,
    dimensions.height,
    settings.fps,
    settings.quality,
    clips,
    totalDuration,
    rates
  );
  const audible = audibleClips(clips, 0, totalDuration).filter((c) => c.kind !== 'image');
  const unknownAudio = audible.some(
    (c) =>
      c.kind === 'video' &&
      rates.get(c.assetId)?.hasAudio !== false &&
      !rates.get(c.assetId)?.audio &&
      rates.get(c.assetId)?.hasAudio !== true
  );
  const hasAudio =
    audible.some(
      (c) =>
        c.kind === 'audio' ||
        rates.get(c.assetId)?.hasAudio === true ||
        !!rates.get(c.assetId)?.audio
    ) || unknownAudio;
  // The exporter encodes whole frames and one mixed audio stream, including gaps.
  const videoDuration = Math.max(1, Math.ceil(totalDuration * settings.fps)) / settings.fps;
  const bits =
    video.bitrate * videoDuration + (hasAudio ? audioBitrate(settings.quality) * totalDuration : 0);
  return {
    bytes: (bits / 8) * 1.01,
    note: `Re-encode estimate · actual size varies.${settings.quality === 'source' ? (video.fallback ? ' Medium bitrate used where source bitrate is unavailable.' : ' Matches source video bitrate; audio uses 160 kbps when present.') : ''}${unknownAudio ? ' Audio presence is unknown; estimate includes an audio stream.' : ''}`
  };
}
