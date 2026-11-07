import { connectStereoLevels } from './stereoLevels.js';
/**
 * Exporter — main-thread, mediabunny-based, single-encode.
 *
 * Composites the timeline onto a 2D OffscreenCanvas and encodes it once. The output
 * format is produced by a chain of `Encoder` strategies tried in order, so a failing
 * path degrades gracefully (e.g. native MP4 → software MP4 → WebM). Runs on the main
 * thread because audio mixing needs OfflineAudioContext (absent in workers).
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
  WebMOutputFormat,
  BufferTarget,
  CanvasSource,
  AudioBufferSource,
  EncodedVideoPacketSource,
  getFirstEncodableVideoCodec,
  canEncodeVideo,
  type VideoCodec,
  type VideoSample
} from 'mediabunny';
import { createRawH264Encoder } from './h264wasm.js';
import { fixAvcMp4IfNeeded } from './avcFix.js';
import { prepareAudioRegion } from './audioRegions.js';
import { audibleClips } from './audioTimeline.js';
import { waitForAudio } from './audioAsync.js';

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
  shouldCancel: () => boolean;
  signal?: AbortSignal;
  /** Force software openh264 even when native AVC is available (escape hatch for
      browsers whose native H.264 output is malformed). */
  forceSoftwareH264?: boolean;
}

export class ExportCanceled extends Error {
  constructor() {
    super('Export canceled');
    this.name = 'ExportCanceled';
  }
}

// ── Encoding parameters ─────────────────────────────────────────────────────────
// openh264 (CPU) speed preset by quality: faster presets for lower quality trade visual
// fidelity for a shorter encode — the software MP4 path's main speed lever (0…10).
function softwareH264Speed(quality: Quality): number {
  return quality === 'high' ? 4 : quality === 'low' ? 9 : 6;
}

// AAC isn't reliably encodable on every browser: some Chrome builds report native AAC
// as supported but throw on encode. Register the WASM AAC encoder (which takes
// PRECEDENCE over native) lazily — `force` always installs it (used by the all-software
// fallback so it can't inherit a flaky native AAC), otherwise only when native is absent.
let softwareAacReady: Promise<void> | null = null;
function registerSoftwareAac(): Promise<void> {
  return (softwareAacReady ??= (async () => {
    try {
      (await import('@mediabunny/aac-encoder')).registerAacEncoder();
    } catch (e) {
      console.warn('[Exporter] AAC encoder registration failed', e);
    }
  })());
}
// A REAL encode probe. canEncodeAudio — even WITH a bitrate — reports configs as supported
// that then throw on the FIRST sample (e.g. Chrome accepting native mp4a.40.2 @ 256 kbps in
// the abstract but rejecting it at encode time). Pushing one tiny buffer through the actual
// encoder is the only reliable test. It costs ~1 ms, so we run it UP FRONT (before the
// multi-second frame render) and never discover a dead audio path only AFTER encoding every
// frame, as a bare canEncodeAudio probe did.
async function aacEncodes(bitrate: number): Promise<boolean> {
  try {
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target: new BufferTarget()
    });
    const audio = new AudioBufferSource({ codec: 'aac', bitrate });
    output.addAudioTrack(audio);
    await output.start();
    await audio.add(new AudioBuffer({ numberOfChannels: 2, length: 4800, sampleRate: 48000 }));
    audio.close();
    await output.finalize();
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensure an AAC encoder that ACTUALLY works is registered, throwing if none can be. Callers
 * MUST invoke this BEFORE their frame loop so a dead audio path fails fast — the encoder
 * chain then falls back to WebM/Opus immediately instead of after a wasted full render.
 * `force` installs the WASM encoder unconditionally (the all-software fallback, which must
 * not inherit a flaky native AAC); otherwise probe native first and only register the WASM
 * encoder (which takes precedence) when native genuinely can't encode the config.
 */
