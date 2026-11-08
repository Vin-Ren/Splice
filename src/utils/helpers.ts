// ─── Pure helpers — ported verbatim from reference/timeline.jsx ───

export const FPS = 30;
export const FRAME = 1 / FPS;

export type AssetKind = 'video' | 'audio' | 'image';

export interface Asset {
  /** Session-only audio readiness; video can be edited while audio prepares. */
  audioStatus?: 'loading' | 'ready' | 'silent' | 'error';
  id: string;
  name: string;
  duration: number;
  /** Decoded audio stream length; may be shorter than the video. */
  audioDuration?: number;
  width: number;
  height: number;
  kind: AssetKind;
  missing?: boolean;
  loading?: boolean; // true while demux is in progress
  unsupported?: boolean; // container couldn't be demuxed (e.g. mkv/webm/avi via mp4box)
  objectUrl?: string; // blob: URL for image preview (revoked when asset is replaced)
}

export interface Track {
  id: string;
  name: string;
  muted: boolean;
  kind: 'video' | 'audio';
}

export interface Clip {
  id: string;
  sourceId: string;
  in: number;
  out: number;
  speed: number;
  gain: number;
  leftGain?: number;
  rightGain?: number;
  /** Audio lives on a separate timeline clip; never mix this video's audio. */
  audioDisabled?: boolean;
  /** Deliberate pitch effect. Missing on older projects means natural pitch. */
  pitchSemitones?: number;
  trackStart: number;
  trackId: string;
  missing?: boolean;
  /** Optional so existing projects migrate to the identity transform. */
  readonly transform?: Readonly<import('./mediaTransform.js').MediaTransform>;
}

export const MARKER_COLORS = ['cyan', 'yellow', 'green', 'purple', 'blue', 'orange'] as const;
export type MarkerColor = (typeof MARKER_COLORS)[number];
export function markerColor(value: unknown, fallback: MarkerColor = 'cyan'): MarkerColor {
  // Older projects used red for markers; reserve that color for editing controls.
  if (value === 'red') return 'blue';
  return MARKER_COLORS.includes(value as MarkerColor) ? (value as MarkerColor) : fallback;
}

export interface Marker {
  id: string;
  time: number;
  label: string;
  color: MarkerColor;
}

export interface Doc {
  clips: Clip[];
  tracks: Track[];
  // Primary selection — drives the Properties panel and single-clip ops
  // (speed/gain/split/set-in/out). Always the last clip added to the selection.
  selectedClipId: string | null;
  // Full multi-selection set (includes the primary). Lets the timeline select and
  // drag several clips at once, across tracks.
  selectedClipIds: string[];
  markers: Marker[];
}

export interface Interval {
  start: number;
  end: number;
}

