/**
 * Exporter — main-thread, mediabunny-based, single-encode.
 *
 * Runs on the MAIN thread (not the worker) because audio mixing needs
 * OfflineAudioContext, which doesn't exist in Web Workers. The timeline is
 * composited frame-by-frame onto a 2D OffscreenCanvas, then encoded ONCE:
 *
 *   • WebM            → mediabunny CanvasSource (VP9/Opus, native WebCodecs).
 *   • MP4, native AVC → mediabunny CanvasSource (H.264/AAC, native WebCodecs).
 *   • MP4, no AVC enc → software openh264 (h264wasm) → mediabunny re-mux + AAC.
 *
 * AAC is made encodable everywhere via @mediabunny/aac-encoder, so MP4 audio no
 * longer depends on a native AAC encoder. This replaces the old pipeline that
 * encoded a VP9/WebM intermediate and then transcoded the whole file to MP4 with
 * ffmpeg.wasm — a slow, 32 MB, double-encode (quality-losing) path.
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

// Make AAC encodable even on browsers with no native AAC encoder (uses a small WASM
// build of FFmpeg's AAC encoder). IMPORTANT: a registered custom encoder takes
// PRECEDENCE over the browser's native one, so only register when native AAC is
// missing — otherwise we'd force software AAC even on Chrome where native works.
// Dynamically imported so its ~1 MB WASM-in-JS only loads when actually needed.
let _aacReady: Promise<void> | null = null;
function ensureAacEncoder(): Promise<void> {
  if (!_aacReady) {
    _aacReady = (async () => {
      if (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000 }).catch(() => false)) {
        console.log('[Exporter] native AAC encoder available — not registering software AAC');
        return;
      }
      try {
        const m = await import('@mediabunny/aac-encoder');
        m.registerAacEncoder();
        console.log('[Exporter] software AAC encoder registered');
      } catch (e) {
        console.warn('[Exporter] AAC encoder registration failed', e);
      }
    })();
  }
  return _aacReady;
}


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
  quality: 'high' | 'medium' | 'low';
  format: 'auto' | 'mp4' | 'webm';
  clips: ExportClip[];
  files: Map<string, File>;            // assetId → raw media (video/image)
  audioBuffers: Map<string, AudioBuffer>; // assetId → decoded audio
  onProgress: (pct: number, etaSec: number | null) => void;
  shouldCancel: () => boolean;
  /** Force the software openh264 MP4 path even when native AVC encode is available
      (escape hatch for browsers whose native H.264 output is malformed). */
  forceSoftwareH264?: boolean;
}

export class ExportCanceled extends Error {
  constructor() { super('Export canceled'); this.name = 'ExportCanceled'; }
}

/** Draw a source (sample/bitmap) into width×height with object-fit: contain + letterboxing. */
function containRect(sw: number, sh: number, dw: number, dh: number) {
  const scale = Math.min(dw / sw, dh / sh);
  const w = sw * scale, h = sh * scale;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

// Explicit target bitrate (bits/sec) instead of mediabunny's subjective QUALITY_*
// presets, which produced visibly soft, too-small files. Scales with resolution and
// frame rate via a bits-per-pixel budget so 1080p/4K get a proportionate bitrate.
export function videoBitrate(width: number, height: number, fps: number, quality: 'high' | 'medium' | 'low'): number {
  const bpp = quality === 'high' ? 0.15 : quality === 'medium' ? 0.08 : 0.045;
  const bps = width * height * Math.max(1, fps) * bpp;
  return Math.round(Math.min(120_000_000, Math.max(1_000_000, bps)));
}

export function audioBitrate(quality: 'high' | 'medium' | 'low'): number {
  return quality === 'high' ? 256_000 : quality === 'medium' ? 160_000 : 96_000;
}

// ── Shared prep ───────────────────────────────────────────────────────────────

interface VideoSources {
  sinks: Map<string, VideoSampleSink>;
  bitmaps: Map<string, ImageBitmap>;
}

async function prepareVideoSources(videoClips: ExportClip[], files: Map<string, File>): Promise<VideoSources> {
  const sinks = new Map<string, VideoSampleSink>();
  const bitmaps = new Map<string, ImageBitmap>();
  for (const assetId of new Set(videoClips.map((c) => c.assetId))) {
    const file = files.get(assetId);
    if (!file) { console.warn(`[Exporter] no file for asset ${assetId} — skipping`); continue; }
    const isImage = videoClips.find((c) => c.assetId === assetId)?.kind === 'image';
    if (isImage) {
      bitmaps.set(assetId, await createImageBitmap(file));
    } else {
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      const vt = await input.getPrimaryVideoTrack();
      if (vt && (await vt.canDecode())) sinks.set(assetId, new VideoSampleSink(vt));
    }
  }
  return { sinks, bitmaps };
}

/** Composite all clips active at time `t` onto `ctx` (back-to-front, letterboxed). */
async function compositeFrame(
  ctx: OffscreenCanvasRenderingContext2D,
  t: number,
  videoClips: ExportClip[],
  src: VideoSources,
  width: number,
  height: number,
) {
  const active = videoClips
    .filter((c) => t >= c.trackStart && t < c.trackStart + (c.out - c.in) / c.speed)
    .sort((a, b) => b.trackIndex - a.trackIndex); // back-to-front

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);

  for (const c of active) {
    const srcTime = c.in + (t - c.trackStart) * c.speed;
    if (c.kind === 'image') {
      const bmp = src.bitmaps.get(c.assetId);
      if (bmp) {
        const r = containRect(bmp.width, bmp.height, width, height);
        ctx.drawImage(bmp, r.x, r.y, r.w, r.h);
      }
    } else {
      const sink = src.sinks.get(c.assetId);
      if (sink) {
        const sample = await sink.getSample(Math.max(0, srcTime));
        if (sample) {
          const r = containRect(sample.displayWidth, sample.displayHeight, width, height);
          sample.draw(ctx, r.x, r.y, r.w, r.h);
          sample.close();
        }
      }
    }
  }
}

