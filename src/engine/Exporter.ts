import { ensureAac } from './exportAac.js';
export { ensureAac } from './exportAac.js';
import { connectStereoLevels } from './stereoLevels.js';
/**
 * Export compatibility API, reference audio mixer, and main-thread software fallback.
 *
 * Composites the timeline onto a 2D OffscreenCanvas and encodes it once. The output
 * native execution is shared with the export planner; minih264 remains on the main
 * thread and retains its encoded video intermediate while audio is mixed by window.
 */
import {
  Input,
  BlobSource,
  BufferSource,
  ALL_FORMATS,
  VideoSampleSink,
  EncodedPacketSink,
  Output,
  Mp4OutputFormat,
  BufferTarget,
  AudioBufferSource,
  EncodedVideoPacketSource,
  EncodedAudioPacketSource,
  type VideoSample
} from 'mediabunny';
import { createRawH264Encoder } from './h264wasm.js';
import { prepareAudioRegion } from './audioRegions.js';
import { exportAudioWindows } from './exportAudio.js';
import { audibleClips } from './audioTimeline.js';
import { copyPackets } from './nativeExport.js';
import { prepareExport } from './exportPlan.js';
import { executeExport } from './exportPipeline.js';
import { TransactionalDestination } from './exportDestinations.js';
import type { ExportPlan } from './exportPlan.js';
import type { ExportDestination } from './exportDestinations.js';
import { codecFailure, checkExport, ExportError } from './exportErrors.js';
import { drawTransformedMedia } from '../utils/mediaTransform.js';
import { loadTimelineImage, type ImageFrame, type TimelineImage } from './timelineImage.js';

import {
  loadSourceRates,
  resolveAudioBitrate,
  resolveVideoBitrate,
  type Quality
} from './exportBitrate.js';
export type { Quality } from './exportBitrate.js';
export type Container = 'mp4' | 'webm';

