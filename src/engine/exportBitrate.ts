import { Input, BlobSource, ALL_FORMATS, type InputTrack } from 'mediabunny';
import type { ExportClip } from './Exporter.js';
import type { ExportSettings } from '../utils/helpers.js';

export type Quality = ExportSettings['quality'];
export interface SourceRates {
  video: number | null;
  audio: number | null;
  /** false means confirmed absent; null/omitted means unknown. */
  hasAudio?: boolean | null;
}

const cache = new WeakMap<File, Promise<SourceRates>>();
const positive = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;

/** Read track rates, never container size (which also includes audio and overhead). */
export function readSourceRates(file: File): Promise<SourceRates> {
  let pending = cache.get(file);
  if (!pending) {
    pending = (async () => {
      let input: Input | undefined;
      async function rate(track: InputTrack | null): Promise<number | null> {
        if (!track) return null;
        try {
          const metadata = await track.getAverageBitrate();
          if (positive(metadata)) return metadata;
        } catch {
          // Broken/missing metadata must not prevent measuring actual packets.
        }
        try {
          const stats = await track.computePacketStats(undefined, { metadataOnly: true });
          return positive(stats.averageBitrate) ? stats.averageBitrate : null;
        } catch {
          return null;
        }
      }
      try {
        input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
        const [video, audio] = await Promise.allSettled([
          input.getPrimaryVideoTrack(),
          input.getPrimaryAudioTrack()
        ]);
        return {
          video: video.status === 'fulfilled' ? await rate(video.value) : null,
          audio: audio.status === 'fulfilled' ? await rate(audio.value) : null,
          hasAudio: audio.status === 'fulfilled' ? audio.value !== null : null
        };
      } catch {
        return { video: null, audio: null, hasAudio: null };
      } finally {
        input?.dispose();
      }
    })();
    cache.set(file, pending);
  }
  return pending;
}

export function presetVideoBitrate(
  width: number,
  height: number,
  fps: number,
  quality: Quality
): number {
  const bpp = quality === 'high' ? 0.15 : quality === 'low' ? 0.045 : 0.08;
  return Math.round(
    Math.min(120_000_000, Math.max(1_000_000, width * height * Math.max(1, fps) * bpp))
  );
}

export function audioBitrate(quality: Quality): number {
  return quality === 'high' ? 256_000 : quality === 'low' ? 96_000 : 160_000;
}

export function resolveAudioBitrate(
  quality: Quality,
  clips: ExportClip[],
  totalDuration: number,
  rates: Map<string, SourceRates>
): { bitrate: number; isSource: boolean } {
  if (quality !== 'source') {
    return { bitrate: audioBitrate(quality), isSource: false };
  }
  let bits = 0;
  let duration = 0;
  for (const clip of clips) {
    if (clip.muted) continue;
    const weight = clipExportDuration(clip, totalDuration);
    if (!weight) continue;
    const rate = rates.get(clip.assetId);
    if (rate?.audio && positive(rate.audio)) {
      bits += rate.audio * weight;
      duration += weight;
    }
  }
  if (duration > 0) {
    return { bitrate: Math.round(bits / duration), isSource: true };
  }
  return { bitrate: audioBitrate('source'), isSource: false };
}

export function clipExportDuration(clip: ExportClip, totalDuration: number): number {
  if (!Number.isFinite(clip.speed) || clip.speed <= 0) return 0;
  return Math.max(
    0,
    Math.min(totalDuration, clip.trackStart + (clip.out - clip.in) / clip.speed) -
      Math.max(0, clip.trackStart)
  );
}

/** Sources without a video bitrate (including still images) contribute the Medium budget. */
export function resolveVideoBitrate(
  width: number,
  height: number,
  fps: number,
  quality: Quality,
  clips: ExportClip[],
  totalDuration: number,
  rates: Map<string, SourceRates>
): { bitrate: number; fallback: boolean } {
  const medium = presetVideoBitrate(width, height, fps, 'medium');
  if (quality !== 'source')
    return { bitrate: presetVideoBitrate(width, height, fps, quality), fallback: false };
  let bits = 0,
    duration = 0,
    fallback = false;
  for (const clip of clips) {
    if (clip.trackKind !== 'video' || clip.kind === 'audio') continue;
    const weight = clipExportDuration(clip, totalDuration);
    if (!weight) continue;
    const source = clip.kind === 'video' ? (rates.get(clip.assetId)?.video ?? null) : null;
    bits += (positive(source) ? source : medium) * weight;
    duration += weight;
    if (!positive(source)) fallback = true;
  }
  return {
    bitrate: duration ? Math.max(1, Math.round(bits / duration)) : medium,
    fallback: fallback || !duration
  };
}

export async function loadSourceRates(
  clips: ExportClip[],
  files: Map<string, File>
): Promise<Map<string, SourceRates>> {
  const entries = await Promise.all(
    [...new Set(clips.filter((c) => c.kind !== 'image').map((c) => c.assetId))].map(async (id) => {
      const file = files.get(id);
      return [id, file ? await readSourceRates(file) : { video: null, audio: null }] as const;
    })
  );
  return new Map(entries);
}
