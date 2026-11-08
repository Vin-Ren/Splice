/**
 * FastConcat — no-reencode export fast path (stream copy / remux).
 *
 * For a back-to-back sequence of clips sharing codec + dimensions, copies encoded
 * packets straight into a new container — no decode/encode: fast, lossless, and keeps
 * the source codec (so H.264 sources export as real MP4 even without an H.264 encoder).
 * Anything outside that shape (compositing, speed, scaling, gaps, mixed codecs,
 * separate audio, non-keyframe trims) is reported ineligible to fall back to Exporter.
 */
import {
  Input,
  BlobSource,
  ALL_FORMATS,
  Output,
  Mp4OutputFormat,
  WebMOutputFormat,
  BufferTarget,
  EncodedVideoPacketSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  type VideoCodec,
  type AudioCodec,
  type EncodedPacket
} from 'mediabunny';
import type { ExportDestination } from './exportDestinations.js';
import { ExportCanceled } from './Exporter.js';
import { isIdentityTransform } from '../utils/mediaTransform.js';

export { ExportCanceled };

export interface FastClip {
  clipId: string;
  assetId: string;
  trackId: string;
  trackKind: 'video' | 'audio';
  trackStart: number;
  in: number;
  out: number;
  speed: number;
  gain: number;
  leftGain?: number;
  rightGain?: number;
  muted: boolean;
  pitchSemitones?: number;
  transform?: import('../utils/mediaTransform.js').MediaTransform;
}

export interface FastConcatOptions {
  clips: FastClip[];
  files: Map<string, File>;
  resolution: string; // project.settings.resolution; must be 'source'
  format: 'auto' | 'mp4' | 'webm'; // requested container; gates source-codec compatibility
  totalDuration?: number;
  destination?: ExportDestination;
  onProgress: (pct: number, etaSec: number | null) => void;
  shouldCancel: () => boolean;
}

// Thrown by fastConcatExport when the timeline can't be stream-copied. Distinct from
// a genuine failure so the caller can fall back to re-encoding silently.
export class FastConcatIneligible extends Error {
  constructor(public reason: string) {
    super(reason);
    this.name = 'FastConcatIneligible';
  }
}

const EPS = 1e-6;

// One contiguous, full-or-keyframe-aligned source segment in timeline order.
interface Segment {
  file: File;
  trackStart: number;
  in: number;
  out: number;
}

interface Analysis {
  eligible: boolean;
  reason?: string;
  segments?: Segment[];
  videoCodec?: VideoCodec;
  audioCodec?: AudioCodec | null;
}

// Only absorb timestamp rounding; snapping by a whole frame changes the cut.
const KEYFRAME_TOL = 1e-6;

/**
 * Decide whether the timeline can be exported by stream copy, and if so return the
 * ordered segment plan + the shared codecs. Opens each source once to read codecs,
 * dimensions and (for trims) verify the in-point lands on a keyframe.
 */