export interface ExportClip {
  clipId: string;
  trackId?: string;
  assetId: string;
  kind: 'video' | 'audio' | 'image';
  trackKind: 'video' | 'audio';
  trackIndex: number; // 0 = front-most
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

export interface ExportOptions {
  width: number;
  height: number;
  frameRate: number;
  totalDuration: number;
  quality: Quality;
  format: 'auto' | Container;
  clips: ExportClip[];
  files: Map<string, File>; // assetId → raw media (video/image)
  audioBuffers: Map<string, AudioBuffer>; // assetId → decoded audio
  onProgress: (pct: number, etaSec: number | null) => void;
  /** Elapsed stage timings, including asynchronous waits; not CPU/GPU profiling. */
  onTiming?: (stage: string, ms: number) => void;
  shouldCancel: () => boolean;
  signal?: AbortSignal;
  /** Force software minih264 even when native AVC is available (escape hatch for
      browsers whose native H.264 output is malformed). */
  forceSoftwareH264?: boolean;
  destination?: ExportDestination;
  copyAudioPlan?: ExportPlan;
  /** Bounded source-timeline audio stream used by the software mux path. */
  audioWindows?: AsyncGenerator<AudioBuffer>;
  failures?: string[];
}

export class ExportCanceled extends Error {
  constructor() {
    super('Export canceled');
    this.name = 'ExportCanceled';
  }
}

// ── Encoding parameters ─────────────────────────────────────────────────────────
// minih264 (CPU) speed preset by quality: faster presets for lower quality trade visual
// fidelity for a shorter encode — the software MP4 path's main speed lever (0…10).
function softwareH264Speed(quality: Quality): number {
  return quality === 'high' ? 4 : quality === 'low' ? 9 : 6;
}

// ── Shared compositing / audio / progress ───────────────────────────────────────

interface VideoSources {
  sinks: Map<string, VideoSampleSink>;
  images: Map<string, TimelineImage>;
  inputs: Input[];
}

/** Prepared, format-independent inputs shared by every encoder strategy. */
interface EncodeContext {
  opts: ExportOptions; // width/height already rounded to even
  videoClips: ExportClip[];
  src: VideoSources;
  hasAudio: boolean;
  audioWindows?: AsyncGenerator<AudioBuffer>;
  videoBitrate: number;
  audioBitrate: number;
  timing: ReturnType<typeof createTimings>;
}

async function prepareVideoSources(
  videoClips: ExportClip[],
  files: Map<string, File>
): Promise<VideoSources> {
  const sinks = new Map<string, VideoSampleSink>();
  const images = new Map<string, TimelineImage>();
  const inputs: Input[] = [];
  try {
    for (const assetId of new Set(videoClips.map((c) => c.assetId))) {
      const file = files.get(assetId);
      if (!file) {
        console.warn(`[Exporter] no file for asset ${assetId} — skipping`);
        continue;
      }
      if (videoClips.find((c) => c.assetId === assetId)?.kind !== 'image') {
        const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
        inputs.push(input);
        const vt = await input.getPrimaryVideoTrack();
        if (vt && (await vt.canDecode())) sinks.set(assetId, new VideoSampleSink(vt));
      }
    }
    return { sinks, images, inputs };
  } catch (error) {
    for (const input of inputs) input.dispose();
    for (const image of images.values()) image.close();
    throw error;
  }
}

/**
 * Per-clip decode plan. Each video clip's source frames are pulled SEQUENTIALLY via
 * `VideoSampleSink.samplesAtTimestamps` (which decodes each packet at most once for
 * monotonic timestamps) instead of a random-access `getSample()` per output frame — the
 * latter re-seeks and was the dominant cost on every re-encode path.
 */
interface ClipPlan {
  clip: ExportClip;
  startFrame: number;
  endFrame: number; // exclusive
  times: Iterable<number>; // source timestamps, one per active output frame
  gen: AsyncGenerator<VideoSample | null, void, unknown> | null;
}

/** Contiguous active output-frame range [start,end) for a clip, with its source times.
 *  Exported for unit testing (verifies the frame range matches the old active predicate). */
export function planVideoClips(
  videoClips: ExportClip[],
  frameDur: number,
  totalFrames: number
): ClipPlan[] {
  const EPS = 1e-9;
  return videoClips.map((clip) => {
    const dur = (clip.out - clip.in) / clip.speed;
    const startFrame = Math.max(0, Math.ceil(clip.trackStart / frameDur - EPS));
    const endFrame = Math.min(
      totalFrames,
      Math.max(startFrame, Math.ceil((clip.trackStart + dur) / frameDur - EPS))
    );
    const times = {
      *[Symbol.iterator]() {
        for (let f = startFrame; f < endFrame; f++)
          yield Math.max(0, clip.in + (f * frameDur - clip.trackStart) * clip.speed);
      }
    };
    return { clip, startFrame, endFrame, times, gen: null };
  });
}

/**
 * Stateful frame compositor. `renderFrame(f, …)` MUST be called once per output frame in
 * order, so the per-clip sample generators advance in lockstep with the frame index.
 * Decodes all active clips' samples first (async), then paints back-to-front + letterboxed
 * SYNCHRONOUSLY so the canvas is never observed half-composited.
 */
function createCompositor(ctxData: EncodeContext, frameDur: number, totalFrames: number) {
  const plans = planVideoClips(ctxData.videoClips, frameDur, totalFrames);

  return {
    async renderFrame(
      f: number,
      c2d: OffscreenCanvasRenderingContext2D,
      w: number,
      h: number
    ): Promise<void> {
      const active = plans
        .filter((p) => f >= p.startFrame && f < p.endFrame)
        .sort((a, b) => b.clip.trackIndex - a.clip.trackIndex); // back-to-front

      const draws: { clip: ExportClip; sample?: VideoSample; image?: ImageFrame }[] = [];
      try {
        for (const p of active) {
          if (p.clip.kind === 'image') {
            let image = ctxData.src.images.get(p.clip.assetId);
            if (!image) {
              image = await ctxData.timing.time('imageDecode', () =>
                loadTimelineImage(ctxData.opts.files.get(p.clip.assetId)!)
              );
              ctxData.src.images.set(p.clip.assetId, image);
            }
            const sourceTime = p.clip.in + (f * frameDur - p.clip.trackStart) * p.clip.speed;
            const frame = await ctxData.timing.time('imageDecode', () => image.frameAt(sourceTime));
            draws.push({ clip: p.clip, image: frame });
          } else {
            const sink = ctxData.src.sinks.get(p.clip.assetId);
            if (!sink) continue;
            p.gen ??= sink.samplesAtTimestamps(p.times);
            let res: IteratorResult<VideoSample | null, void>;
            try {
              res = await ctxData.timing.time('sourceDecode', () => p.gen!.next());
            } catch (err) {
              console.error(
                `[Exporter] decode failed · clip ${p.clip.clipId} (asset ${p.clip.assetId}) frame ${f}`,
                err
              );
              throw err;
            }
            if (res.value) draws.push({ clip: p.clip, sample: res.value });
          }
        }

        ctxData.timing.timeSync('composition', () => {
          c2d.fillStyle = '#000';
          c2d.fillRect(0, 0, w, h);
          for (const d of draws) {
            if (d.image) {
              drawTransformedMedia(c2d, d.image.bitmap, w, h, d.clip.transform);
            } else if (d.sample) {
              drawTransformedMedia(
                c2d,
                { width: d.sample.displayWidth, height: d.sample.displayHeight },
                w,
                h,
                d.clip.transform,
                () => {
                  const x = -d.sample!.displayWidth / 2,
                    y = -d.sample!.displayHeight / 2;
                  d.sample!.draw(c2d, x, y, d.sample!.displayWidth, d.sample!.displayHeight);
                }
              );
            }
          }
        });
      } finally {
        for (const draw of draws) {
          draw.sample?.close();
          draw.image?.close();
        }
        for (const [id, image] of ctxData.src.images) {
          if (
            !plans.some((p) => p.clip.assetId === id && f + 1 >= p.startFrame && f + 1 < p.endFrame)
          ) {
            image.close();
            ctxData.src.images.delete(id);
          }
        }
      }
    },
    async close(): Promise<void> {
      for (const p of plans) {
        if (p.gen) {
          try {
            await p.gen.return(undefined);
          } catch {
            /* already done */
          }
        }
      }
    }
  };
}

/** Mix all non-muted clips that have decoded audio into one stereo buffer, or null. */
export async function mixAudio(
  clips: ExportClip[],
  buffers: Map<string, AudioBuffer>,
  totalDuration: number,
  shouldCancel: () => boolean = () => false,
  signal?: AbortSignal
): Promise<AudioBuffer | null> {
  if (shouldCancel() || signal?.aborted) throw new ExportCanceled();
  if (!Number.isFinite(totalDuration) || totalDuration < 0)
    throw new Error('Invalid export duration');
  const usable = audibleClips(clips, 0, totalDuration).filter((c) => buffers.has(c.assetId));
  if (!usable.length) return null;

  const SR = 48000;
  const octx = new OfflineAudioContext(2, Math.max(1, Math.ceil(totalDuration * SR)), SR);
  const master = octx.createGain();
  master.connect(octx.destination);
  try {
    for (const c of usable) {
      if (shouldCancel()) throw new ExportCanceled();
      // Do not prepare audio beyond the fixed sequence end. Keep the original
      // in-point so a negative timeline start still crops the correct source time.
      const outPoint = Math.min(c.out, c.in + (totalDuration - c.trackStart) * c.speed);
      const region = await prepareAudioRegion(
        buffers.get(c.assetId)!,
        c.in,
        outPoint,
        c.speed,
        signal,
        c.pitchSemitones ?? 0
      );
      if (shouldCancel()) throw new ExportCanceled();
      if (!region) continue;
      const node = octx.createBufferSource();
      node.buffer = region.buffer;
      const gain = octx.createGain();
      gain.gain.value = c.gain;
      node.connect(gain);
      connectStereoLevels(octx, gain, master, c.leftGain, c.rightGain);
      const elapsed = Math.max(0, -c.trackStart);
      if (elapsed >= region.duration) continue;
      node.start(Math.max(0, c.trackStart), region.offset + elapsed, region.duration - elapsed);
    }
    const result = await octx.startRendering();
    if (shouldCancel() || signal?.aborted) throw new ExportCanceled();
    return result;
  } catch (error) {
    if (shouldCancel() || signal?.aborted) throw new ExportCanceled();
    throw error;
  }
}

// Yield a macrotask so the export (which runs on the main thread — OfflineAudioContext
// isn't available in a worker) doesn't fully starve the UI. Prefers scheduler.yield
// (no clamp); falls back to a reused MessageChannel hop (also unclamped, unlike
// setTimeout's 4 ms). Only one yield is ever pending at a time (the loop awaits it).
function yieldToUI(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return sched?.yield ? sched.yield() : new Promise((resolve) => setTimeout(resolve, 0));
}

/** JS-heap usage string (Chrome-only) for diagnostics — flags runaway memory growth. */
function heapStr(): string {
  const m = (
    performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }
  ).memory;
  return m
    ? ` · heap ${(m.usedJSHeapSize / 1048576) | 0}/${(m.jsHeapSizeLimit / 1048576) | 0} MB`
    : '';
}