// HH:MM:SS timecode
export function formatTC(sec: number): string {
  sec = Math.max(0, sec || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(s)}`;
}

// M:SS for the ruler, with subsecond precision (e.g. 0:05.5) when the tick is fractional.
export function formatRuler(sec: number): string {
  sec = Math.max(0, sec || 0);
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  const whole = Math.floor(s);
  const ss = String(whole).padStart(2, '0');
  const frac = s - whole;
  if (frac < 0.001) return `${m}:${ss}`;
  return `${m}:${ss}${frac.toFixed(2).slice(1).replace(/0+$/, '')}`; // ".5", ".25"
}

// timeline-space duration of a clip = trimmed source length / speed
export function clipDur(clip: Clip): number {
  return (clip.out - clip.in) / clip.speed;
}

// timeline-space interval [start,end] a clip occupies on its lane
export function clipInterval(clip: Clip): Interval {
  return { start: clip.trackStart, end: clip.trackStart + clipDur(clip) };
}

// nearest valid start (no overlap) where dur fits on a lane, given other occupied intervals
export function clampToGap(desiredStart: number, dur: number, others: Interval[]): number {
  const sorted = others.slice().sort((a, b) => a.start - b.start);
  const gaps: [number, number][] = [];
  let cursor = 0;
  for (const o of sorted) {
    if (o.start - cursor >= dur - 1e-4) gaps.push([cursor, o.start - dur]);
    cursor = Math.max(cursor, o.end);
  }
  gaps.push([cursor, Infinity]);
  let best = Math.max(0, desiredStart),
    bestDist = Infinity;
  for (const [lo, hi] of gaps) {
    const cl = Math.max(lo, Math.min(hi, desiredStart));
    const d = Math.abs(cl - desiredStart);
    if (d < bestDist) {
      bestDist = d;
      best = cl;
    }
  }
  return Math.max(0, best);
}

/** Insert/move a rigid set of clips, shifting only the following clips on each
 * destination track by the space needed. Always apply to the drag's original
 * snapshot, so pointer updates cannot accumulate ripple shifts. */
export function ripplePlaceClips(base: Clip[], proposed: Clip[]): Clip[] {
  if (!proposed.length) return base;
  if (
    proposed.some(
      (c) => !Number.isFinite(c.trackStart) || !Number.isFinite(clipDur(c)) || clipDur(c) <= 0
    )
  )
    return base;
  const movingIds = new Set(proposed.map((c) => c.id));
  const remaining = base.filter((c) => !movingIds.has(c.id));
  const trackIds = [...new Set(proposed.map((c) => c.trackId))];
  let correction = Math.max(0, -Math.min(...proposed.map((c) => c.trackStart)));
  // A drop inside a left-hand clip inserts after it rather than overwriting it.
  // A correction on any destination applies to the entire group to keep it rigid.
  let previous = -1;
  while (correction !== previous) {
    previous = correction;
    for (const trackId of trackIds) {
      const first = Math.min(
        ...proposed.filter((c) => c.trackId === trackId).map((c) => c.trackStart)
      );
      const position = first + correction;
      const containing = remaining.find(
        (c) =>
          c.trackId === trackId &&
          c.trackStart < position - 1e-6 &&
          c.trackStart + clipDur(c) > position + 1e-6
      );
      if (containing)
        correction = Math.max(correction, containing.trackStart + clipDur(containing) - first);
    }
  }
  const placed = proposed.map((c) => ({ ...c, trackStart: c.trackStart + correction }));
  const shifts = new Map<string, { start: number; amount: number }>();
  for (const trackId of trackIds) {
    const block = placed.filter((c) => c.trackId === trackId);
    const start = Math.min(...block.map((c) => c.trackStart));
    const end = Math.max(...block.map((c) => c.trackStart + clipDur(c)));
    const following = remaining.filter(
      (c) => c.trackId === trackId && c.trackStart >= start - 1e-6
    );
    if (following.length) {
      const next = Math.min(...following.map((c) => c.trackStart));
      const amount = Math.max(0, end - next);
      if (amount > 1e-6) shifts.set(trackId, { start, amount });
    }
  }
  const byId = new Map(placed.map((c) => [c.id, c]));
  return [
    ...base.map((c) => {
      const moved = byId.get(c.id);
      if (moved) return moved;
      const shift = shifts.get(c.trackId);
      return shift && c.trackStart >= shift.start - 1e-6
        ? { ...c, trackStart: c.trackStart + shift.amount }
        : c;
    }),
    ...placed.filter((c) => !base.some((old) => old.id === c.id))
  ];
}

// snap a time to the nearest target within a pixel threshold
export function snapValue(
  time: number,
  targets: number[],
  zoom: number,
  px = 7
): { value: number; snapped: boolean } {
  const thr = px / zoom;
  let best = time,
    bestDist = thr,
    hit = false;
  for (const t of targets) {
    const d = Math.abs(time - t);
    if (d < bestDist) {
      bestDist = d;
      best = t;
      hit = true;
    }
  }
  return { value: best, snapped: hit };
}

let _uidSeq = 0;
export function uid(prefix: string): string {
  _uidSeq++;
  return `${prefix}${Date.now().toString(36)}${_uidSeq.toString(36)}`;
}

// ── Paste placement (pure, no Svelte dependency) ─────────────────────────────
// Given a clipboard snapshot and a paste anchor (playhead), returns the new
// Clip objects to insert. Preserves relative spacing; places on original track
// or falls back to first compatible track. Keep the group at the requested
// insertion position; the reducer applies the same ripple to existing clips.
export interface PasteEntry {
  clip: Clip;
  trackKind: 'video' | 'audio';
}

export function computePaste(entries: PasteEntry[], playhead: number, doc: Doc): Clip[] {
  if (!entries.length) return [];
  const base = Math.min(...entries.map((e) => e.clip.trackStart));
  const newClips: Clip[] = [];
  for (const entry of entries) {
    const targetTrack =
      doc.tracks.find((t) => t.id === entry.clip.trackId) ??
      doc.tracks.find((t) => t.kind === entry.trackKind);
    if (!targetTrack) continue;
    const newStart = Math.max(0, playhead + (entry.clip.trackStart - base));
    newClips.push({ ...entry.clip, id: uid('c'), trackId: targetTrack.id, trackStart: newStart });
  }
  const ids = new Set(newClips.map((c) => c.id));
  return ripplePlaceClips(doc.clips, newClips).filter((c) => ids.has(c.id));
}

// deterministic muted poster colour per asset id
const POSTER = [
  '#b9c2d0',
  '#cdbfa6',
  '#bcc9b4',
  '#d0bcbf',
  '#bdb6cd',
  '#c8c6a4',
  '#a9c4c2',
  '#d2c3ac'
];
export function posterColor(id: string): string {
  let h = 0;
  const s = String(id);
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return POSTER[h % POSTER.length];
}

export const VIDEO_EXTS = new Set([
  'mp4',
  'mov',
  'avi',
  'mkv',
  'webm',
  'wmv',
  'm4v',
  'flv',
  'mxf',
  'r3d',
  'braw',
  'mts',
  'm2ts',
  'ts',
  'vob',
  '3gp',
  'rm',
  'f4v',
  'asf',
  'mpg',
  'mpeg',
  'divx'
]);
export const AUDIO_EXTS = new Set([
  'mp3',
  'wav',
  'aac',
  'flac',
  'ogg',
  'm4a',
  'aiff',
  'aif',
  'wma',
  'opus',
  'ac3',
  'dts',
  'caf',
  'ra',
  'amr',
  'mid',
  'midi'
]);
export const IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'tiff',
  'tif',
  'bmp',
  'svg',
  'psd',
  'heic',
  'heif',
  'dng',
  'raw',
  'cr2',
  'nef',
  'arw',
  'raf',
  'avif',
  'exr'
]);

export function detectKind(filename: string): AssetKind {
  if (!filename) return 'video';
  const ext = (filename.split('.').pop() || '').toLowerCase();
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (IMAGE_EXTS.has(ext)) return 'image';
  return 'video';
}

// ─── Render / project settings (shared by the export dialog and the document store) ───
export type ExportResolution = 'source' | '480p' | '720p' | '1080p' | '1440p' | '2160p' | 'custom';
export type CanvasAspectRatio = 'source' | '16:9' | '9:16' | '1:1' | '4:3' | '3:2' | 'custom';
export interface ExportSettings {
  resolution: ExportResolution;
  /** Canvas ratio used by source and height-based resolution presets. */
  aspectRatio?: CanvasAspectRatio;
  fps: number;
  quality: 'source' | 'high' | 'medium' | 'low';
  format: 'auto' | 'mp4' | 'webm';
  // When true, a compatible timeline is exported by stream-copy (no re-encode):
  // faster, lossless, and keeps the source codec (e.g. real H.264 MP4 even when the
  // browser can't ENCODE H.264). Falls back to re-encode when not eligible.
  fastConcat: boolean;
  // Explicit sequence length (seconds). 0 = auto (derived from the clips). When set,
  // the ruler/playhead extend to it and export renders exactly this long.
  duration: number;
  // Custom canvas size (used when resolution === 'custom'). Every asset scales into this.
  customWidth?: number;
  customHeight?: number;
  // Which asset's dimensions define the source aspect for presets. null = auto (first clip).
  baseAssetId?: string | null;
}

/** Target height (px) for each resolution preset; width is derived from source aspect. */
export const RESOLUTION_HEIGHTS: Record<Exclude<ExportResolution, 'source' | 'custom'>, number> = {
  '480p': 480,
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160
};

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  resolution: 'source',
  aspectRatio: 'source',
  fps: 30,
  quality: 'source',
  format: 'auto',
  fastConcat: true,
  duration: 0,
  customWidth: 1920,
  customHeight: 1080,
  baseAssetId: null
};

export const DEFAULT_PROJECT_NAME = 'Untitled Project';

// Per-project metadata persisted alongside the doc + asset manifest.
export interface ProjectMeta {
  name: string;
  settings: ExportSettings;
}
