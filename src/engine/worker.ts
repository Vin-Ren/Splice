/**
 * EngineCore — dedicated Web Worker (preview playback).
 *
 * Decodes + composites the timeline onto a transferred OffscreenCanvas via the same
 * mediabunny path as the exporter (VideoSampleSink + 2D canvas, contain-letterboxed),
 * so the preview matches the exported file.
 *
 * Message protocol (Main → Worker):
 *   { type: 'init',             canvas: OffscreenCanvas }
 *   { type: 'load_source',      assetId: string, file: File }
 *   { type: 'release_sources',  assetIds?: string[] }
 *   { type: 'update_edit_list', clips: WorkerClip[], tracks: WorkerTrack[] }
 *   { type: 'set_resolution',   width: number, height: number }
 *   { type: 'seek',             time: number }
 *   { type: 'play',             playhead: number }
 *   { type: 'pause' | 'scrub_start' | 'scrub_end' }
 *
 * Message protocol (Worker → Main):
 *   { type: 'source_ready', assetId, duration, width, height, kind }
 *   { type: 'source_error', assetId, message }
 */
import {
  Input,
  BlobSource,
  BufferSource,
  ALL_FORMATS,
  VideoSampleSink,
  type VideoSample
} from 'mediabunny';
import { drawTransformedMedia, type MediaTransform } from '../utils/mediaTransform.js';
import {
  loadTimelineImage,
  stillImage,
  type ImageFrame,
  type TimelineImage
} from './timelineImage.js';

// ── Edit-list types (mirror of the main-thread Doc types) ────────────────────
interface WorkerClip {
  id: string;
  sourceId: string;
  in: number;
  out: number;
  speed: number;
  gain: number;
  trackStart: number;
  trackId: string;
  missing?: boolean;
  transform?: MediaTransform;
}
interface WorkerTrack {
  id: string;
  kind: 'video' | 'audio';
  muted: boolean;
}

interface Source {
  input: Input;
  sink: VideoSampleSink | null; // null for audio-only sources
  width: number;
  height: number;
  duration: number;
  kind: 'video' | 'audio';
}

// ── State ─────────────────────────────────────────────────────────────────────
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let canvasW = 1280,
  canvasH = 720;

const sources = new Map<string, Source>();
const imageSources = new Map<string, TimelineImage>();
const pausedFrameCache = new Map<
  string,
  { sourceId: string; sourceTime: number; sample: VideoSample }
>();
let previewGetSampleCalls = 0;
let previewPausedFrameReuses = 0;
let clips: WorkerClip[] = [];
let transformDraft: {
  gestureId: string;
  clipId: string;
  transform: MediaTransform;
  revision: number;
  sequence: number;
} | null = null;
let editRevision = 0;
let sourceRevision = 0;
let transformRevision = 0;
let seekRevision = 0;
let tracks: WorkerTrack[] = [];
let currentTime = 0;
let rafId = 0;
let pendingResolution: { width: number; height: number } | null = null;
let pendingRenderRequest: { id: number; includeBitmap: boolean } | null = null;

// ── Helpers ───────────────────────────────────────────────────────────────────
function clipDur(c: WorkerClip): number {
  return (c.out - c.in) / c.speed;
}
function getTrackIndex(trackId: string): number {
  return tracks.findIndex((t) => t.id === trackId);
}
// The preview is displayed small, so it doesn't need full project resolution. Compositing
// a huge project (e.g. 3200×2000 = 6.4 MP) every frame floods the shared GPU process and
// caps preview FPS; we render at a capped size instead. Aspect ratio is preserved so the
// letterboxing still matches the export. Export is unaffected — it uses its own full-res canvas.
const MAX_PREVIEW_DIM = 1600;

function applyResolution(width: number, height: number) {
  const scale = Math.min(1, MAX_PREVIEW_DIM / Math.max(width, height));
  canvasW = Math.max(2, Math.round(width * scale));
  canvasH = Math.max(2, Math.round(height * scale));
  if (canvas) {
    canvas.width = canvasW;
    canvas.height = canvasH;
  }
}