async function ensureAac(force: boolean, bitrate = 256_000): Promise<void> {
  if (!force && (await aacEncodes(bitrate))) return; // native really works
  await registerSoftwareAac(); // install WASM AAC (takes precedence)
  if (!(await aacEncodes(bitrate)))
    throw new Error(
      'no working AAC audio encoder (native rejected the config and the software AAC encoder could not be loaded)'
    );
}

// ── Shared compositing / audio / progress ───────────────────────────────────────

interface VideoSources {
  sinks: Map<string, VideoSampleSink>;
  bitmaps: Map<string, ImageBitmap>;
}

/** Prepared, format-independent inputs shared by every encoder strategy. */
interface EncodeContext {
  opts: ExportOptions; // width/height already rounded to even
  videoClips: ExportClip[];
  src: VideoSources;
  audioBuf: AudioBuffer | null;
  videoBitrate: number;
  audioBitrate: number;
}

/** object-fit: contain rect (letterbox), shared by preview and export. */
function containRect(sw: number, sh: number, dw: number, dh: number) {
  const scale = Math.min(dw / sw, dh / sh);
  const w = sw * scale,
    h = sh * scale;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

async function prepareVideoSources(
  videoClips: ExportClip[],
  files: Map<string, File>
): Promise<VideoSources> {
  const sinks = new Map<string, VideoSampleSink>();
  const bitmaps = new Map<string, ImageBitmap>();
  for (const assetId of new Set(videoClips.map((c) => c.assetId))) {
    const file = files.get(assetId);
    if (!file) {
      console.warn(`[Exporter] no file for asset ${assetId} — skipping`);
      continue;
    }
    if (videoClips.find((c) => c.assetId === assetId)?.kind === 'image') {
      bitmaps.set(assetId, await createImageBitmap(file));
    } else {
      const vt = await new Input({
        source: new BlobSource(file),
        formats: ALL_FORMATS
      }).getPrimaryVideoTrack();
      if (vt && (await vt.canDecode())) sinks.set(assetId, new VideoSampleSink(vt));
    }
  }
  return { sinks, bitmaps };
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
  times: number[]; // source timestamps, one per active output frame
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
    const times: number[] = [];
    for (let f = startFrame; f < endFrame; f++) {
      times.push(Math.max(0, clip.in + (f * frameDur - clip.trackStart) * clip.speed));
    }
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

      const draws: { sample?: VideoSample; bitmap?: ImageBitmap }[] = [];
      for (const p of active) {
        if (p.clip.kind === 'image') {
          draws.push({ bitmap: ctxData.src.bitmaps.get(p.clip.assetId) });
        } else {
          const sink = ctxData.src.sinks.get(p.clip.assetId);
          if (!sink) continue;
          p.gen ??= sink.samplesAtTimestamps(p.times);
          let res: IteratorResult<VideoSample | null, void>;
          try {
            res = await p.gen.next();
          } catch (err) {
            console.error(
              `[Exporter] decode failed · clip ${p.clip.clipId} (asset ${p.clip.assetId}) frame ${f}`,
              err
            );
            throw err;
          }
          if (res.value) draws.push({ sample: res.value });
        }
      }

      c2d.fillStyle = '#000';
      c2d.fillRect(0, 0, w, h);
      for (const d of draws) {
        if (d.bitmap) {
          const r = containRect(d.bitmap.width, d.bitmap.height, w, h);
          c2d.drawImage(d.bitmap, r.x, r.y, r.w, r.h);
        } else if (d.sample) {
          const r = containRect(d.sample.displayWidth, d.sample.displayHeight, w, h);
          d.sample.draw(c2d, r.x, r.y, r.w, r.h);
          d.sample.close();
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
    const result = await waitForAudio(octx.startRendering(), signal);
    if (shouldCancel()) throw new ExportCanceled();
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
let _yieldChannel: MessageChannel | null = null;
let _yieldResolve: (() => void) | null = null;
function yieldToUI(): Promise<void> {
  const sched = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (sched?.yield) return sched.yield();
  if (!_yieldChannel) {
    _yieldChannel = new MessageChannel();
    _yieldChannel.port1.onmessage = () => {
      const r = _yieldResolve;
      _yieldResolve = null;
      r?.();
    };
  }
  return new Promise<void>((resolve) => {
    _yieldResolve = resolve;
    _yieldChannel!.port2.postMessage(null);
  });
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
      console.log(
        `[Exporter] ${label} …${done}/${totalFrames} frames · ${fps} fps · render ${_t.render | 0} ms · encode ${_t.encode | 0} ms${heapStr()}`
      );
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
const _t = { render: 0, encode: 0, finalize: 0, frames: 0 };
function _resetTimings() {
  _t.render = 0;
  _t.encode = 0;
  _t.finalize = 0;
  _t.frames = 0;
}
async function _time<T>(key: 'render' | 'encode' | 'finalize', fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    _t[key] += performance.now() - start;
  }
}

// ── Encoder strategies ──────────────────────────────────────────────────────────

interface Encoder {
  readonly label: string;
  encode(ctx: EncodeContext): Promise<Blob>;
}

/**
 * Native WebCodecs encode (mediabunny CanvasSource): VP9/Opus for WebM, H.264/AAC for
 * MP4. MP4 output is passed through fixAvcMp4IfNeeded to repair Firefox's malformed avcC.
 */
class CanvasEncoder implements Encoder {
  constructor(
    private readonly container: Container,
    private readonly preferHardware = false
  ) {}
  get label() {
    return `native ${this.container}${this.preferHardware ? ' (prefer hardware)' : ''}`;
  }

  async encode(ctx: EncodeContext): Promise<Blob> {
    const { opts, audioBuf } = ctx;
    const { width, height, onProgress, shouldCancel } = opts;
    const { frameDur, totalFrames } = frameCounts(opts);
    const isMp4 = this.container === 'mp4';

    const videoCodec: VideoCodec = isMp4
      ? 'avc'
      : ((await getFirstEncodableVideoCodec(['vp9', 'vp8', 'av1'], { width, height })) ?? 'vp9');
    const audioCodec = isMp4 ? 'aac' : 'opus';

    const output = new Output({
      // fastStart writes the moov atom first — many players reject an avc1 MP4 without it.
      format: isMp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
      target: new BufferTarget()
    });
    const canvas = new OffscreenCanvas(width, height);
    const c2d = canvas.getContext('2d')!;
    const video = new CanvasSource(canvas, {
      codec: videoCodec,
      bitrate: ctx.videoBitrate,
      hardwareAcceleration: this.preferHardware ? 'prefer-hardware' : undefined
    });
    output.addVideoTrack(video);

    if (audioBuf && audioCodec === 'aac') await ensureAac(false, ctx.audioBitrate);
    const audio = audioBuf
      ? new AudioBufferSource({ codec: audioCodec, bitrate: ctx.audioBitrate })
      : null;
    if (audio) output.addAudioTrack(audio);
    await output.start();
    console.log(
      `[Exporter] ${this.label} starting · ${width}×${height} · ${videoCodec}${audio ? '+' + audioCodec : ' (no audio)'} · ${(ctx.videoBitrate / 1e6).toFixed(1)} Mbps · ${totalFrames} frames`
    );

    const comp = createCompositor(ctx, frameDur, totalFrames);
    try {
      await runFrameLoop(
        totalFrames,
        frameDur,
        audio ? 90 : 98,
        audio ? 1.5 : 0.3,
        onProgress,
        shouldCancel,
        async (f, t) => {
          await _time('render', () => comp.renderFrame(f, c2d, width, height));
          await _time('encode', () => video.add(t, frameDur));
          _t.frames++;
        },
        () => output.cancel(),
        this.label
      );
    } finally {
      await comp.close();
    }
    video.close();
    if (audio && audioBuf) {
      onProgress(95, 0);
      await audio.add(audioBuf);
      audio.close();
    }

    onProgress(99, 0);
    await _time('finalize', () => output.finalize());
    const blob = new Blob([(output.target as BufferTarget).buffer!], {
      type: isMp4 ? 'video/mp4' : 'video/webm'
    });
    onProgress(100, 0);
    return isMp4 ? fixAvcMp4IfNeeded(blob) : blob;
  }
}

/**
 * Software H.264 (openh264 WASM) for browsers with no native AVC encoder, or whose
 * native output is unusable. Encodes a video-only MP4 frame by frame, then stream-copies
 * it into a fresh MP4 alongside an AAC audio track.
 */
class SoftwareMp4Encoder implements Encoder {
  readonly label = 'software mp4 (openh264)';

  async encode(ctx: EncodeContext): Promise<Blob> {
    const { opts, audioBuf } = ctx;
    const { width, height, frameRate, quality, onProgress, shouldCancel } = opts;
    const { frameDur, totalFrames } = frameCounts(opts);

    // Validate the audio path BEFORE the (expensive) render so a dead AAC encoder falls back
    // to WebM immediately rather than after encoding every frame. Force the software AAC
    // encoder — this all-software fallback must not inherit a flaky native AAC.
    if (audioBuf) await ensureAac(true, ctx.audioBitrate);

    const enc = await createRawH264Encoder(
      width,
      height,
      frameRate,
      ctx.videoBitrate / 1000,
      softwareH264Speed(quality)
    );
    console.log(
      `[Exporter] ${this.label} starting · ${enc.width}×${enc.height} · openh264 speed=${softwareH264Speed(quality)} · ${totalFrames} frames`
    );
    const canvas = new OffscreenCanvas(enc.width, enc.height);
    const c2d = canvas.getContext('2d', { willReadFrequently: true })!;
    const comp = createCompositor(ctx, frameDur, totalFrames);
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
          await _time('render', () => comp.renderFrame(f, c2d, enc.width, enc.height));
          await _time('encode', async () => {
            const px = c2d.getImageData(0, 0, enc.width, enc.height).data;
            enc.addFrame(new Uint8Array(px.buffer, px.byteOffset, px.byteLength));
          });
          _t.frames++;
        },
        async () => {
          enc.cancel();
        },
        this.label
      );
      videoMp4 = enc.finish();
    } catch (err) {
      enc.cancel();
      throw err;
    } finally {
      await comp.close();
    }

    onProgress(90, null);
    // AAC was already validated + registered (software, forced) before the render above.
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
      target: new BufferTarget()
    });
    const video = new EncodedVideoPacketSource('avc');
    output.addVideoTrack(video);
    const audio = audioBuf
      ? new AudioBufferSource({ codec: 'aac', bitrate: ctx.audioBitrate })
      : null;
    if (audio) output.addAudioTrack(audio);
    await output.start();

    const ab = videoMp4.buffer.slice(
      videoMp4.byteOffset,
      videoMp4.byteOffset + videoMp4.byteLength
    );
    const vt = await new Input({
      source: new BufferSource(ab),
      formats: ALL_FORMATS
    }).getPrimaryVideoTrack();
    if (!vt) throw new Error('software encoder produced no readable video track');
    const sink = new EncodedPacketSink(vt);
    const meta = { decoderConfig: (await vt.getDecoderConfig()) ?? undefined };
    let first = true;
    for await (const pkt of sink.packets()) {
      if (shouldCancel()) {
        await output.cancel();
        throw new ExportCanceled();
      }
      await video.add(pkt, first ? meta : undefined);
      first = false;
    }
    video.close();
    if (audio && audioBuf) {
      onProgress(95, 0);
      await audio.add(audioBuf);
      audio.close();
    }

    onProgress(99, 0);
    await output.finalize();
    onProgress(100, 0);
    return new Blob([(output.target as BufferTarget).buffer!], { type: 'video/mp4' });
  }
}