/**
 * Drive the per-frame render loop, reporting progress + ETA. ETA uses an EMA of recent
 * frame times (early frames are unrepresentative); `tailSec` covers the finalize tail.
 * Yields to the UI roughly every 24 ms of work so the page stays responsive during export.
 *
 * Emits a ~1 Hz heartbeat (frame index, fps, render/encode split, heap) and a warning on
 * any single very slow frame, so a stuck/crawling export shows WHERE it stalls in the
 * console — the end-of-encode summary never prints if the export never finishes.
 */
async function runFrameLoop(
  totalFrames: number,
  frameDur: number,
  videoPct: number,
  tailSec: number,
  onProgress: ExportOptions['onProgress'],
  shouldCancel: () => boolean,
  renderFrame: (f: number, t: number) => Promise<void>,
  onCancel: () => Promise<void>,
  label = ''
) {
  let emaFrameMs = 0;
  const loopStart = performance.now();
  let lastTick = loopStart;
  let lastYield = loopStart;
  let lastLog = loopStart;
  let etaAnchor: number | null = null; // smoothed ETA (s) captured at the last refresh
  let etaAnchorAt = 0; // performance.now() when it was captured
  for (let f = 0; f < totalFrames; f++) {
    if (shouldCancel()) {
      await onCancel();
      throw new ExportCanceled();
    }
    await renderFrame(f, f * frameDur);

    const now = performance.now();
    const frameMs = now - lastTick;
    // Slow EMA (α=0.1) so one slow/fast frame barely moves the estimate.
    emaFrameMs = emaFrameMs === 0 ? frameMs : emaFrameMs * 0.9 + frameMs * 0.1;
    lastTick = now;
    const done = f + 1;

    // ETA: re-anchor from the smoothed estimate at most ~once/second, then count down by
    // real elapsed time between anchors. The number stays steady (no per-frame jitter) but
    // still ticks down smoothly; the progress % keeps updating every frame.
    if (done >= 3 && (etaAnchor === null || now - etaAnchorAt > 1000)) {
      etaAnchor = (emaFrameMs * (totalFrames - done)) / 1000 + tailSec;
      etaAnchorAt = now;
    }
    const eta = etaAnchor === null ? null : Math.max(0, etaAnchor - (now - etaAnchorAt) / 1000);
    onProgress(Math.round((done / totalFrames) * videoPct), eta);

    // ── Diagnostics ──
    if (frameMs > 750)
      console.warn(`[Exporter] ${label} slow frame ${f}: ${frameMs | 0} ms (render+encode)`);
    if (now - lastLog > 1000) {
      const fps = (done / ((now - loopStart) / 1000)).toFixed(1);
      console.log(`[Exporter] ${label} …${done}/${totalFrames} frames · ${fps} fps${heapStr()}`);
      lastLog = now;
    }

    if (now - lastYield > 24) {
      await yieldToUI();
      lastYield = performance.now();
    }
  }
}