// ── Render loop ───────────────────────────────────────────────────────────────
// `_hasContent` lets us clear to black exactly once when entering a genuine "no
// signal" state instead of repainting black every frame. `rendering` serialises the
// async getSample()s so ticks never overlap.
let _hasContent = false;
let rendering = false;
// Render only when something actually changed (seek/play/edit/resolution/source-load)
// instead of every animation frame. A continuous 60 fps re-decode of the SAME frame wastes
// the shared GPU process + HW decoder — and during an export it fights the exporter for the
// same decoder (the `getSample failed: Decoding error` spam on big sources). Starts dirty so
// the first frame paints once sources arrive.
let dirty = true;
function markDirty() {
  dirty = true;
}

// ── Sequential read-ahead playback decode ───────────────────────────────────────
// getSample() is random-access: during playback it re-seeks and re-decodes from a keyframe
// every frame (40–1000+ ms/frame on big sources — the preview-lag cause). VideoSampleSink
// .samples() decodes IN ORDER with read-ahead, so the next frame is ready when the playhead
// reaches it. We keep ONE reader for the single active clip (the common case); compositing
// >1 overlapping clip falls back to getSample. The reader is rebuilt whenever the source
// changes or time jumps (seek / scrub / loop), so random seeks still work.
interface FrameReader {
  sourceId: string;
  gen: AsyncGenerator<VideoSample, void, unknown>;
  buffered: VideoSample | null; // next decoded frame, read ahead
  shown: VideoSample | null; // frame on screen — the reader OWNS it (don't close in render)
  lastSrc: number;
}
let reader: FrameReader | null = null;

async function closeReader() {
  if (!reader) return;
  const r = reader;
  reader = null;
  try {
    await r.gen.return(undefined);
  } catch {
    /* already done */
  }
  // Defensive closes: after a tab is backgrounded the browser may have already invalidated
  // these frames/decoder, so a stray close() must not throw.
  try {
    if (r.shown && r.shown !== r.buffered) r.shown.close();
  } catch {
    /* already gone */
  }
  try {
    r.buffered?.close();
  } catch {
    /* already gone */
  }
}

/** Decoded frame for `srcTime`, advancing the in-order iterator (rebuilding it on a jump). */
async function readFrameSequential(
  sink: VideoSampleSink,
  sourceId: string,
  srcTime: number
): Promise<VideoSample | null> {
  const FWD_WINDOW = 0.5; // a backward jump or forward jump > this rebuilds the iterator
  if (
    !reader ||
    reader.sourceId !== sourceId ||
    srcTime < reader.lastSrc - 1e-3 ||
    srcTime > reader.lastSrc + FWD_WINDOW
  ) {
    await closeReader();
    const gen = sink.samples(srcTime);
    reader = {
      sourceId,
      gen,
      buffered: (await gen.next()).value ?? null,
      shown: null,
      lastSrc: srcTime
    };
  }
  // Take the first frame if we have none yet, then advance while the NEXT buffered frame is
  // still at/under srcTime — so `shown` is the frame the playhead currently sits on.
  if (!reader.shown && reader.buffered) {
    reader.shown = reader.buffered;
    reader.buffered = (await reader.gen.next()).value ?? null;
  }
  while (reader.buffered && reader.buffered.timestamp <= srcTime + 1e-3) {
    reader.shown?.close();
    reader.shown = reader.buffered;
    reader.buffered = (await reader.gen.next()).value ?? null;
  }
  reader.lastSrc = srcTime;
  return reader.shown;
}

