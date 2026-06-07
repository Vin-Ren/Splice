/**
 * EngineCore — dedicated Web Worker
 *
 * Message protocol (Main → Worker):
 *   { type: 'init',             canvas: OffscreenCanvas }
 *   { type: 'load_source',      assetId: string, buffer: ArrayBuffer }
 *   { type: 'update_edit_list', clips: WorkerClip[], tracks: WorkerTrack[] }
 *   { type: 'seek',             time: number }
 *   { type: 'play',             playhead: number }
 *   { type: 'pause' }
 *   { type: 'scrub_start' }
 *   { type: 'scrub_end' }
 *   { type: 'export_start' }
 *
 * Message protocol (Worker → Main):
 *   { type: 'source_ready',     assetId: string, duration: number, width: number, height: number, kind: string }
 *   { type: 'timeupdate',       time: number }
 *   { type: 'export_progress',  pct: number }
 *   { type: 'export_done',      url: string }
 *   { type: 'export_error',     message: string }
 */

import { demux, type DemuxedSource } from './Demuxer.js';
import { Decoder } from './Decoder.js';
import { Compositor } from './Compositor.js';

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

// ── State ─────────────────────────────────────────────────────────────────────
let compositor: Compositor | null = null;
let decoder: Decoder | null = null;

const sources = new Map<string, DemuxedSource>();
let clips: WorkerClip[] = [];
let tracks: WorkerTrack[] = [];

let currentTime = 0;
let rafId = 0;
// Requested preview resolution; may arrive before the compositor is initialized.
let pendingResolution: { width: number; height: number } | null = null;

// ── Helpers ───────────────────────────────────────────────────────────────────
function clipDur(c: WorkerClip): number {
  return (c.out - c.in) / c.speed;
}

function getTrackIndex(trackId: string): number {
  return tracks.findIndex((t) => t.id === trackId);
}