function frameCounts({ frameRate, totalDuration }: ExportOptions) {
  return {
    frameDur: 1 / frameRate,
    totalFrames: Math.max(1, Math.ceil(totalDuration * frameRate))
  };
}

// ── Stage timing (diagnostic) ─────────────────────────────────────────────────────
// Per-export accumulators that reveal whether an export is decode/composite-bound
// (`render`) or encoder-bound (`encode`). Reset + logged once per export in exportTimeline.
function createTimings() {
  const values = {
    setup: 0,
    render: 0,
    sourceDecode: 0,
    imageDecode: 0,
    composition: 0,
    readback: 0,
    encode: 0,
    encoderFinalize: 0,
    audioMix: 0,
    audioAdmission: 0,
    packetMux: 0,
    packetRead: 0,
    finalize: 0,
    frames: 0
  };
  type Stage = Exclude<keyof typeof values, 'frames'>;
  return {
    values,
    timeSync<T>(key: Stage, fn: () => T): T {
      const start = performance.now();
      try {
        return fn();
      } finally {
        values[key] += performance.now() - start;
      }
    },
    async time<T>(key: Stage, fn: () => Promise<T>): Promise<T> {
      const start = performance.now();
      try {
        return await fn();
      } finally {
        values[key] += performance.now() - start;
      }
    }
  };
}