async function render() {
  if (!ctx) return;
  const renderTime = currentTime;
  const renderEditRevision = editRevision;
  const renderSourceRevision = sourceRevision;
  const renderTransformRevision = transformRevision;
  const renderSeekRevision = seekRevision;
  const staleRender = () =>
    renderSeekRevision !== seekRevision ||
    renderEditRevision !== editRevision ||
    renderSourceRevision !== sourceRevision ||
    renderTransformRevision !== transformRevision;

  const active = clips
    .map((c) =>
      transformDraft?.clipId === c.id ? { ...c, transform: transformDraft.transform } : c
    )
    .filter((c) => {
      if (c.missing) return false;
      const t = tracks.find((tr) => tr.id === c.trackId);
      if (!t || t.kind === 'audio') return false;
      const src = sources.get(c.sourceId);
      if (!src?.sink && !imageSources.has(c.sourceId)) return false;
      return renderTime >= c.trackStart && renderTime < c.trackStart + clipDur(c);
    })
    .sort((a, b) => getTrackIndex(b.trackId) - getTrackIndex(a.trackId)); // back-to-front: highest track index drawn first, track 0 (front-most) drawn last

  const activeIds = new Set(active.map((c) => c.id));
  for (const [id, entry] of pausedFrameCache) {
    if (!activeIds.has(id) || !sources.has(entry.sourceId)) {
      entry.sample.close();
      pausedFrameCache.delete(id);
    }
  }
  if (active.length === 1) {
    for (const [id, entry] of pausedFrameCache) {
      entry.sample.close();
      pausedFrameCache.delete(id);
    }
  }

  if (!active.length) {
    await closeReader();
    if (staleRender()) return;
    if (_hasContent) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvasW, canvasH);
      _hasContent = false;
    }
    return;
  }

  // Fast path: a single active clip uses the sequential read-ahead reader (smooth playback,
  // no per-frame re-seek). The frame is awaited BEFORE the clear+draw, so paint stays atomic.
  if (active.length === 1) {
    const c = active[0];
    const image = imageSources.get(c.sourceId);
    if (image) {
      await closeReader();
      if (staleRender()) return;
      const frame = await image.frameAt(c.in + (renderTime - c.trackStart) * c.speed);
      try {
        if (staleRender()) return;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, canvasW, canvasH);
        drawTransformedMedia(ctx, frame.bitmap, canvasW, canvasH, c.transform);
        _hasContent = true;
      } finally {
        frame.close();
      }
      return;
    }
    const sink = sources.get(c.sourceId)!.sink!;
    const srcTime = Math.max(0, c.in + (renderTime - c.trackStart) * c.speed);
    let frame: VideoSample | null = null;
    try {
      frame = await readFrameSequential(sink, c.sourceId, srcTime);
    } catch (err) {
      console.warn('[worker] sequential read failed', c.sourceId, err);
      await closeReader();
    }
    if (staleRender()) return;
    if (!frame) return; // transient miss — keep the previous frame (no black flash)
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvasW, canvasH);
    drawTransformedMedia(
      ctx,
      { width: frame.displayWidth, height: frame.displayHeight },
      canvasW,
      canvasH,
      c.transform,
      () =>
        frame!.draw(
          ctx!,
          -frame!.displayWidth / 2,
          -frame!.displayHeight / 2,
          frame!.displayWidth,
          frame!.displayHeight
        )
    ); // reader owns frame
    _hasContent = true;
    return;
  }

  // Compositing path (>1 overlapping clip): random-access getSample, atomic paint. Decode
  // all frames BEFORE touching the canvas so the clear+draw runs synchronously (no flicker).
  await closeReader();
  if (staleRender()) return;
  const frames: {
    clip: WorkerClip;
    sample?: VideoSample;
    image?: ImageFrame;
    retain?: boolean;
  }[] = [];
  for (const c of active) {
    const image = imageSources.get(c.sourceId);
    if (image) {
      try {
        frames.push({
          clip: c,
          image: await image.frameAt(c.in + (renderTime - c.trackStart) * c.speed)
        });
      } catch (err) {
        console.warn('[worker] image frame decode failed', c.sourceId, err);
      }
      continue;
    }
    const src = sources.get(c.sourceId);
    if (!src?.sink) continue;
    const srcTime = c.in + (renderTime - c.trackStart) * c.speed;
    const cached = pausedFrameCache.get(c.id);
    // A transform-only redraw repeats the exact source time. A 25 ms tolerance
    // reuses the previous frame at 60 fps during playback, so require the same
    // requested time and decode the next timeline frame normally.
    if (cached && cached.sourceId === c.sourceId && Math.abs(cached.sourceTime - srcTime) < 1e-6) {
      previewPausedFrameReuses++;
      frames.push({ clip: c, sample: cached.sample, retain: true });
      continue;
    }
    if (cached) {
      cached.sample.close();
      pausedFrameCache.delete(c.id);
    }
    try {
      previewGetSampleCalls++;
      const sample = await src.sink.getSample(Math.max(0, srcTime));
      if (sample) {
        const retain = pausedFrameCache.size < 4;
        if (retain)
          pausedFrameCache.set(c.id, { sourceId: c.sourceId, sourceTime: srcTime, sample });
        frames.push({ clip: c, sample, retain });
      }
    } catch (err) {
      console.warn('[worker] getSample failed', c.sourceId, err);
    }
  }
  try {
    if (staleRender() || !frames.length) return;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvasW, canvasH);
    for (const { clip, sample, image } of frames) {
      if (image) drawTransformedMedia(ctx, image.bitmap, canvasW, canvasH, clip.transform);
      else if (sample) {
        drawTransformedMedia(
          ctx,
          { width: sample.displayWidth, height: sample.displayHeight },
          canvasW,
          canvasH,
          clip.transform,
          () =>
            sample.draw(
              ctx!,
              -sample.displayWidth / 2,
              -sample.displayHeight / 2,
              sample.displayWidth,
              sample.displayHeight
            )
        );
      }
    }
    _hasContent = true;
  } finally {
    for (const frame of frames) {
      frame.image?.close();
      if (frame.sample && !frame.retain) frame.sample.close();
    }
  }
}