// ── Render loop ───────────────────────────────────────────────────────────────
// Whether the canvas currently shows real content. Used to clear to black exactly
// once when entering a genuine "no signal" state, instead of every frame.
let _hasContent = false;
function tick() {
  if (!compositor || !decoder) { rafId = requestAnimationFrame(tick); return; }

  const videoClips = clips
    .filter((c) => {
      if (c.missing) return false;
      const t = tracks.find((tr) => tr.id === c.trackId);
      if (!t || t.kind === 'audio') return false;
      // Only clips the worker can actually render a frame for. Image clips live on
      // video tracks but have no registered decoder source (they're an HTML overlay
      // in Preview) — including them here made the loop "hold" a stale video frame
      // when only an image was under the playhead. Excluding them lets the canvas
      // correctly clear to black where no real video is present.
      if (!sources.has(c.sourceId)) return false;
      return currentTime >= c.trackStart && currentTime < c.trackStart + clipDur(c);
    })
    .sort((a, b) => getTrackIndex(b.trackId) - getTrackIndex(a.trackId));

  if (videoClips.length === 0) {
    // Genuine "no signal" — nothing under the playhead. Clear to black ONCE, then
    // leave the canvas alone so we don't repaint black every frame.
    if (_hasContent) { compositor.draw([]); _hasContent = false; }
    rafId = requestAnimationFrame(tick);
    return;
  }

  const layers = [];
  for (const c of videoClips) {
    const srcTime = c.in + (currentTime - c.trackStart) * c.speed;
    const frame = decoder.getFrame(c.sourceId, srcTime);
    if (frame) layers.push({ frame: frame.clone(), opacity: 1 });
  }

  // Only repaint when we actually have frames. If clips are active but their frames
  // aren't decoded yet, HOLD the last presented frame rather than flashing black —
  // this is the fix for the flickering preview canvas.
  if (layers.length) {
    compositor.draw(layers);
    _hasContent = true;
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
      const canvas = msg.canvas as OffscreenCanvas;
      compositor = new Compositor(canvas, 1280, 720);
      // Apply any resolution requested before the compositor existed.
      if (pendingResolution) compositor.resize(pendingResolution.width, pendingResolution.height);
      decoder = new Decoder();
      startLoop();
      break;
    }

    case 'load_source': {
      const { assetId, buffer } = msg as { assetId: string; buffer: ArrayBuffer };
      console.log(`[worker] load_source ${assetId} bufferSize=${buffer.byteLength}`);
      try {
        const src = await demux(assetId, buffer);
        console.log(`[worker] demux OK ${assetId}: kind=${src.kind} ${src.width}×${src.height} dur=${src.duration.toFixed(2)}s codec=${src.videoCodec||'(none)'} audioCodec=${src.audioCodec||'(none)'} videoSamples=${src.videoSamples.length} audioSamples=${src.audioSamples.length} descBytes=${src.videoDescription?.byteLength??0}`);
        sources.set(assetId, src);
        if (decoder && src.videoTrackId) {
          console.log(`[worker] registering decoder for ${assetId}`);
          decoder.register(src);
        } else {
          console.log(`[worker] skipping decoder registration: decoder=${!!decoder} videoTrackId=${src.videoTrackId}`);
        }
        self.postMessage({
          type: 'source_ready',
          assetId: src.assetId,
          duration: src.duration,
          width: src.width,
          height: src.height,
          kind: src.kind,
        });
      } catch (err) {
        console.error('[EngineCore] demux failed', assetId, err);
        self.postMessage({ type: 'source_error', assetId, message: String(err) });
      }
      break;
    }

    case 'update_edit_list': {
      clips = msg.clips as WorkerClip[];
      tracks = msg.tracks as WorkerTrack[];
      console.log(`[worker] update_edit_list: ${clips.length} clips, ${tracks.length} tracks`, tracks.map(t=>`${t.kind}:${t.id}`));
      break;
    }

    case 'set_resolution': {
      // Project/preview resolution is driven by the export settings on the main
      // thread (App), so the preview always reflects what export will produce.
      const { width, height } = msg as { width: number; height: number };
      if (width > 0 && height > 0) {
        pendingResolution = { width, height };
        if (compositor) { compositor.resize(width, height); console.log(`[worker] resolution → ${width}×${height}`); }
      }
      break;
    }

    case 'seek': {
      // Main thread posts 'seek' continuously during playback (driven by AudioContext clock).
      // Do NOT reset the decoder on every message — at 60fps the resets cancel pending decodes
      // before they complete, so no frames ever accumulate. Only seek the decoder on backward
      // jumps (can't decode backward) or large forward jumps (user scrubbing to a new position).
      // Smooth playback advances by ~16ms per message and never triggers a reset.
      const newTime = msg.time as number;
      const delta = newTime - currentTime;
      currentTime = newTime;
      if ((delta < 0 || delta > 0.3) && decoder) {
        for (const c of clips) {
          if (currentTime >= c.trackStart && currentTime < c.trackStart + clipDur(c)) {
            decoder.seekTo(c.sourceId, c.in + (currentTime - c.trackStart) * c.speed);
          }
        }
      }
      break;
    }

    case 'play': {
      const playhead = msg.playhead as number;
      currentTime = playhead;
      console.log(`[worker] play playhead=${playhead.toFixed(3)}s clips=${clips.length}`);
      if (decoder) {
        for (const c of clips) {
          if (!c.missing && sources.has(c.sourceId)) {
            const srcTime = c.in + Math.max(0, playhead - c.trackStart) * c.speed;
            console.log(`  seekTo ${c.sourceId} srcTime=${srcTime.toFixed(3)}s`);
            decoder.seekTo(c.sourceId, srcTime);
          }
        }
      }
      break;
    }

    case 'pause': {
      // No-op for the worker — rendering just stops changing at the last currentTime
      break;
    }

    case 'scrub_start': {
      if (decoder) {
        for (const id of sources.keys()) decoder.setScrubMode(id, true);
      }
      break;
    }

    case 'scrub_end': {
      if (decoder) {
        for (const id of sources.keys()) decoder.setScrubMode(id, false);
      }
      break;
    }

    // NOTE: export no longer runs in the worker — it runs on the main thread
    // (Exporter.ts) where OfflineAudioContext is available. See App.svelte.
  }
};