// ── Encoder strategies ──────────────────────────────────────────────────────────

interface Encoder {
  readonly label: string;
  encode(ctx: EncodeContext): Promise<Blob>;
}

/**
 * Software H.264 (minih264 WASM) for browsers with no native AVC encoder, or whose
 * native output is unusable. Encodes a video-only MP4 frame by frame, then stream-copies
 * it into a fresh MP4 alongside an AAC audio track.
 */
class SoftwareMp4Encoder implements Encoder {
  readonly label = 'software mp4 (minih264)';

  async encode(ctx: EncodeContext): Promise<Blob> {
    const setupStarted = performance.now();
    const { opts, hasAudio } = ctx;
    const { width, height, frameRate, quality, onProgress, shouldCancel } = opts;
    const { frameDur, totalFrames } = frameCounts(opts);

    // Validate the audio path BEFORE the (expensive) render so a dead AAC encoder falls back
    // to WebM immediately rather than after encoding every frame. Force the software AAC
    // encoder — this all-software fallback must not inherit a flaky native AAC.
    if (hasAudio) await ensureAac(true, ctx.audioBitrate);

    const enc = await createRawH264Encoder(
      width,
      height,
      frameRate,
      ctx.videoBitrate / 1000,
      softwareH264Speed(quality)
    );
    console.log(
      `[Exporter] ${this.label} starting · ${enc.width}×${enc.height} · minih264 speed=${softwareH264Speed(quality)} · ${totalFrames} frames`
    );
    const canvas = new OffscreenCanvas(enc.width, enc.height);
    const c2d = canvas.getContext('2d', { willReadFrequently: true })!;
    const comp = createCompositor(ctx, frameDur, totalFrames);
    ctx.timing.values.setup += performance.now() - setupStarted;
    let videoMp4: Uint8Array;
    try {
      await runFrameLoop(
        totalFrames,
        frameDur,
        88,
        1.5,
        onProgress,
        shouldCancel,
        async (f) => {
          await ctx.timing.time('render', () => comp.renderFrame(f, c2d, enc.width, enc.height));
          const px = ctx.timing.timeSync(
            'readback',
            () => c2d.getImageData(0, 0, enc.width, enc.height).data
          );
          ctx.timing.timeSync('encode', () => {
            enc.addFrame(new Uint8Array(px.buffer, px.byteOffset, px.byteLength));
          });
          ctx.timing.values.frames++;
        },
        async () => {
          enc.cancel();
        },
        this.label
      );
      videoMp4 = ctx.timing.timeSync('encoderFinalize', () => enc.finish());
      if (
        opts.destination &&
        videoMp4.byteLength * 1.02 + 16 * 1024 ** 2 > opts.destination.capacity
      )
        throw new ExportError(
          'size-limit',
          'Software MP4 intermediate exceeds destination capacity'
        );
    } catch (err) {
      enc.cancel();
      throw err;
    } finally {
      await comp.close();
    }

    onProgress(90, null);
    // AAC was already validated + registered (software, forced) before the render above.
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: opts.destination?.disk ? false : 'in-memory' }),
      target: opts.destination ? await opts.destination.open() : new BufferTarget()
    });
    const video = new EncodedVideoPacketSource('avc');
    output.addVideoTrack(video);
    let audioFailure: unknown;
    const accountAudio = (packet: { byteLength: number }) => {
      try {
        opts.destination?.accountPayload(packet.byteLength);
      } catch (error) {
        audioFailure ??= error;
        void Promise.resolve()
          .then(() => output.cancel())
          .catch(() => {});
      }
    };
    const audio = opts.copyAudioPlan
      ? new EncodedAudioPacketSource(opts.copyAudioPlan.audioCodec!)
      : hasAudio
        ? new AudioBufferSource({
            codec: 'aac',
            bitrate: ctx.audioBitrate,
            onEncodedPacket: accountAudio
          })
        : null;
    if (audio) output.addAudioTrack(audio);
    let input: Input | undefined;
    try {
      await output.start();

      // finish() returns a tightly sized copy from the WASM heap, so reuse its backing
      // ArrayBuffer instead of duplicating the entire encoded video before remuxing.
      const ab =
        videoMp4.byteOffset === 0 && videoMp4.byteLength === videoMp4.buffer.byteLength
          ? (videoMp4.buffer as ArrayBuffer)
          : (videoMp4.buffer.slice(
              videoMp4.byteOffset,
              videoMp4.byteOffset + videoMp4.byteLength
            ) as ArrayBuffer);
      input = new Input({ source: new BufferSource(ab), formats: ALL_FORMATS });
      const vt = await input.getPrimaryVideoTrack();
      if (!vt) throw new Error('software encoder produced no readable video track');
      const sink = new EncodedPacketSink(vt);
      const meta = { decoderConfig: (await vt.getDecoderConfig()) ?? undefined };
      let first = true;
      const packets = sink.packets();
      try {
        while (true) {
          const next = await ctx.timing.time('packetRead', () => packets.next());
          if (next.done) break;
          const pkt = next.value;
          if (shouldCancel()) {
            await output.cancel();
            throw new ExportCanceled();
          }
          opts.destination?.accountPayload(pkt.byteLength);
          await ctx.timing.time('packetMux', () => video.add(pkt, first ? meta : undefined));
          first = false;
        }
      } finally {
        await packets.return(undefined);
      }
      video.close();
      if (audio instanceof EncodedAudioPacketSource && opts.copyAudioPlan) {
        const packets = copyPackets(
          opts.copyAudioPlan,
          opts.copyAudioPlan.audioSegments,
          false,
          opts.signal ?? new AbortController().signal
        );
        try {
          while (true) {
            const next = await ctx.timing.time('packetRead', () => packets.next());
            if (next.done) break;
            const { packet, config } = next.value;
            if (shouldCancel()) throw new ExportCanceled();
            opts.destination?.accountPayload(packet.byteLength);
            await ctx.timing.time('audioAdmission', () =>
              audio.add(
                packet,
                config ? { decoderConfig: config as AudioDecoderConfig } : undefined
              )
            );
          }
        } finally {
          await packets.return(undefined);
        }
        audio.close();
      } else if (audio instanceof AudioBufferSource && ctx.audioWindows) {
        onProgress(95, 0);
        while (true) {
          const next = await ctx.timing.time('audioMix', () => ctx.audioWindows!.next());
          if (next.done) break;
          if (shouldCancel()) throw new ExportCanceled();
          await ctx.timing.time('audioAdmission', () => audio.add(next.value));
        }
        audio.close();
      }

      onProgress(99, 0);
      await ctx.timing.time('finalize', () => output.finalize());
      if (audioFailure) throw audioFailure;
      onProgress(100, 0);
      checkExport(opts.signal);
      return opts.destination
        ? new Blob([], { type: 'video/mp4' })
        : new Blob([(output.target as BufferTarget).buffer!], { type: 'video/mp4' });
    } catch (error) {
      if (audioFailure) throw audioFailure;
      throw error;
    } finally {
      input?.dispose();
      if (output.state !== 'finalized') await output.cancel().catch(() => {});
    }
  }
}

