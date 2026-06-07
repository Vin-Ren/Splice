/**
 * Demuxer — mediabunny-based container parser.
 *
 * Replaces the previous mp4box.js wrapper, which could only read ISOBMFF
 * (MP4/MOV/M4A). mediabunny reads MP4, MOV, MKV, WebM, OGG, MP3, WAV, … so
 * .mkv/.webm video imports now work. Output keeps the same DemuxedSource shape
 * the Decoder/Compositor/worker already consume, so nothing downstream changes.
 */
import { Input, BufferSource, ALL_FORMATS, EncodedPacketSink } from 'mediabunny';

export type MediaKind = 'video' | 'audio' | 'image';

/** A single encoded sample, normalized so timestamps are already in seconds (timescale = 1). */
export interface DemuxSample {
  cts: number;       // presentation timestamp, seconds
  timescale: number; // always 1 — cts/duration are already in seconds
  duration: number;  // seconds
  is_sync: boolean;  // key (I) frame
  data: Uint8Array;  // encoded bytes
}

export interface DemuxedSource {
  assetId: string;
  kind: MediaKind;
  duration: number;   // seconds
  width: number;
  height: number;
  videoTrackId: number | null;
  audioTrackId: number | null;
  videoCodec: string;
  audioCodec: string;
  videoDescription: Uint8Array | null;
  videoSamples: DemuxSample[];
  audioSamples: DemuxSample[];
  sampleRate: number;
  channelCount: number;
}

function toUint8(d: AllowSharedBufferSource | undefined): Uint8Array | null {
  if (!d) return null;
  if (d instanceof Uint8Array) return d;
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return new Uint8Array(d as ArrayBuffer);
}

export async function demux(assetId: string, buffer: ArrayBuffer): Promise<DemuxedSource> {
  const input = new Input({ source: new BufferSource(buffer), formats: ALL_FORMATS });

  if (!(await input.canRead())) {
    throw new Error('Unrecognized or unsupported container format');
  }

  const videoTrack = await input.getPrimaryVideoTrack();
  const audioTrack = await input.getPrimaryAudioTrack();
  if (!videoTrack && !audioTrack) throw new Error('No decodable video or audio tracks');

  const duration = await input.computeDuration();

  // ── Video ──────────────────────────────────────────────────────────────────
  let width = 0, height = 0, videoCodec = '';
  let videoDescription: Uint8Array | null = null;
  const videoSamples: DemuxSample[] = [];
  let hasVideo = false;

  if (videoTrack) {
    const cfg = await videoTrack.getDecoderConfig();
    if (cfg && (await videoTrack.canDecode())) {
      hasVideo = true;
      videoCodec = cfg.codec;
      width = cfg.codedWidth ?? (await videoTrack.getDisplayWidth());
      height = cfg.codedHeight ?? (await videoTrack.getDisplayHeight());
      videoDescription = toUint8(cfg.description as AllowSharedBufferSource | undefined);

      const sink = new EncodedPacketSink(videoTrack);
      for await (const p of sink.packets()) {
        videoSamples.push({
          cts: p.timestamp,
          timescale: 1,
          duration: p.duration,
          is_sync: p.type === 'key',
          data: p.data,
        });
      }
    }
  }

  // ── Audio (metadata only — audio is decoded on the main thread via
  // decodeAudioData, so we don't extract encoded audio packets here) ──────────
  let sampleRate = 44100, channelCount = 2, audioCodec = '';
  if (audioTrack) {
    const cfg = await audioTrack.getDecoderConfig();
    if (cfg) {
      audioCodec = cfg.codec;
      sampleRate = cfg.sampleRate ?? 44100;
      channelCount = cfg.numberOfChannels ?? 2;
    }
  }

  console.log(`[Demuxer] ${assetId}: hasVideo=${hasVideo} ${width}×${height} dur=${duration.toFixed(2)}s vCodec=${videoCodec || '(none)'} aCodec=${audioCodec || '(none)'} videoSamples=${videoSamples.length} descBytes=${videoDescription?.byteLength ?? 0}`);

  return {
    assetId,
    kind: hasVideo ? 'video' : 'audio',
    duration,
    width,
    height,
    videoTrackId: hasVideo ? 1 : null,
    audioTrackId: audioTrack ? 2 : null,
    videoCodec,
    audioCodec,
    videoDescription,
    videoSamples,
    audioSamples: [],
    sampleRate,
    channelCount,
  };
}