export async function analyzeFastConcat(opts: FastConcatOptions): Promise<Analysis> {
  const { clips, files, resolution } = opts;
  if (opts.shouldCancel()) throw new ExportCanceled();

  if (resolution !== 'source')
    return { eligible: false, reason: 'a resolution change requires re-encoding' };

  const videoClips = clips.filter((c) => c.trackKind === 'video');
  const audioTrackClips = clips.filter((c) => c.trackKind === 'audio');
  if (audioTrackClips.length)
    return { eligible: false, reason: 'separate audio-track clips require re-encoding' };
  if (!videoClips.length) return { eligible: false, reason: 'no video clips to concatenate' };
  if (videoClips.some((c) => !isIdentityTransform(c.transform)))
    return { eligible: false, reason: 'spatial transforms require video composition' };

  // Single video track only (compositing/overlays can't be stream-copied).
  const trackIds = new Set(videoClips.map((c) => c.trackId));
  if (trackIds.size > 1)
    return { eligible: false, reason: 'multiple video tracks (compositing) require re-encoding' };

  if (videoClips.some((c) => Math.abs(c.speed - 1) > EPS)) {
    return { eligible: false, reason: 'speed changes require re-encoding' };
  }
  if (
    videoClips.some(
      (c) =>
        c.muted ||
        Math.abs(c.gain - 1) > EPS ||
        Math.abs((c.leftGain ?? 1) - 1) > EPS ||
        Math.abs((c.rightGain ?? 1) - 1) > EPS
    )
  ) {
    return { eligible: false, reason: 'audio gain or mute changes require re-encoding' };
  }
  if (videoClips.some((c) => (c.pitchSemitones ?? 0) !== 0))
    return { eligible: false, reason: 'audio pitch changes require re-encoding' };

  const ordered = videoClips.slice().sort((a, b) => a.trackStart - b.trackStart);

  // Must be contiguous from t=0 with no gaps/overlaps (a gap would need black filler).
  let cursor = 0;
  for (const c of ordered) {
    if (Math.abs(c.trackStart - cursor) > EPS) {
      return { eligible: false, reason: 'gaps or overlaps between clips require re-encoding' };
    }
    cursor = c.trackStart + (c.out - c.in); // speed === 1
  }
  if (opts.totalDuration !== undefined && Math.abs(cursor - opts.totalDuration) > EPS)
    return { eligible: false, reason: 'the fixed sequence duration requires trimming or silence' };

  // Open sources, verify uniform codec/dimensions, and keyframe-aligned in-points.
  let videoCodec: VideoCodec | null = null;
  let audioCodec: AudioCodec | null | undefined = undefined; // undefined = unset, null = none
  let dims: { w: number; h: number } | null = null;
  const segments: Segment[] = [];

  for (const c of ordered) {
    if (opts.shouldCancel()) throw new ExportCanceled();
    const file = files.get(c.assetId);
    if (!file)
      return { eligible: false, reason: 'some media is offline — re-import to fast-export' };

    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    try {
      const vt = await input.getPrimaryVideoTrack();
      if (!vt) return { eligible: false, reason: 'a source has no copyable video track' };

      const vCodec = await vt.getCodec();
      if (!vCodec) return { eligible: false, reason: 'unrecognised source video codec' };
      if (videoCodec === null) videoCodec = vCodec;
      else if (videoCodec !== vCodec)
        return { eligible: false, reason: 'clips use different video codecs' };

      const w = await vt.getDisplayWidth(),
        h = await vt.getDisplayHeight();
      if (!dims) dims = { w, h };
      else if (dims.w !== w || dims.h !== h)
        return { eligible: false, reason: 'clips have different dimensions' };

      // Audio must be consistently present (or absent) across all clips.
      const at = await input.getPrimaryAudioTrack();
      const aCodec = at ? await at.getCodec() : null;
      if (audioCodec === undefined) audioCodec = aCodec;
      else if (audioCodec !== aCodec)
        return { eligible: false, reason: 'clips have mismatched audio tracks' };

      if (at) {
        const sink = new EncodedPacketSink(at);
        for (const boundary of [c.in, c.out]) {
          if (boundary <= EPS) continue;
          const packet = await sink.getPacket(boundary, { metadataOnly: true });
          if (
            packet &&
            packet.timestamp < boundary - EPS &&
            packet.timestamp + packet.duration > boundary + EPS
          )
            return {
              eligible: false,
              reason: 'an audio trim falls inside an encoded packet — re-encode for an exact cut'
            };
        }
      }

      // Trimmed in-point must sit on a keyframe (can't start decode mid-GOP on a copy).
      if (c.in > EPS) {
        const sink = new EncodedPacketSink(vt);
        const kp = await sink.getKeyPacket(c.in, { metadataOnly: true });
        if (!kp || Math.abs(kp.timestamp - c.in) > KEYFRAME_TOL) {
          return {
            eligible: false,
            reason: 'a trim start is not on a keyframe — re-encode for frame-accurate cuts'
          };
        }
      }

      segments.push({ file, trackStart: c.trackStart, in: c.in, out: c.out });
    } finally {
      input.dispose();
    }
  }

  // Honour an explicit container choice: stream copy preserves the source codec, so
  // it can only satisfy a forced MP4/WebM if the source codec fits that container.
  const container = pickContainer(videoCodec!);
  if (opts.format === 'mp4' && container !== 'mp4') {
    return {
      eligible: false,
      reason: 'MP4 requested but source isn’t H.264/HEVC — re-encoding to MP4'
    };
  }
  if (opts.format === 'webm' && container !== 'webm') {
    return {
      eligible: false,
      reason: 'WebM requested but source is H.264/HEVC — re-encoding to WebM'
    };
  }

  return { eligible: true, segments, videoCodec: videoCodec!, audioCodec: audioCodec ?? null };
}

/** Output container that fits the source codecs: AVC/HEVC ⇒ MP4, otherwise WebM. */
function pickContainer(videoCodec: VideoCodec): 'mp4' | 'webm' {
  return videoCodec === 'avc' || videoCodec === 'hevc' ? 'mp4' : 'webm';
}

/**
 * Run the stream-copy export. Assumes analyzeFastConcat already returned eligible:true
 * (re-validated here defensively). Copies video + (optional) audio packets from each
 * segment with timestamps offset to the clip's timeline position.
 */
