import { checkExport } from './exportErrors.js';
import type { ExportClip } from './Exporter.js';
import { Input, BlobSource, ALL_FORMATS, EncodedPacketSink } from 'mediabunny';
import { analyzeFastConcat } from './FastConcat.js';
import { audibleClips } from './audioTimeline.js';
import {
  clipExportDuration,
  loadSourceRates,
  resolveAudioBitrate,
  resolveVideoBitrate
} from './exportBitrate.js';
import type { ExportSettings } from '../utils/helpers.js';

export interface ExportEstimate {
  bytes: number;
  durationSeconds: number | null;
  note: string;
}

export async function estimateExport(
  settings: ExportSettings,
  dimensions: { width: number; height: number },
  clips: ExportClip[],
  totalDuration: number,
  files: Map<string, File>,
  signal?: AbortSignal
): Promise<ExportEstimate | null> {
  checkExport(signal);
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
  if (settings.fastConcat) {
    try {
      const analysis = await analyzeFastConcat({
        clips: clips.map((c) => ({ ...c, trackId: c.trackId ?? String(c.trackIndex) })),
        files,
        totalDuration,
        resolution: settings.resolution,
        format: settings.format,
        onProgress: () => {},
        shouldCancel: () => signal?.aborted ?? false
      });
      if (analysis.eligible && analysis.segments) {
        let copiedBytes = 0;
        const copyStarted = performance.now();
        for (const segment of analysis.segments) {
          checkExport(signal);
          const input = new Input({ source: new BlobSource(segment.file), formats: ALL_FORMATS });
          try {
            const videoTrack = await input.getPrimaryVideoTrack();
            if (!videoTrack) return null;
            const videoSink = new EncodedPacketSink(videoTrack);
            const firstVideo =
              segment.in > 0
                ? await videoSink.getKeyPacket(segment.in)
                : await videoSink.getFirstPacket();
            if (firstVideo) {
              for await (const packet of videoSink.packets(firstVideo)) {
                checkExport(signal);
                if (packet.timestamp >= segment.out - 1e-6) break;
                copiedBytes += packet.byteLength;
              }
            }
            if (analysis.audioCodec) {
              const audioTrack = await input.getPrimaryAudioTrack();
              if (!audioTrack) return null;
              const audioSink = new EncodedPacketSink(audioTrack);
              const firstAudio =
                segment.in > 0
                  ? ((await audioSink.getPacket(segment.in)) ?? (await audioSink.getFirstPacket()))
                  : await audioSink.getFirstPacket();
              if (firstAudio) {
                for await (const packet of audioSink.packets(firstAudio)) {
                  checkExport(signal);
                  if (packet.timestamp >= segment.out - 1e-6) break;
                  checkExport(signal);
                  if (packet.timestamp + packet.duration <= segment.in - 1e-6) continue;
                  copiedBytes += packet.byteLength;
                }
              }
            }
          } finally {
            input.dispose();
          }
        }
        return {
          bytes: copiedBytes * 1.01,
          durationSeconds: Math.max(0, (performance.now() - copyStarted) / 1000),
          note: 'Fast Remux estimate · counts the source audio/video packets that will be copied, plus approximate container overhead.'
        };
      }
      if (analysis.eligible) return null;
    } catch {
      checkExport(signal);
      // Export also falls back to re-encoding if remux analysis fails.
    }
  }
  const rates = await loadSourceRates(activeClips, files);
  checkExport(signal);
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
  const audioInfo = resolveAudioBitrate(settings.quality, clips, totalDuration, rates);
  const audioRate = audioInfo.bitrate;
  const bits = video.bitrate * videoDuration + (hasAudio ? audioRate * totalDuration : 0);
  const audioDetail = audioInfo.isSource
    ? ` Matches source video and audio bitrate (${Math.round(audioRate / 1000)} kbps).`
    : ' Matches source video bitrate; audio uses 160 kbps when present.';
  return {
    bytes: (bits / 8) * 1.01,
    durationSeconds: null,
    note: `Re-encode estimate · actual size varies.${settings.quality === 'source' ? (video.fallback ? ' Medium bitrate used where source bitrate is unavailable.' : audioDetail) : ''}${unknownAudio ? ' Audio presence is unknown; estimate includes an audio stream.' : ''}`
  };
}