// ── Entry point ─────────────────────────────────────────────────────────────────

async function exportSoftwareTimeline(opts: ExportOptions): Promise<Blob> {
  // Encoders require even dimensions (minih264 + AVC). Round once so every path agrees.
  opts = { ...opts, width: Math.max(2, opts.width & ~1), height: Math.max(2, opts.height & ~1) };

  const videoClips = opts.clips.filter((c) => c.trackKind === 'video');
  const hasAudio = opts.copyAudioPlan
    ? true
    : audibleClips(opts.clips, 0, opts.totalDuration).some((clip) =>
        opts.audioBuffers.has(clip.assetId)
      );
  const audioWindows = opts.copyAudioPlan
    ? undefined
    : (opts.audioWindows ??
      (hasAudio
        ? exportAudioWindows(
            opts.clips,
            opts.audioBuffers,
            opts.totalDuration,
            opts.signal ?? new AbortController().signal
          )
        : undefined));
  const ownsAudioWindows = !!audioWindows && audioWindows !== opts.audioWindows;
  const setupStarted = performance.now();
  const src = await prepareVideoSources(videoClips, opts.files);
  try {
    const rates =
      opts.quality === 'source'
        ? await loadSourceRates(
            videoClips.filter(
              (c) =>
                c.trackStart < opts.totalDuration && c.trackStart + (c.out - c.in) / c.speed > 0
            ),
            opts.files
          )
        : new Map();
    const resolved = resolveVideoBitrate(
      opts.width,
      opts.height,
      opts.frameRate,
      opts.quality,
      videoClips,
      opts.totalDuration,
      rates
    );
    const resolvedAudio = resolveAudioBitrate(opts.quality, opts.clips, opts.totalDuration, rates);
    const ctx: EncodeContext = {
      opts,
      videoClips,
      src,
      hasAudio,
      audioWindows,
      videoBitrate: resolved.bitrate,
      audioBitrate: resolvedAudio.bitrate,
      timing: createTimings()
    };
    const sourceSetupMs = performance.now() - setupStarted;

    const chain: Encoder[] = [new SoftwareMp4Encoder()];
    const { totalFrames } = frameCounts(opts);
    console.log(
      `[Exporter] export ${opts.width}×${opts.height} @${opts.frameRate}fps · ${totalFrames} frames · ${videoClips.length} video clip(s) · audio ${opts.copyAudioPlan ? 'copied' : hasAudio ? 'yes' : 'no'}${heapStr()} · format ${opts.format} → ${chain.map((e) => e.label).join(' → ')}`
    );

    const failures = opts.failures ?? [];
    let lastErr: unknown;
    for (const encoder of chain) {
      try {
        ctx.timing = createTimings();
        ctx.timing.values.setup = sourceSetupMs;
        const _t = ctx.timing.values;
        const t0 = performance.now();
        const blob = await encoder.encode(ctx);
        const total = performance.now() - t0;
        const fps = _t.frames > 0 ? (_t.frames / (total / 1000)).toFixed(1) : '—';
        console.log(
          `[Exporter] ${encoder.label}: ${total | 0}ms total · render(decode+composite) ${_t.render | 0}ms · encode ${_t.encode | 0}ms · finalize ${_t.finalize | 0}ms · ${_t.frames} frames (${fps} fps)`
        );
        return blob;
      } catch (err) {
        if (err instanceof ExportCanceled || opts.signal?.aborted) throw err;
        if (!codecFailure(err) && !encoder.label.includes('software')) throw err;
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        failures.push(`${encoder.label}: ${msg}`);
        console.warn(`[Exporter] ${encoder.label} failed — trying next`, err);
      } finally {
        const labels = {
          setup: 'Source/software encoder setup',
          sourceDecode: 'Source frame decode wait (summed)',
          imageDecode: 'Image decode wait',
          composition: 'Canvas composition (draw calls)',
          readback: 'Canvas pixel readback',
          encode: 'Software video encoding',
          encoderFinalize: 'Software encoder finalization',
          audioMix: 'Audio window preparation',
          audioAdmission: 'Audio encoder/mux admission',
          packetMux: 'Encoded video mux admission',
          packetRead: 'Encoded packet read wait',
          finalize: 'Mux finalization'
        } as const;
        for (const stage of Object.keys(labels) as (keyof typeof labels)[]) {
          const ms = ctx.timing.values[stage];
          if (ms > 0) {
            try {
              opts.onTiming?.(labels[stage], ms);
            } catch {
              // Diagnostics must not change the export result.
            }
          }
        }
      }
    }
    throw lastErr ?? new Error('no encoder available');
  } finally {
    if (ownsAudioWindows) await audioWindows?.return(undefined);
    for (const image of src.images.values()) image.close();
    for (const input of src.inputs) input.dispose();
  }
}