const webmHardware = new CanvasEncoder('webm', true);
const webm = new CanvasEncoder('webm');
const nativeMp4Hardware = new CanvasEncoder('mp4', true);
const nativeMp4 = new CanvasEncoder('mp4');
const softwareMp4 = new SoftwareMp4Encoder();

/** Ordered encoder chain for the requested format; later entries are graceful fallbacks. */
async function selectChain(opts: ExportOptions): Promise<Encoder[]> {
  if (opts.format === 'webm') return [webmHardware, webm];
  const nativeAvc =
    !opts.forceSoftwareH264 &&
    (await canEncodeVideo('avc', { width: opts.width, height: opts.height }).catch(() => false));
  if (nativeAvc) return [nativeMp4Hardware, nativeMp4, softwareMp4, webmHardware, webm];
  // No usable native H.264: explicit MP4 tries software; Auto uses WebM.
  return opts.format === 'mp4' ? [softwareMp4, webmHardware, webm] : [webmHardware, webm];
}

// ── Entry point ─────────────────────────────────────────────────────────────────

export async function exportTimeline(opts: ExportOptions): Promise<Blob> {
  // Encoders require even dimensions (openh264 + AVC). Round once so every path agrees.
  opts = { ...opts, width: Math.max(2, opts.width & ~1), height: Math.max(2, opts.height & ~1) };

  const videoClips = opts.clips.filter((c) => c.trackKind === 'video');
  const audioBuf = await mixAudio(
    opts.clips,
    opts.audioBuffers,
    opts.totalDuration,
    opts.shouldCancel,
    opts.signal
  );
  const src = await prepareVideoSources(videoClips, opts.files);
  const rates =
    opts.quality === 'source'
      ? await loadSourceRates(
          videoClips.filter(
            (c) => c.trackStart < opts.totalDuration && c.trackStart + (c.out - c.in) / c.speed > 0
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
    audioBuf,
    videoBitrate: resolved.bitrate,
    audioBitrate: resolvedAudio.bitrate
  };

  const chain = await selectChain(opts);
  const { totalFrames } = frameCounts(opts);
  console.log(
    `[Exporter] export ${opts.width}×${opts.height} @${opts.frameRate}fps · ${totalFrames} frames · ${videoClips.length} video clip(s) · audio ${audioBuf ? 'yes' : 'no'}${heapStr()} · format ${opts.format} → ${chain.map((e) => e.label).join(' → ')}`
  );

  _lastFailures = [];
  try {
    let lastErr: unknown;
    for (const encoder of chain) {
      try {
        _resetTimings();
        const t0 = performance.now();
        const blob = await encoder.encode(ctx);
        const total = performance.now() - t0;
        const fps = _t.frames > 0 ? (_t.frames / (total / 1000)).toFixed(1) : '—';
        console.log(
          `[Exporter] ${encoder.label}: ${total | 0}ms total · render(decode+composite) ${_t.render | 0}ms · encode ${_t.encode | 0}ms · finalize ${_t.finalize | 0}ms · ${_t.frames} frames (${fps} fps)`
        );
        return blob;
      } catch (err) {
        if (err instanceof ExportCanceled) throw err;
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        _lastFailures.push(`${encoder.label}: ${msg}`);
        console.warn(`[Exporter] ${encoder.label} failed — trying next`, err);
      }
    }
    throw lastErr ?? new Error('no encoder available');
  } finally {
    for (const b of src.bitmaps.values()) b.close();
  }
}

// Encoder failures from the most recent export (the ones that were tried before the
// one that succeeded). Lets the UI explain why a requested MP4 fell back to WebM.
let _lastFailures: string[] = [];
export function lastExportFailures(): string {
  return _lastFailures.join('; ');
}
