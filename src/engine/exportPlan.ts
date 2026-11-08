import {
  Input,
  BlobSource,
  ALL_FORMATS,
  EncodedPacketSink,
  type InputTrack,
  type VideoCodec,
  type AudioCodec
} from 'mediabunny';
import type { ExportClip } from './Exporter.js';
import { isIdentityTransform } from '../utils/mediaTransform.js';
import { ensureAac } from './exportAac.js';
import type { ExportSettings } from '../utils/helpers.js';
import { audibleClips } from './audioTimeline.js';
import { loadSourceRates, resolveVideoBitrate, resolveAudioBitrate } from './exportBitrate.js';
import { probeVideo, type EncoderCandidate } from './exportCapabilities.js';
import { checkExport, ExportError } from './exportErrors.js';
export interface ExportSnapshot {
  clips: ExportClip[];
  files: Map<string, File>;
  settings: ExportSettings;
  width: number;
  height: number;
  totalDuration: number;
  filename: string;
  decodedAudioIds?: readonly string[];
  range?: { start: number; end: number } | null;
}
interface SourceMetadata {
  videoCodec: VideoCodec | null;
  audioCodec: AudioCodec | null;
  videoConfig: string;
  audioConfig: string;
  width: number;
  height: number;
  frameRate: number | null;
  rotation: number;
  squarePixels: boolean;
  standardColor: boolean;
}
export interface CopySegment {
  assetId: string;
  in: number;
  out: number;
  trackStart: number;
}
export interface ExportPlan {
  readonly snapshot: Readonly<Omit<ExportSnapshot, 'files'>>;
  readonly files: readonly (readonly [string, File])[];
  readonly requestedContainer: ExportSettings['format'];
  readonly container: 'mp4' | 'webm';
  readonly video: 'copy' | 'direct' | 'composite';
  readonly audio: 'copy' | 'encode' | 'omit';
  readonly audioAssetIds: readonly string[];
  readonly videoCodec: VideoCodec;
  readonly audioCodec: AudioCodec | null;
  readonly videoSegments: readonly CopySegment[];
  readonly audioSegments: readonly CopySegment[];
  readonly candidates: readonly EncoderCandidate[];
  readonly reasons: readonly string[];
  readonly videoBitrate: number;
  readonly audioBitrate: number;
  readonly totalFrames: number;
  readonly frameDuration: number;
  readonly estimatedBytes: number;
  readonly budgets: {
    decodeConcurrency: 1 | 2 | 4;
  };
  readonly sourceFrameRate: number | null;
  readonly qualifications: readonly string[];
}
const metadata = new WeakMap<File, Promise<SourceMetadata>>();
function configKey(config: VideoDecoderConfig | AudioDecoderConfig | null) {
  if (!config) return '';
  const description = config.description;
  const bytes = description
    ? Array.from(
        ArrayBuffer.isView(description)
          ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
          : new Uint8Array(description)
      )
    : [];
  return JSON.stringify({ ...config, description: bytes });
}
async function readMetadata(file: File) {
  let pending = metadata.get(file);
  if (!pending) {
    pending = (async () => {
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      try {
        const v = await input.getPrimaryVideoTrack(),
          a = await input.getPrimaryAudioTrack();
        const aspect = v ? await v.getPixelAspectRatio() : { num: 1, den: 1 };
        const color = v ? await v.getColorSpace() : {};
        const stats = v ? await v.computePacketStats(120, { metadataOnly: true }) : null;
        return {
          videoCodec: v ? await v.getCodec() : null,
          audioCodec: a ? await a.getCodec() : null,
          videoConfig: configKey(v ? await v.getDecoderConfig() : null),
          audioConfig: configKey(a ? await a.getDecoderConfig() : null),
          width: v ? await v.getDisplayWidth() : 0,
          height: v ? await v.getDisplayHeight() : 0,
          frameRate: stats?.averagePacketRate ?? null,
          rotation: v ? await v.getRotation() : 0,
          squarePixels: aspect.num === aspect.den,
          standardColor:
            !!color.primaries &&
            ['bt709', 'smpte170m', 'bt470bg'].includes(color.primaries) &&
            (!color.transfer || ['bt709', 'smpte170m', 'iec61966-2-1'].includes(color.transfer))
        };
      } finally {
        input.dispose();
      }
    })();
    metadata.set(file, pending);
    void pending.catch(() => metadata.delete(file));
  }
  return pending;
}
const EPS = 1e-6;
function contiguous(clips: readonly ExportClip[], duration: number) {
  let cursor = 0;
  for (const c of clips) {
    if (c.speed !== 1 || Math.abs(c.trackStart - cursor) > EPS) return false;
    cursor += c.out - c.in;
  }
  return Math.abs(cursor - duration) < EPS;
}
function directSequence(
  clips: readonly ExportClip[],
  duration: number,
  info: Map<string, SourceMetadata>,
  width: number,
  height: number
) {
  if (!clips.length) return false;
  let cursor = 0;
  const first = info.get(clips[0].assetId);
  if (!first) return false;
  for (const clip of clips) {
    const source = info.get(clip.assetId);
    if (
      clip.kind !== 'video' ||
      !isIdentityTransform(clip.transform) ||
      Math.abs(clip.trackStart - cursor) > EPS ||
      !source ||
      source.videoConfig !== first.videoConfig ||
      source.width !== width ||
      source.height !== height ||
      source.rotation !== 0 ||
      !source.squarePixels ||
      !source.standardColor
    )
      return false;
    cursor += (clip.out - clip.in) / clip.speed;
  }
  return Math.abs(cursor - duration) < EPS;
}
/** Conservative full metadata scan. Reordered video and uncertain/open GOP cuts are processed.
 * Interframe trims require a keyframe end as well as start; AVC/HEVC trims remain disabled. */