/** Explicit, memory-heavy fallback. The native pipeline never enters it for Auto. */
export async function executeSoftwareMp4(opts: ExportOptions): Promise<void> {
  try {
    await exportSoftwareTimeline({ ...opts, format: 'mp4', forceSoftwareH264: true });
  } catch (error) {
    if (error instanceof ExportError) throw error;
    if (error instanceof ExportCanceled || opts.signal?.aborted)
      throw new ExportError('canceled', 'Export canceled');
    throw new ExportError('codec', `Software MP4 failed: ${String(error)}`, { cause: error });
  }
}

/** Compatibility entry point for callers that require a downloadable Blob. All native
 * exports and estimates use the same immutable planner and transactional executor. */
export async function exportTimeline(opts: ExportOptions): Promise<Blob> {
  if (opts.forceSoftwareH264) return exportSoftwareTimeline(opts);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  opts.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setInterval(() => {
    if (opts.shouldCancel() || opts.signal?.aborted) cancel();
  }, 25);
  try {
    if (opts.shouldCancel() || opts.signal?.aborted) throw new ExportCanceled();
    const plan = await prepareExport(
      {
        clips: opts.clips,
        files: opts.files,
        decodedAudioIds: [...opts.audioBuffers.keys()],
        settings: {
          fps: opts.frameRate,
          quality: opts.quality,
          format: opts.format,
          resolution: 'custom',
          fastConcat: false,
          duration: opts.totalDuration
        },
        width: Math.max(2, opts.width & ~1),
        height: Math.max(2, opts.height & ~1),
        totalDuration: opts.totalDuration,
        filename: 'export'
      },
      controller.signal
    );
    const result = await executeExport(plan, new TransactionalDestination(), {
      signal: controller.signal,
      audioBuffers: opts.audioBuffers,
      worker: false,
      onProgress: opts.onProgress
    });
    if (result.kind !== 'download') throw new Error('Expected buffered export');
    opts.onProgress(100, 0);
    return result.blob;
  } catch (error) {
    if (controller.signal.aborted) throw new ExportCanceled();
    throw error;
  } finally {
    clearInterval(timer);
    opts.signal?.removeEventListener('abort', cancel);
  }
}