export async function fastConcatExport(opts: FastConcatOptions): Promise<Blob> {
  const analysis = await analyzeFastConcat(opts);
  if (!analysis.eligible || !analysis.segments) {
    throw new FastConcatIneligible(analysis.reason ?? 'timeline not concat-compatible');
  }
  const { segments, videoCodec, audioCodec } = analysis;
  const { onProgress, shouldCancel } = opts;

  const container = pickContainer(videoCodec!);
  const output = new Output({
    format:
      container === 'mp4'
        ? new Mp4OutputFormat({ fastStart: opts.destination?.disk ? false : 'in-memory' })
        : new WebMOutputFormat(),
    target: opts.destination ? await opts.destination.open() : new BufferTarget()
  });
  const videoSource = new EncodedVideoPacketSource(videoCodec!);
  output.addVideoTrack(videoSource);
  const audioSource = audioCodec ? new EncodedAudioPacketSource(audioCodec) : null;
  if (audioSource) output.addAudioTrack(audioSource);

  let success = false;
  try {
    await output.start();

    const totalDur = segments.reduce((s, seg) => s + (seg.out - seg.in), 0) || 1;
    let doneDur = 0;
    const t0 = performance.now();

    for (const seg of segments) {
      if (shouldCancel()) {
        await output.cancel();
        throw new ExportCanceled();
      }
      const offset = seg.trackStart - seg.in; // add to every source timestamp
      const input = new Input({ source: new BlobSource(seg.file), formats: ALL_FORMATS });

      try {
        // ── Video ──
        const vt = await input.getPrimaryVideoTrack();
        if (!vt) throw new Error('source lost its video track');
        const vMeta = { decoderConfig: (await vt.getDecoderConfig()) ?? undefined };
        const vSink = new EncodedPacketSink(vt);
        const startPacket =
          seg.in > EPS ? await vSink.getKeyPacket(seg.in) : await vSink.getFirstPacket();
        let firstOfSeg = true;
        if (startPacket) {
          for await (const pkt of vSink.packets(startPacket)) {
            if (shouldCancel()) {
              await output.cancel();
              throw new ExportCanceled();
            }
            if (pkt.timestamp >= seg.out - EPS) break; // reached the out point
            const shifted = pkt.clone({ timestamp: pkt.timestamp + offset });
            opts.destination?.accountPayload(shifted.byteLength);
            await videoSource.add(shifted, firstOfSeg ? vMeta : undefined);
            firstOfSeg = false;
          }
        }

        // ── Audio (optional) ──
        if (audioSource) {
          const at = await input.getPrimaryAudioTrack();
          if (at) {
            const aMeta = { decoderConfig: (await at.getDecoderConfig()) ?? undefined };
            const aSink = new EncodedPacketSink(at);
            const aStart =
              seg.in > EPS
                ? ((await aSink.getPacket(seg.in)) ?? (await aSink.getFirstPacket()))
                : await aSink.getFirstPacket();
            let firstA = true;
            if (aStart) {
              for await (const pkt of aSink.packets(aStart)) {
                if (shouldCancel()) throw new ExportCanceled();
                if (pkt.timestamp >= seg.out - EPS) break;
                if (pkt.timestamp + pkt.duration <= seg.in - EPS) continue; // before the in point
                const shifted: EncodedPacket = pkt.clone({
                  timestamp: Math.max(0, pkt.timestamp + offset)
                });
                opts.destination?.accountPayload(shifted.byteLength);
                await audioSource.add(shifted, firstA ? aMeta : undefined);
                firstA = false;
              }
            }
          }
        }
      } finally {
        input.dispose();
      }
      doneDur += seg.out - seg.in;
      const pct = Math.min(99, Math.round((doneDur / totalDur) * 99));
      const elapsed = (performance.now() - t0) / 1000;
      const eta = doneDur > 0 ? (elapsed / doneDur) * (totalDur - doneDur) : null;
      onProgress(pct, eta);
    }

    videoSource.close();
    audioSource?.close();
    await output.finalize();
    if (shouldCancel()) throw new ExportCanceled();
    success = true;
    if (opts.destination) return new Blob([], { type: `video/${container}` });

    const buffer = (output.target as BufferTarget).buffer!;
    const mime = container === 'mp4' ? 'video/mp4' : 'video/webm';
    onProgress(100, 0);
    return new Blob([buffer], { type: mime });
  } finally {
    if (!success) {
      await output.cancel().catch(() => {});
      await opts.destination?.abort();
    }
  }
}