/** Mix all non-muted audio clips into one stereo AudioBuffer, or null if silent. */
async function mixAudio(
  audioClips: ExportClip[],
  audioBuffers: Map<string, AudioBuffer>,
  totalDuration: number,
): Promise<AudioBuffer | null> {
  const usable = audioClips.filter((c) => !c.muted && audioBuffers.has(c.assetId));
  if (!usable.length) return null;

  const SR = 48000;
  const octx = new OfflineAudioContext(2, Math.max(1, Math.ceil(totalDuration * SR)), SR);
  const master = octx.createGain();
  master.connect(octx.destination);
  for (const c of usable) {
    const buf = audioBuffers.get(c.assetId)!;
    const node = octx.createBufferSource();
    node.buffer = buf;
    node.playbackRate.value = c.speed;
    const g = octx.createGain();
    g.gain.value = c.gain;
    node.connect(g);
    g.connect(master);
    const dur = (c.out - c.in) / c.speed;
    try { node.start(c.trackStart, c.in, dur); } catch (e) { console.warn('[Exporter] audio start failed', e); }
  }
  return octx.startRendering();
}

// ── Native path (mediabunny CanvasSource, WebCodecs) ────────────────────────────

async function encodeNative(
  container: 'mp4' | 'webm',
  audioBuf: AudioBuffer | null,
  opts: ExportOptions,
  src: VideoSources,
): Promise<Blob> {
  const { width, height, frameRate, totalDuration, quality, clips, onProgress, shouldCancel } = opts;
  const videoClips = clips.filter((c) => c.trackKind === 'video');
  const frameDur = 1 / frameRate;
  const totalFrames = Math.max(1, Math.ceil(totalDuration * frameRate));

  const videoCodec: VideoCodec = container === 'mp4'
    ? 'avc'
    : (await getFirstEncodableVideoCodec(['vp9', 'vp8', 'av1'], { width, height })) ?? 'vp9';
  const audioCodec = container === 'mp4' ? 'aac' : 'opus';
  const vBitrate = videoBitrate(width, height, frameRate, quality);
  const aBitrate = audioBitrate(quality);

  const output = new Output({
    // fastStart puts the moov atom at the FRONT of the MP4 — many players
    // (QuickTime, WhatsApp, streaming previews) treat an avc1 MP4 without it as broken.
    format: container === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  const videoSource = new CanvasSource(canvas, { codec: videoCodec, bitrate: vBitrate });
  output.addVideoTrack(videoSource);
  // AAC needs the software encoder registered first (no-op if native AAC exists).
  if (audioBuf && audioCodec === 'aac') await ensureAacEncoder();
  const audioSource = audioBuf ? new AudioBufferSource({ codec: audioCodec, bitrate: aBitrate }) : null;
  if (audioSource) output.addAudioTrack(audioSource);

  await output.start();
  console.log(`[Exporter] native ${container} video=${videoCodec} audio=${audioSource ? audioCodec : '(none)'} ${(vBitrate / 1e6).toFixed(1)}Mbps`);

  await runFrameLoop(totalFrames, frameDur, audioSource ? 90 : 98, audioSource ? 1.5 : 0.3, onProgress, shouldCancel,
    async (t) => { await compositeFrame(ctx, t, videoClips, src, width, height); await videoSource.add(t, frameDur); },
    async () => { await output.cancel(); });
  videoSource.close();

  if (audioSource && audioBuf) {
    onProgress(95, 0);
    await audioSource.add(audioBuf);
    audioSource.close();
  }

  onProgress(99, 0);
  await output.finalize();
  const buffer = (output.target as BufferTarget).buffer!;
  onProgress(100, 0);
  const mime = container === 'mp4' ? 'video/mp4' : 'video/webm';
  console.log(`[Exporter] done: ${container.toUpperCase()} ${(buffer.byteLength / 1024).toFixed(1)}KB`);
  return new Blob([buffer], { type: mime });
}

// ── Software H.264 path (openh264 → mediabunny re-mux + AAC) ─────────────────────

async function encodeWasmMp4(
  audioBuf: AudioBuffer | null,
  opts: ExportOptions,
  src: VideoSources,
): Promise<Blob> {
  const { width, height, frameRate, totalDuration, quality, clips, onProgress, shouldCancel } = opts;
  const videoClips = clips.filter((c) => c.trackKind === 'video');
  const frameDur = 1 / frameRate;
  const totalFrames = Math.max(1, Math.ceil(totalDuration * frameRate));
  const vBitrate = videoBitrate(width, height, frameRate, quality);

  const enc = await createRawH264Encoder(width, height, frameRate, vBitrate / 1000);
  const cw = enc.width, ch = enc.height; // forced even
  const canvas = new OffscreenCanvas(cw, ch);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  console.log(`[Exporter] software H.264 ${cw}×${ch} @${frameRate} ${(vBitrate / 1e6).toFixed(1)}Mbps`);

  // Video encode → 88% (re-mux + audio fill the tail).
  try {
    await runFrameLoop(totalFrames, frameDur, 88, 1.5, onProgress, shouldCancel,
      async (t) => {
        await compositeFrame(ctx, t, videoClips, src, cw, ch);
        const data = ctx.getImageData(0, 0, cw, ch).data;
        enc.addFrame(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      },
      async () => { enc.cancel(); });
  } catch (err) {
    enc.cancel();
    throw err;
  }
  const videoMp4 = enc.finish();

  // Re-mux the H.264 packets into a fresh MP4 alongside an AAC audio track.
  onProgress(90, null);
  if (audioBuf) await ensureAacEncoder();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const videoSource = new EncodedVideoPacketSource('avc');
  output.addVideoTrack(videoSource);
  const audioSource = audioBuf ? new AudioBufferSource({ codec: 'aac', bitrate: audioBitrate(quality) }) : null;
  if (audioSource) output.addAudioTrack(audioSource);
  await output.start();

  const ab = videoMp4.buffer.slice(videoMp4.byteOffset, videoMp4.byteOffset + videoMp4.byteLength);
  const input = new Input({ source: new BufferSource(ab), formats: ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack();
  if (!vt) throw new Error('software encoder produced no readable video track');
  const sink = new EncodedPacketSink(vt);
  const meta = { decoderConfig: (await vt.getDecoderConfig()) ?? undefined };
  let first = true;
  for await (const pkt of sink.packets()) {
    if (shouldCancel()) { await output.cancel(); throw new ExportCanceled(); }
    await videoSource.add(pkt, first ? meta : undefined);
    first = false;
  }
  videoSource.close();

  if (audioSource && audioBuf) {
    onProgress(95, 0);
    await audioSource.add(audioBuf);
    audioSource.close();
  }

  onProgress(99, 0);
  await output.finalize();
  const buffer = (output.target as BufferTarget).buffer!;
  onProgress(100, 0);
  console.log(`[Exporter] done: MP4 (software H.264) ${(buffer.byteLength / 1024).toFixed(1)}KB`);
  return new Blob([buffer], { type: 'video/mp4' });
}

// ── Frame-loop driver (shared) ──────────────────────────────────────────────────
// ETA from an exponential moving average of recent frame times — the first few
// frames are unrepresentative (sink warm-up, first seek), so a whole-run average
// reads wildly off. A roughly fixed tail covers the audio mix + finalize.
async function runFrameLoop(
  totalFrames: number,
  frameDur: number,
  videoPct: number,
  tailSec: number,
  onProgress: (pct: number, etaSec: number | null) => void,
  shouldCancel: () => boolean,
  renderFrame: (t: number) => Promise<void>,
  onCancel: () => Promise<void>,
) {
  let emaFrameMs = 0;
  let lastTick = performance.now();
  for (let f = 0; f < totalFrames; f++) {
    if (shouldCancel()) { await onCancel(); throw new ExportCanceled(); }
    await renderFrame(f * frameDur);

    const now = performance.now();
    const dt = now - lastTick;
    lastTick = now;
    emaFrameMs = emaFrameMs === 0 ? dt : emaFrameMs * 0.8 + dt * 0.2;

    const done = f + 1;
    const eta = done >= 3 ? (emaFrameMs * (totalFrames - done)) / 1000 + tailSec : null;
    onProgress(Math.round((done / totalFrames) * videoPct), eta);
  }
}

// ── Entry point ─────────────────────────────────────────────────────────────────

export async function exportTimeline(opts: ExportOptions): Promise<Blob> {
  // Encoders require even dimensions (openh264 + AVC). Round once so every path agrees.
  const width = Math.max(2, opts.width & ~1);
  const height = Math.max(2, opts.height & ~1);
  opts = { ...opts, width, height };
  const { format, clips, files, audioBuffers, totalDuration } = opts;

  console.log(`[Exporter] start ${width}×${height} @${opts.frameRate}fps dur=${totalDuration.toFixed(2)}s format=${format}`);

  const videoClips = clips.filter((c) => c.trackKind === 'video');
  // Audio = any non-muted clip with a decoded buffer (video clips carry audio too).
  const audioClips = clips.filter((c) => !c.muted && audioBuffers.has(c.assetId));

  const src = await prepareVideoSources(videoClips, files);
  const audioBuf = await mixAudio(audioClips, audioBuffers, totalDuration);

  // Decide the encode target. MP4 always yields real H.264/AAC: native WebCodecs when
  // the browser can encode AVC (fast, hardware), else the software openh264 encoder.
  // Firefox's native AVC is fast but emits a malformed avcC — fixAvcMp4IfNeeded repairs
  // it losslessly afterwards, so we keep native speed instead of the slow software path.
  const nativeAvc = format === 'webm' || opts.forceSoftwareH264
    ? false
    : await canEncodeVideo('avc', { width, height }).catch(() => false);
  let target: 'mp4-native' | 'mp4-wasm' | 'webm';
  if (format === 'webm') target = 'webm';
  else if (format === 'mp4') target = nativeAvc ? 'mp4-native' : 'mp4-wasm';
  else target = nativeAvc ? 'mp4-native' : 'webm';
  console.log(`[Exporter] target=${target} (nativeAvc=${nativeAvc})`);

  try {
    if (target === 'webm') return await encodeNative('webm', audioBuf, opts, src);
    if (target === 'mp4-wasm') {
      try {
        return await encodeWasmMp4(audioBuf, opts, src);
      } catch (err) {
        if (err instanceof ExportCanceled) throw err;
        console.warn('[Exporter] software MP4 failed — falling back to WebM', err);
        return await encodeNative('webm', audioBuf, opts, src);
      }
    }
    // mp4-native: encode fast natively, then repair the avcC if the browser (Firefox)
    // produced a malformed one. If native encode throws, try software before WebM.
    try {
      return await fixAvcMp4IfNeeded(await encodeNative('mp4', audioBuf, opts, src));
    } catch (err) {
      if (err instanceof ExportCanceled) throw err;
      console.warn('[Exporter] native MP4 failed — trying software openh264', err);
      try {
        return await encodeWasmMp4(audioBuf, opts, src);
      } catch (err2) {
        if (err2 instanceof ExportCanceled) throw err2;
        console.warn('[Exporter] software MP4 also failed — falling back to WebM', err2);
        return await encodeNative('webm', audioBuf, opts, src);
      }
    }
  } finally {
    for (const b of src.bitmaps.values()) b.close();
  }
}