let lastPreviewLog = 0;
async function tick() {
  if (ctx && dirty && !rendering) {
    // Clear before rendering: a state change arriving mid-render re-dirties for the next
    // tick, and a decode failure won't re-trigger every frame (no error spam).
    dirty = false;
    rendering = true;
    const t0 = performance.now();
    try {
      await render();
    } catch (err) {
      // A transient decode or canvas failure must not stop the preview loop.
      console.warn('[worker] preview render failed', err);
    } finally {
      rendering = false;
    }
    if (pendingRenderRequest !== null) {
      const request = pendingRenderRequest;
      pendingRenderRequest = null;
      const result = {
        type: 'preview_pass_complete',
        requestId: request.id,
        hasContent: _hasContent,
        clipCount: clips.length,
        trackCount: tracks.length,
        imageCount: imageSources.size,
        ...(import.meta.env.DEV
          ? {
              previewRenderMs: performance.now() - t0,
              previewGetSampleCalls,
              previewPausedFrameReuses
            }
          : {})
      };
      if (import.meta.env.DEV && request.includeBitmap && canvas) {
        const bitmap = await createImageBitmap(canvas);
        self.postMessage({ ...result, bitmap }, { transfer: [bitmap] });
      } else self.postMessage(result);
    }
    // Quiet perf probe: only when a frame is genuinely slow (<~30 fps) and at most ~1×/sec,
    // so playback that's already smooth stays silent. Reveals decode/composite cost if low.
    const ms = performance.now() - t0;
    if (ms > 33 && performance.now() - lastPreviewLog > 1000) {
      console.log(
        `[preview] ${ms | 0} ms/frame (~${(1000 / ms).toFixed(0)} fps) · ${canvasW}×${canvasH}`
      );
      lastPreviewLog = performance.now();
    }
  }
  rafId = requestAnimationFrame(tick);
}

function startLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(tick);
}

// ── Message handler ───────────────────────────────────────────────────────────
const sourceLoadVersions = new Map<string, number>();
const pendingInputs = new Map<string, Input>();

function disposeInput(input?: Input) {
  // This mediabunny version's dispose() rethrows a rejected format probe from
  // asynchronous cleanup. Only dispose after the probe has succeeded.
  if (input)
    void input.getFormat().then(
      () => input.dispose(),
      () => {}
    );
}
self.onmessage = async (e: MessageEvent) => {
  const msg = e.data;

  switch (msg.type as string) {
    case 'init': {
      canvas = msg.canvas as OffscreenCanvas;
      applyResolution(pendingResolution?.width ?? canvasW, pendingResolution?.height ?? canvasH);
      ctx = canvas.getContext('2d');
      startLoop();
      break;
    }

    case 'load_source': {
      const { assetId, file, buffer, requestId } = msg as {
        assetId: string;
        file?: Blob;
        buffer?: ArrayBuffer;
        requestId: number;
      };
      sourceLoadVersions.set(assetId, requestId);
      disposeInput(pendingInputs.get(assetId));
      let input: Input | undefined;
      try {
        input = new Input({
          source: file ? new BlobSource(file) : new BufferSource(buffer!),
          formats: ALL_FORMATS
        });
        pendingInputs.set(assetId, input);
        if (!(await input.canRead())) throw new Error('Unrecognized or unsupported container');
        const vt = await input.getPrimaryVideoTrack();
        const at = await input.getPrimaryAudioTrack();
        if (!vt && !at) throw new Error('No decodable video or audio track');

        let sink: VideoSampleSink | null = null;
        let width = 0,
          height = 0;
        let kind: 'video' | 'audio' = 'audio';
        if (vt && (await vt.canDecode())) {
          sink = new VideoSampleSink(vt);
          width = await vt.getDisplayWidth();
          height = await vt.getDisplayHeight();
          kind = 'video';
        }
        const duration = await input.computeDuration();
        if (sourceLoadVersions.get(assetId) !== requestId) {
          disposeInput(input);
          break;
        }
        await closeReader(); // a (re)loaded source invalidates any open sequential reader
        if (sourceLoadVersions.get(assetId) !== requestId) {
          disposeInput(input);
          break;
        }
        disposeInput(sources.get(assetId)?.input);
        sources.set(assetId, { input, sink, width, height, duration, kind });
        sourceRevision++;
        markDirty(); // newly loaded media should paint
        self.postMessage({
          type: 'source_ready',
          assetId,
          requestId,
          duration,
          width,
          height,
          kind
        });
      } catch (err) {
        disposeInput(input);
        console.error('[EngineCore] load_source failed', assetId, err);
        if (sourceLoadVersions.get(assetId) === requestId)
          self.postMessage({ type: 'source_error', assetId, requestId, message: String(err) });
      } finally {
        if (pendingInputs.get(assetId) === input) pendingInputs.delete(assetId);
      }
      break;
    }

    case 'release_sources': {
      const ids: string[] = msg.assetIds ?? [
        ...new Set([
          ...sources.keys(),
          ...imageSources.keys(),
          ...pendingInputs.keys(),
          ...sourceLoadVersions.keys()
        ])
      ];
      for (const id of ids) {
        sourceLoadVersions.delete(id);
        disposeInput(pendingInputs.get(id));
        pendingInputs.delete(id);
        disposeInput(sources.get(id)?.input);
        sources.delete(id);
        sourceRevision++;
        imageSources.get(id)?.close();
        imageSources.delete(id);
        for (const [clipId, frame] of pausedFrameCache)
          if (frame.sourceId === id) {
            frame.sample.close();
            pausedFrameCache.delete(clipId);
          }
      }
      if (reader && ids.includes(reader.sourceId)) await closeReader();
      markDirty();
      break;
    }

    case 'update_edit_list': {
      transformRevision++;
      editRevision = msg.revision as number;
      clips = msg.clips as WorkerClip[];
      tracks = msg.tracks as WorkerTrack[];
      if (transformDraft && transformDraft.revision !== editRevision) transformDraft = null;
      if (
        transformDraft &&
        clips.some(
          (c) =>
            c.id === transformDraft!.clipId &&
            JSON.stringify(c.transform) === JSON.stringify(transformDraft!.transform)
        )
      )
        transformDraft = null;
      markDirty();
      break;
    }

    case 'transform_draft': {
      if (msg.revision !== editRevision) {
        self.postMessage({ type: 'transform_draft_ack', gestureId: msg.gestureId, seq: msg.seq });
        break;
      }
      const previousDraft = transformDraft;
      if (
        previousDraft &&
        previousDraft.gestureId === msg.gestureId &&
        msg.seq <= previousDraft.sequence
      ) {
        self.postMessage({ type: 'transform_draft_ack', gestureId: msg.gestureId, seq: msg.seq });
        break;
      }
      transformDraft = {
        gestureId: msg.gestureId,
        clipId: msg.clipId,
        transform: msg.transform,
        revision: msg.revision,
        sequence: msg.seq
      };
      transformRevision++;
      markDirty();
      self.postMessage({ type: 'transform_draft_ack', gestureId: msg.gestureId, seq: msg.seq });
      break;
    }
    case 'cancel_transform_draft': {
      if (transformDraft?.gestureId === msg.gestureId) {
        transformDraft = null;
        transformRevision++;
      }
      markDirty();
      break;
    }

    case 'load_image': {
      const bitmap = msg.bitmap as ImageBitmap;
      const id = msg.assetId as string;
      const requestId = msg.requestId as number;
      sourceLoadVersions.set(id, requestId);
      try {
        const image = msg.file ? await loadTimelineImage(msg.file, bitmap) : stillImage(bitmap);
        if (!sourceLoadVersions.has(id) || sourceLoadVersions.get(id) !== requestId) {
          image.close();
          break;
        }
        imageSources.get(id)?.close();
        imageSources.set(id, image);
        sourceRevision++;
        markDirty();
      } catch (err) {
        if (sourceLoadVersions.get(id) === requestId)
          self.postMessage({ type: 'source_error', assetId: id, requestId, message: String(err) });
      }
      break;
    }

    case 'set_resolution': {
      const { width, height } = msg as { width: number; height: number };
      if (width > 0 && height > 0) {
        pendingResolution = { width, height };
        applyResolution(width, height);
        markDirty();
      }
      break;
    }

    case 'seek':
    case 'play': {
      const time = (msg.type === 'play' ? msg.playhead : msg.time) as number;
      // Playback may advance while a slow decoder is working. Allow that frame
      // to paint, then catch up on the next tick. Explicit seeks still discard
      // any in-flight result from the old position.
      const seek = msg.type === 'seek' || time < currentTime;
      if (seek) seekRevision++;
      const changed = time !== currentTime;
      currentTime = time;
      pendingRenderRequest = Number.isInteger(msg.requestId)
        ? { id: msg.requestId as number, includeBitmap: msg.includeBitmap === true }
        : null;
      if (seek || changed || pendingRenderRequest) markDirty();
      break;
    }

    // Tab became visible again after being backgrounded: the browser may have dropped the
    // canvas content and invalidated the decoder/frames. Throw the reader away and force a
    // fresh decode + repaint of the current frame.
    case 'redraw':
      seekRevision++;
      await closeReader();
      markDirty();
      break;

    // pause is a no-op (the canvas just stops changing); scrub modes are no-ops now
    // that mediabunny's VideoSampleSink handles random-access seeking itself.
    case 'pause':
    case 'scrub_start':
    case 'scrub_end':
      break;
  }
};
