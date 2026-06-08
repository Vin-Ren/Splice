/**
 * Exporter — main-thread, mediabunny-based, single-encode.
 *
 * Composites the timeline onto a 2D OffscreenCanvas and encodes it once. The output
 * format is produced by a chain of `Encoder` strategies tried in order, so a failing
 * path degrades gracefully (e.g. native MP4 → software MP4 → WebM). Runs on the main
 * thread because audio mixing needs OfflineAudioContext (absent in workers).
 */
import {
  Input, BlobSource, BufferSource, ALL_FORMATS, VideoSampleSink, EncodedPacketSink,
  Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget,
  CanvasSource, AudioBufferSource, EncodedVideoPacketSource,
  getFirstEncodableVideoCodec, canEncodeVideo, canEncodeAudio,
  type VideoCodec,
} from 'mediabunny';
import { createRawH264Encoder } from './h264wasm.js';
import { fixAvcMp4IfNeeded } from './avcFix.js';

export type Quality = 'high' | 'medium' | 'low';
export type Container = 'mp4' | 'webm';

export interface ExportClip {
  clipId: string;
  assetId: string;
  kind: 'video' | 'audio' | 'image';
  trackKind: 'video' | 'audio';
  trackIndex: number; // 0 = front-most
  trackStart: number;
  in: number;
  out: number;
  speed: number;
  gain: number;
  muted: boolean;
}

export interface ExportOptions {
  width: number;
  height: number;
  frameRate: number;
  totalDuration: number;
  quality: Quality;
  format: 'auto' | Container;
  clips: ExportClip[];
  files: Map<string, File>;                // assetId → raw media (video/image)
  audioBuffers: Map<string, AudioBuffer>;  // assetId → decoded audio
  onProgress: (pct: number, etaSec: number | null) => void;
  shouldCancel: () => boolean;
  /** Force software openh264 even when native AVC is available (escape hatch for
      browsers whose native H.264 output is malformed). */
  forceSoftwareH264?: boolean;
}

export class ExportCanceled extends Error {
  constructor() { super('Export canceled'); this.name = 'ExportCanceled'; }
}

// ── Encoding parameters ─────────────────────────────────────────────────────────
// Explicit bitrates (a bits-per-pixel budget) instead of mediabunny's QUALITY_*
// presets, which produced visibly soft, too-small files.
function videoBitrate(width: number, height: number, fps: number, quality: Quality): number {
  const bpp = quality === 'high' ? 0.15 : quality === 'medium' ? 0.08 : 0.045;
  const bps = width * height * Math.max(1, fps) * bpp;
  return Math.round(Math.min(120_000_000, Math.max(1_000_000, bps)));
}
function audioBitrate(quality: Quality): number {
  return quality === 'high' ? 256_000 : quality === 'medium' ? 160_000 : 96_000;
}

// AAC isn't reliably encodable on every browser: some Chrome builds report native AAC
// as supported but throw on encode. Register the WASM AAC encoder (which takes
// PRECEDENCE over native) lazily — `force` always installs it (used by the all-software
// fallback so it can't inherit a flaky native AAC), otherwise only when native is absent.
let softwareAacReady: Promise<void> | null = null;
function registerSoftwareAac(): Promise<void> {
  return (softwareAacReady ??= (async () => {
    try { (await import('@mediabunny/aac-encoder')).registerAacEncoder(); }
    catch (e) { console.warn('[Exporter] AAC encoder registration failed', e); }
  })());
}
async function ensureAac(force: boolean): Promise<void> {
  if (force) return registerSoftwareAac();
  if (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000 }).catch(() => false)) return;
  return registerSoftwareAac();
}

// ── Shared compositing / audio / progress ───────────────────────────────────────

interface VideoSources {
  sinks: Map<string, VideoSampleSink>;
  bitmaps: Map<string, ImageBitmap>;
}

/** Prepared, format-independent inputs shared by every encoder strategy. */
interface EncodeContext {
  opts: ExportOptions;        // width/height already rounded to even
  videoClips: ExportClip[];
  src: VideoSources;
  audioBuf: AudioBuffer | null;
}

