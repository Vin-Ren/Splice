/**
 * EngineCore — dedicated Web Worker (preview playback).
 *
 * Decodes + composites the timeline onto a transferred OffscreenCanvas using the
 * SAME mediabunny path as the exporter (`VideoSampleSink` + 2D canvas with
 * object-fit:contain letterboxing), so the preview matches the exported file. This
 * replaces the old hand-rolled `VideoDecoder` pool + WebGL compositor + eager
 * full-file sample extraction (which held every encoded packet in RAM).
 *
 * Message protocol (Main → Worker):
 *   { type: 'init',             canvas: OffscreenCanvas }
 *   { type: 'load_source',      assetId: string, buffer: ArrayBuffer }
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
import { Input, BufferSource, ALL_FORMATS, VideoSampleSink } from 'mediabunny';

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
}
interface WorkerTrack {
  id: string;
  kind: 'video' | 'audio';
  muted: boolean;
}

interface Source {
  sink: VideoSampleSink | null; // null for audio-only sources
  width: number;
  height: number;
  duration: number;
  kind: 'video' | 'audio';
}

// ── State ─────────────────────────────────────────────────────────────────────
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let canvasW = 1280, canvasH = 720;

const sources = new Map<string, Source>();
let clips: WorkerClip[] = [];
let tracks: WorkerTrack[] = [];
let currentTime = 0;
let rafId = 0;
let pendingResolution: { width: number; height: number } | null = null;

// ── Helpers ───────────────────────────────────────────────────────────────────
function clipDur(c: WorkerClip): number {
  return (c.out - c.in) / c.speed;
}
function getTrackIndex(trackId: string): number {
  return tracks.findIndex((t) => t.id === trackId);
}
/** object-fit: contain rect (matches Exporter.containRect so preview == export). */
function containRect(sw: number, sh: number, dw: number, dh: number) {
  const scale = Math.min(dw / sw, dh / sh);
  const w = sw * scale, h = sh * scale;
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h };
}

function applyResolution(width: number, height: number) {
  canvasW = width;
  canvasH = height;
  if (canvas) { canvas.width = width; canvas.height = height; }
}

// ── Render loop ───────────────────────────────────────────────────────────────
// `_hasContent` lets us clear to black exactly once when entering a genuine "no
// signal" state instead of repainting black every frame. `rendering` serialises the
// async getSample()s so ticks never overlap.
let _hasContent = false;
let rendering = false;

async function render() {
  if (!ctx) return;

  const active = clips
    .filter((c) => {
      if (c.missing) return false;
      const t = tracks.find((tr) => tr.id === c.trackId);
      if (!t || t.kind === 'audio') return false;
      // Image clips live on video tracks but are HTML overlays in Preview (no sink).
      const src = sources.get(c.sourceId);
      if (!src?.sink) return false;
      return currentTime >= c.trackStart && currentTime < c.trackStart + clipDur(c);
    })
    .sort((a, b) => getTrackIndex(b.trackId) - getTrackIndex(a.trackId)); // back-to-front: highest track index drawn first, track 0 (front-most) drawn last

  if (!active.length) {
    if (_hasContent) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvasW, canvasH);
      _hasContent = false;
    }
    return;
  }

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvasW, canvasH);
  for (const c of active) {
    const src = sources.get(c.sourceId);
    if (!src?.sink) continue;
    const srcTime = c.in + (currentTime - c.trackStart) * c.speed;
    try {
      const sample = await src.sink.getSample(Math.max(0, srcTime));
      if (sample) {
        const r = containRect(sample.displayWidth, sample.displayHeight, canvasW, canvasH);
        sample.draw(ctx, r.x, r.y, r.w, r.h);
        sample.close();
      }
    } catch (err) {
      console.warn('[worker] getSample failed', c.sourceId, err);
    }
  }
  _hasContent = true;
}

async function tick() {
  if (ctx && !rendering) {
    rendering = true;
    try { await render(); } finally { rendering = false; }
  }
  rafId = requestAnimationFrame(tick);
}

function startLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(tick);
}

// ── Message handler ───────────────────────────────────────────────────────────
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
      const { assetId, buffer } = msg as { assetId: string; buffer: ArrayBuffer };
      try {
        const input = new Input({ source: new BufferSource(buffer), formats: ALL_FORMATS });
        if (!(await input.canRead())) throw new Error('Unrecognized or unsupported container');
        const vt = await input.getPrimaryVideoTrack();
        const at = await input.getPrimaryAudioTrack();
        if (!vt && !at) throw new Error('No decodable video or audio track');

        let sink: VideoSampleSink | null = null;
        let width = 0, height = 0;
        let kind: 'video' | 'audio' = 'audio';
        if (vt && (await vt.canDecode())) {
          sink = new VideoSampleSink(vt);
          width = await vt.getDisplayWidth();
          height = await vt.getDisplayHeight();
          kind = 'video';
        }
        const duration = await input.computeDuration();
        sources.set(assetId, { sink, width, height, duration, kind });
        self.postMessage({ type: 'source_ready', assetId, duration, width, height, kind });
      } catch (err) {
        console.error('[EngineCore] load_source failed', assetId, err);
        self.postMessage({ type: 'source_error', assetId, message: String(err) });
      }
      break;
    }

    case 'update_edit_list': {
      clips = msg.clips as WorkerClip[];
      tracks = msg.tracks as WorkerTrack[];
      break;
    }

    case 'set_resolution': {
      const { width, height } = msg as { width: number; height: number };
      if (width > 0 && height > 0) {
        pendingResolution = { width, height };
        applyResolution(width, height);
      }
      break;
    }

    case 'seek':
    case 'play': {
      currentTime = (msg.type === 'play' ? msg.playhead : msg.time) as number;
      break;
    }

    // pause is a no-op (the canvas just stops changing); scrub modes are no-ops now
    // that mediabunny's VideoSampleSink handles random-access seeking itself.
    case 'pause':
    case 'scrub_start':
    case 'scrub_end':
      break;
  }
};