export async function exactPackets(
  track: InputTrack,
  start: number,
  end: number,
  video: boolean,
  signal?: AbortSignal
): Promise<boolean> {
  const sink = new EncodedPacketSink(track);
  const tick = 1 / (await track.getTimeResolution());
  let previous = -Infinity,
    first = false,
    covered = start;
  let frameDuration: number | null = null;
  let endKey = false;
  for await (const packet of sink.packets(undefined, undefined, { metadataOnly: true })) {
    checkExport(signal);
    if (packet.timestamp < previous - EPS) return false;
    previous = packet.timestamp;
    if (video) {
      if (packet.duration <= 0) return false;
      frameDuration ??= packet.duration;
      // A common output cadence is required for WebM DefaultDuration to preserve
      // the final sample. Variable cadence is encoded until that metadata is modeled.
      if (Math.abs(packet.duration - frameDuration) > tick + EPS) return false;
    }
    if (Math.abs(packet.timestamp - end) < EPS) endKey = packet.type === 'key';
    if (packet.timestamp < start - EPS || packet.timestamp >= end - EPS) continue;
    if (!first) {
      if (Math.abs(packet.timestamp - start) > EPS || (video && packet.type !== 'key'))
        return false;
      first = true;
    }
    if (
      Math.abs(packet.timestamp - covered) > tick + EPS ||
      packet.timestamp + packet.duration > end + tick + EPS
    )
      return false;
    covered = packet.timestamp + packet.duration;
  }
  if (!first || Math.abs(covered - end) > tick + EPS) return false;
  if (video) {
    const codec = await track.getCodec();
    const fullEnd = await track.computeDuration();
    const trimmed = start > EPS || end < fullEnd - EPS;
    if (trimmed && (codec === 'avc' || codec === 'hevc' || !endKey)) return false;
  }
  return true;
}
function fits(codec: string | null, container: 'mp4' | 'webm', video: boolean) {
  return (
    !!codec &&
    (video
      ? container === 'mp4'
        ? ['avc', 'hevc', 'av1']
        : ['vp8', 'vp9', 'av1']
      : container === 'mp4'
        ? ['aac', 'mp3', 'opus']
        : ['opus', 'vorbis']
    ).includes(codec)
  );
}
function freezePlan(plan: ExportPlan): ExportPlan {
  // Map is represented separately by frozen entries, never exposed as mutable plan state.
  Object.freeze(plan.snapshot.clips);
  Object.freeze(plan.snapshot.settings);
  Object.freeze(plan.snapshot.range);
  Object.freeze(plan.snapshot);
  Object.freeze(plan.files);
  Object.freeze(plan.audioAssetIds);
  Object.freeze(plan.reasons);
  plan.videoSegments.forEach(Object.freeze);
  plan.audioSegments.forEach(Object.freeze);
  Object.freeze(plan.videoSegments);
  Object.freeze(plan.audioSegments);
  plan.candidates.forEach(Object.freeze);
  Object.freeze(plan.candidates);
  Object.freeze(plan.budgets);
  Object.freeze(plan.qualifications);
  return Object.freeze(plan);
}
export async function prepareExport(
  snapshot: ExportSnapshot,
  signal?: AbortSignal,
  trials: { decodeConcurrency?: 1 | 2 | 4 } = {}
): Promise<ExportPlan> {
  checkExport(signal);
  if (![1, 2, 4].includes(trials.decodeConcurrency ?? 1))
    throw new ExportError('invalid-plan', 'Decode concurrency must be one, two or four');
  const clips = snapshot.clips.map((c) =>
    Object.freeze({
      ...c,
      transform: c.transform ? Object.freeze({ ...c.transform }) : undefined
    })
  );
  const decodedAudioIds = [...(snapshot.decodedAudioIds ?? [])];
  const files = new Map(snapshot.files),
    settings = { ...snapshot.settings };
  snapshot = {
    ...snapshot,
    clips,
    settings,
    decodedAudioIds: Object.freeze(decodedAudioIds),
    files: new Map(),
    range: snapshot.range ? { ...snapshot.range } : null
  };
  const { width, height, totalDuration } = snapshot;
  if (
    ![width, height, totalDuration, settings.fps].every((n) => Number.isFinite(n) && n > 0) ||
    !clips.length
  )
    throw new ExportError('invalid-plan', 'Nothing to export or invalid output dimensions/timing');
  if (
    clips.some(
      (c) =>
        (!files.has(c.assetId) &&
          !(c.trackKind === 'audio' && decodedAudioIds.includes(c.assetId))) ||
        !Number.isFinite(c.speed) ||
        c.speed <= 0 ||
        c.out <= c.in
    )
  )
    throw new ExportError('invalid-plan', 'Some export clips have missing media or invalid timing');
  const info = new Map<string, SourceMetadata>();
  for (const c of clips) {
    checkExport(signal);
    if (c.kind !== 'image' && files.has(c.assetId) && !info.has(c.assetId))
      info.set(c.assetId, await readMetadata(files.get(c.assetId)!));
  }
  const ordered = clips
    .filter((c) => c.trackKind === 'video')
    .sort((a, b) => a.trackStart - b.trackStart);
  const first = info.get(ordered[0]?.assetId);
  const reasons: string[] = [];
  let videoCopy =
    !!settings.fastConcat &&
    settings.resolution === 'source' &&
    settings.quality === 'source' &&
    !!first?.videoCodec &&
    ordered.every((c) => isIdentityTransform(c.transform)) &&
    first.frameRate === settings.fps &&
    contiguous(ordered, totalDuration) &&
    ordered.every(
      (c) =>
        c.kind === 'video' &&
        info.get(c.assetId)?.videoConfig === first.videoConfig &&
        info.get(c.assetId)?.frameRate === first.frameRate &&
        info.get(c.assetId)?.width === width &&
        info.get(c.assetId)?.height === height &&
        !info.get(c.assetId)?.rotation
    );
  if (!videoCopy)
    reasons.push(
      'Video encoding required by output settings, transformations, source configuration or timeline coverage.'
    );
  const autoContainer =
    videoCopy && fits(first!.videoCodec, 'mp4', true) ? 'mp4' : videoCopy ? 'webm' : 'mp4';
  let container: 'mp4' | 'webm' = settings.format === 'auto' ? autoContainer : settings.format;
  if (videoCopy && !fits(first!.videoCodec, container, true)) {
    videoCopy = false;
    reasons.push('Source video codec does not fit the requested container.');
  }
  const audible = audibleClips(clips, 0, totalDuration)
    .filter((c) => (c.leftGain ?? 1) !== 0 || (c.rightGain ?? 1) !== 0)
    .filter((c) => info.get(c.assetId)?.audioCodec || decodedAudioIds.includes(c.assetId))
    .sort((a, b) => a.trackStart - b.trackStart);
  const firstAudio = info.get(audible[0]?.assetId);
  let audioCopy =
    !!firstAudio?.audioCodec &&
    contiguous(audible, totalDuration) &&
    fits(firstAudio.audioCodec, container, false) &&
    audible.every(
      (c) =>
        c.gain === 1 &&
        (c.leftGain ?? 1) === 1 &&
        (c.rightGain ?? 1) === 1 &&
        !(c.pitchSemitones ?? 0) &&
        info.get(c.assetId)?.audioConfig === firstAudio.audioConfig
    );
  for (const [group, video] of [
    [ordered, true],
    [audible, false]
  ] as const) {
    if (video ? !videoCopy : !audioCopy) continue;
    for (const c of group) {
      checkExport(signal);
      const input = new Input({
        source: new BlobSource(files.get(c.assetId)!),
        formats: ALL_FORMATS
      });
      try {
        const track = video
          ? await input.getPrimaryVideoTrack()
          : await input.getPrimaryAudioTrack();
        if (!track || !(await exactPackets(track, c.in, c.out, video, signal))) {
          if (video) videoCopy = false;
          else audioCopy = false;
          reasons.push(
            `${video ? 'Video' : 'Audio'} packet boundaries or dependencies require processing.`
          );
          break;
        }
      } finally {
        input.dispose();
      }
    }
  }
  const rates = await loadSourceRates(clips, files);
  checkExport(signal);
  const videoBitrate = resolveVideoBitrate(
    width,
    height,
    settings.fps,
    settings.quality,
    clips,
    totalDuration,
    rates
  ).bitrate;
  const audioBitrate = resolveAudioBitrate(settings.quality, clips, totalDuration, rates).bitrate;
  let candidates: EncoderCandidate[] = [];
  if (!videoCopy) {
    const tryContainer = async (format: 'mp4' | 'webm') => {
      const found: EncoderCandidate[] = [];
      for (const codec of format === 'mp4'
        ? (['avc'] as const)
        : (['vp9', 'vp8', 'av1'] as const)) {
        for (const hardware of [true, false]) {
          const candidate = { container: format, codec, hardware };
          if (await probeVideo(candidate, width, height, settings.fps, videoBitrate, signal))
            found.push(candidate);
        }
      }
      return found;
    };
    candidates = await tryContainer(container);
    if (!candidates.length && settings.format === 'auto' && container === 'mp4') {
      container = 'webm';
      candidates = await tryContainer('webm');
    }
    if (settings.format === 'mp4')
      candidates.push({ container: 'mp4', codec: 'avc', hardware: false, software: true });
    if (!candidates.length)
      throw new ExportError(
        'unavailable-codec',
        `No working ${container.toUpperCase()} video encoder. Try another format.`
      );
  }
  if (audioCopy && !fits(firstAudio!.audioCodec, container, false)) audioCopy = false;
  const direct = directSequence(ordered, totalDuration, info, width, height);
  const segment = (c: ExportClip) => ({
    assetId: c.assetId,
    in: c.in,
    out: c.out,
    trackStart: c.trackStart
  });
  const qualifications = [
    'Timeline and export source audio uses decoded PCM; idle media-bin PCM is released after waveform preparation.'
  ];
  if (audible.length && !audioCopy && container === 'mp4') {
    await ensureAac(false, audioBitrate);
    checkExport(signal);
  }
  checkExport(signal);
  const { files: _unusedFiles, ...immutableSnapshot } = snapshot;
  return freezePlan({
    snapshot: immutableSnapshot,
    files: [...files].map((e) => Object.freeze(e)),
    requestedContainer: settings.format,
    container,
    video: videoCopy ? 'copy' : direct ? 'direct' : 'composite',
    audio: !audible.length ? 'omit' : audioCopy ? 'copy' : 'encode',
    audioAssetIds: [...new Set(audible.map((c) => c.assetId))],
    videoCodec: videoCopy ? first!.videoCodec! : candidates[0].codec,
    audioCodec: !audible.length
      ? null
      : audioCopy
        ? firstAudio!.audioCodec
        : container === 'mp4'
          ? 'aac'
          : 'opus',
    videoSegments: videoCopy ? ordered.map(segment) : [],
    audioSegments: audioCopy ? audible.map(segment) : [],
    candidates,
    reasons,
    videoBitrate,
    audioBitrate,
    totalFrames: Math.max(1, Math.ceil(totalDuration * settings.fps)),
    frameDuration: 1 / settings.fps,
    estimatedBytes:
      ((((videoCopy
        ? resolveVideoBitrate(width, height, settings.fps, 'source', clips, totalDuration, rates)
            .bitrate
        : videoBitrate) +
        (audible.length
          ? audioCopy
            ? resolveAudioBitrate('source', clips, totalDuration, rates).bitrate
            : audioBitrate
          : 0)) *
        totalDuration) /
        8) *
      1.02,
    sourceFrameRate: videoCopy ? (first?.frameRate ?? null) : null,
    budgets: {
      decodeConcurrency: trials.decodeConcurrency ?? 1
    },
    qualifications
  });
}

/** Compare both document values and File identity, including replacement under the same ID. */
export function matchesExportSnapshot(plan: ExportPlan, snapshot: ExportSnapshot): boolean {
  const { files, ...values } = snapshot;
  return (
    JSON.stringify(plan.snapshot.clips) === JSON.stringify(values.clips) &&
    JSON.stringify(plan.snapshot.settings) === JSON.stringify(values.settings) &&
    JSON.stringify(plan.snapshot.range ?? null) === JSON.stringify(values.range ?? null) &&
    plan.snapshot.width === values.width &&
    plan.snapshot.height === values.height &&
    plan.snapshot.filename === values.filename &&
    plan.snapshot.totalDuration === values.totalDuration &&
    plan.files.length === files.size &&
    plan.files.every(([id, file]) => files.get(id) === file)
  );
}