/** object-fit: contain rect (letterbox), shared by preview and export. */
function containRect(sw: number, sh: number, dw: number, dh: number) {
  const scale = Math.min(dw / sw, dh / sh);
  const w = sw * scale, h = sh * scale;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

async function prepareVideoSources(videoClips: ExportClip[], files: Map<string, File>): Promise<VideoSources> {
  const sinks = new Map<string, VideoSampleSink>();
  const bitmaps = new Map<string, ImageBitmap>();
  for (const assetId of new Set(videoClips.map((c) => c.assetId))) {
    const file = files.get(assetId);
    if (!file) { console.warn(`[Exporter] no file for asset ${assetId} — skipping`); continue; }
    if (videoClips.find((c) => c.assetId === assetId)?.kind === 'image') {
      bitmaps.set(assetId, await createImageBitmap(file));
    } else {
      const vt = await new Input({ source: new BlobSource(file), formats: ALL_FORMATS }).getPrimaryVideoTrack();
      if (vt && (await vt.canDecode())) sinks.set(assetId, new VideoSampleSink(vt));
    }
  }
  return { sinks, bitmaps };
}

/** Composite every clip active at time `t` onto `ctx`, back-to-front and letterboxed. */
async function compositeFrame(ctx: OffscreenCanvasRenderingContext2D, t: number, ctxData: EncodeContext, w: number, h: number) {
  const active = ctxData.videoClips
    .filter((c) => t >= c.trackStart && t < c.trackStart + (c.out - c.in) / c.speed)
    .sort((a, b) => b.trackIndex - a.trackIndex);

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  for (const c of active) {
    const srcTime = c.in + (t - c.trackStart) * c.speed;
    if (c.kind === 'image') {
      const bmp = ctxData.src.bitmaps.get(c.assetId);
      if (bmp) { const r = containRect(bmp.width, bmp.height, w, h); ctx.drawImage(bmp, r.x, r.y, r.w, r.h); }
    } else {
      const sample = await ctxData.src.sinks.get(c.assetId)?.getSample(Math.max(0, srcTime));
      if (sample) { const r = containRect(sample.displayWidth, sample.displayHeight, w, h); sample.draw(ctx, r.x, r.y, r.w, r.h); sample.close(); }
    }
  }
}

/** Mix all non-muted clips that have decoded audio into one stereo buffer, or null. */
async function mixAudio(clips: ExportClip[], buffers: Map<string, AudioBuffer>, totalDuration: number): Promise<AudioBuffer | null> {
  const usable = clips.filter((c) => !c.muted && buffers.has(c.assetId));
  if (!usable.length) return null;

  const SR = 48000;
  const octx = new OfflineAudioContext(2, Math.max(1, Math.ceil(totalDuration * SR)), SR);
  const master = octx.createGain();
  master.connect(octx.destination);
  for (const c of usable) {
    const node = octx.createBufferSource();
    node.buffer = buffers.get(c.assetId)!;
    node.playbackRate.value = c.speed;
    const gain = octx.createGain();
    gain.gain.value = c.gain;
    node.connect(gain).connect(master);
    try { node.start(c.trackStart, c.in, (c.out - c.in) / c.speed); }
    catch (e) { console.warn('[Exporter] audio start failed', e); }
  }
  return octx.startRendering();
}

/**
 * Drive the per-frame render loop, reporting progress + ETA. ETA uses an EMA of recent
 * frame times (early frames are unrepresentative); `tailSec` covers the finalize tail.
 */
async function runFrameLoop(
  totalFrames: number, frameDur: number, videoPct: number, tailSec: number,
  onProgress: ExportOptions['onProgress'], shouldCancel: () => boolean,
  renderFrame: (t: number) => Promise<void>, onCancel: () => Promise<void>,
) {
  let emaFrameMs = 0;
  let lastTick = performance.now();
  for (let f = 0; f < totalFrames; f++) {
    if (shouldCancel()) { await onCancel(); throw new ExportCanceled(); }
    await renderFrame(f * frameDur);

    const now = performance.now();
    emaFrameMs = emaFrameMs === 0 ? now - lastTick : emaFrameMs * 0.8 + (now - lastTick) * 0.2;
    lastTick = now;
    const done = f + 1;
    const eta = done >= 3 ? (emaFrameMs * (totalFrames - done)) / 1000 + tailSec : null;
    onProgress(Math.round((done / totalFrames) * videoPct), eta);
  }
}

function frameCounts({ frameRate, totalDuration }: ExportOptions) {
  return { frameDur: 1 / frameRate, totalFrames: Math.max(1, Math.ceil(totalDuration * frameRate)) };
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
  constructor(private readonly container: Container) {}
  get label() { return `native ${this.container}`; }

  async encode(ctx: EncodeContext): Promise<Blob> {
    const { opts, audioBuf } = ctx;
    const { width, height, frameRate, quality, onProgress, shouldCancel } = opts;
    const { frameDur, totalFrames } = frameCounts(opts);
    const isMp4 = this.container === 'mp4';

    const videoCodec: VideoCodec = isMp4
      ? 'avc'
      : (await getFirstEncodableVideoCodec(['vp9', 'vp8', 'av1'], { width, height })) ?? 'vp9';
    const audioCodec = isMp4 ? 'aac' : 'opus';

    const output = new Output({
      // fastStart writes the moov atom first — many players reject an avc1 MP4 without it.
      format: isMp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
      target: new BufferTarget(),
    });
    const canvas = new OffscreenCanvas(width, height);
    const c2d = canvas.getContext('2d')!;
    const video = new CanvasSource(canvas, { codec: videoCodec, bitrate: videoBitrate(width, height, frameRate, quality) });
    output.addVideoTrack(video);

    if (audioBuf && audioCodec === 'aac') await ensureAac(false);
    const audio = audioBuf ? new AudioBufferSource({ codec: audioCodec, bitrate: audioBitrate(quality) }) : null;
    if (audio) output.addAudioTrack(audio);
    await output.start();

    await runFrameLoop(totalFrames, frameDur, audio ? 90 : 98, audio ? 1.5 : 0.3, onProgress, shouldCancel,
      async (t) => { await compositeFrame(c2d, t, ctx, width, height); await video.add(t, frameDur); },
      () => output.cancel());
    video.close();
    if (audio && audioBuf) { onProgress(95, 0); await audio.add(audioBuf); audio.close(); }

    onProgress(99, 0);
    await output.finalize();
    const blob = new Blob([(output.target as BufferTarget).buffer!], { type: isMp4 ? 'video/mp4' : 'video/webm' });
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

    const enc = await createRawH264Encoder(width, height, frameRate, videoBitrate(width, height, frameRate, quality) / 1000);
    const canvas = new OffscreenCanvas(enc.width, enc.height);
    const c2d = canvas.getContext('2d', { willReadFrequently: true })!;
    let videoMp4: Uint8Array;
    try {
      await runFrameLoop(totalFrames, frameDur, 88, 1.5, onProgress, shouldCancel,
        async (t) => {
          await compositeFrame(c2d, t, ctx, enc.width, enc.height);
          const px = c2d.getImageData(0, 0, enc.width, enc.height).data;
          enc.addFrame(new Uint8Array(px.buffer, px.byteOffset, px.byteLength));
        },
        async () => { enc.cancel(); });
      videoMp4 = enc.finish();
    } catch (err) { enc.cancel(); throw err; }

    onProgress(90, null);
    // Force the software AAC encoder — this is the all-software fallback, so it must not
    // inherit a flaky native AAC that may have just failed the native path.
    if (audioBuf) await ensureAac(true);
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const video = new EncodedVideoPacketSource('avc');
    output.addVideoTrack(video);
    const audio = audioBuf ? new AudioBufferSource({ codec: 'aac', bitrate: audioBitrate(quality) }) : null;
    if (audio) output.addAudioTrack(audio);
    await output.start();

    const ab = videoMp4.buffer.slice(videoMp4.byteOffset, videoMp4.byteOffset + videoMp4.byteLength);
    const vt = await new Input({ source: new BufferSource(ab), formats: ALL_FORMATS }).getPrimaryVideoTrack();
    if (!vt) throw new Error('software encoder produced no readable video track');
    const sink = new EncodedPacketSink(vt);
    const meta = { decoderConfig: (await vt.getDecoderConfig()) ?? undefined };
    let first = true;
    for await (const pkt of sink.packets()) {
      if (shouldCancel()) { await output.cancel(); throw new ExportCanceled(); }
      await video.add(pkt, first ? meta : undefined);
      first = false;
    }
    video.close();
    if (audio && audioBuf) { onProgress(95, 0); await audio.add(audioBuf); audio.close(); }

    onProgress(99, 0);
    await output.finalize();
    onProgress(100, 0);
    return new Blob([(output.target as BufferTarget).buffer!], { type: 'video/mp4' });
  }
}

const webm = new CanvasEncoder('webm');
const nativeMp4 = new CanvasEncoder('mp4');
const softwareMp4 = new SoftwareMp4Encoder();

/** Ordered encoder chain for the requested format; later entries are graceful fallbacks. */
async function selectChain(opts: ExportOptions): Promise<Encoder[]> {
  if (opts.format === 'webm') return [webm];
  const nativeAvc = !opts.forceSoftwareH264
    && await canEncodeVideo('avc', { width: opts.width, height: opts.height }).catch(() => false);
  if (nativeAvc) return [nativeMp4, softwareMp4, webm];
  // No usable native H.264: explicit MP4 uses software; 'auto' stays WebM for speed.
  return opts.format === 'mp4' ? [softwareMp4, webm] : [webm];
}

// ── Entry point ─────────────────────────────────────────────────────────────────

export async function exportTimeline(opts: ExportOptions): Promise<Blob> {
  // Encoders require even dimensions (openh264 + AVC). Round once so every path agrees.
  opts = { ...opts, width: Math.max(2, opts.width & ~1), height: Math.max(2, opts.height & ~1) };

  const videoClips = opts.clips.filter((c) => c.trackKind === 'video');
  const src = await prepareVideoSources(videoClips, opts.files);
  const audioBuf = await mixAudio(opts.clips, opts.audioBuffers, opts.totalDuration);
  const ctx: EncodeContext = { opts, videoClips, src, audioBuf };

  const chain = await selectChain(opts);
  console.log(`[Exporter] ${opts.width}×${opts.height} @${opts.frameRate}fps ${opts.format} → ${chain.map((e) => e.label).join(' → ')}`);

  _lastFailures = [];
  try {
    let lastErr: unknown;
    for (const encoder of chain) {
      try { return await encoder.encode(ctx); }
      catch (err) {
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
