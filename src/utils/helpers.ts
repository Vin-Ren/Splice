// ─── Pure helpers — ported verbatim from reference/timeline.jsx ───

export const FPS = 30;
export const FRAME = 1 / FPS;

export type AssetKind = 'video' | 'audio' | 'image';

export interface Asset {
  id: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  kind: AssetKind;
  missing?: boolean;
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
  trackStart: number;
  trackId: string;
  missing?: boolean;
}

export interface Doc {
  clips: Clip[];
  tracks: Track[];
  selectedClipId: string | null;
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

// MM:SS for the ruler (tighter)
export function formatRuler(sec: number): string {
  sec = Math.max(0, sec || 0);
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(m)}:${p(s)}`;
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
  let best = Math.max(0, desiredStart), bestDist = Infinity;
  for (const [lo, hi] of gaps) {
    const cl = Math.max(lo, Math.min(hi, desiredStart));
    const d = Math.abs(cl - desiredStart);
    if (d < bestDist) { bestDist = d; best = cl; }
  }
  return Math.max(0, best);
}

// snap a time to the nearest target within a pixel threshold
export function snapValue(time: number, targets: number[], zoom: number, px = 7): { value: number; snapped: boolean } {
  const thr = px / zoom;
  let best = time, bestDist = thr, hit = false;
  for (const t of targets) {
    const d = Math.abs(time - t);
    if (d < bestDist) { bestDist = d; best = t; hit = true; }
  }
  return { value: best, snapped: hit };
}

let _uidSeq = 0;
export function uid(prefix: string): string {
  _uidSeq++;
  return `${prefix}${Date.now().toString(36)}${_uidSeq.toString(36)}`;
}

// deterministic muted poster colour per asset id
const POSTER = [
  '#b9c2d0', '#cdbfa6', '#bcc9b4', '#d0bcbf',
  '#bdb6cd', '#c8c6a4', '#a9c4c2', '#d2c3ac',
];
export function posterColor(id: string): string {
  let h = 0;
  const s = String(id);
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return POSTER[h % POSTER.length];
}

export const INITIAL_TRACKS: Track[] = [
  { id: 't1', name: 'Video 1', muted: false, kind: 'video' },
];

export const INITIAL_ASSETS: Asset[] = [
  { id: 'a1', name: 'beach_sunset_4k.mp4', duration: 83, width: 1920, height: 1080, kind: 'video' },
  { id: 'a2', name: 'interview_take_02.mov', duration: 142, width: 1920, height: 1080, kind: 'video' },
  { id: 'a3', name: 'drone_flyover_reel.mp4', duration: 54, width: 3840, height: 2160, kind: 'video' },
  { id: 'a4', name: 'voiceover_final.wav', duration: 96, width: 0, height: 0, kind: 'audio' },
  { id: 'a5', name: 'music_bed_loop.mp3', duration: 120, width: 0, height: 0, kind: 'audio' },
  { id: 'a6', name: 'title_card.png', duration: 5, width: 1920, height: 1080, kind: 'image' },
  { id: 'a7', name: 'lower_third.png', duration: 5, width: 1920, height: 1080, kind: 'image' },
];

export const INITIAL_CLIPS: Clip[] = [
  { id: 'c1', sourceId: 'a1', in: 0, out: 28, speed: 1, gain: 1, trackStart: 0, trackId: 't1' },
  { id: 'c2', sourceId: 'a2', in: 12, out: 46, speed: 1, gain: 0.8, trackStart: 28, trackId: 't1' },
  { id: 'c3', sourceId: 'a3', in: 0, out: 18, speed: 1.5, gain: 1.2, trackStart: 62, trackId: 't1' },
];

export const VIDEO_EXTS = new Set(['mp4','mov','avi','mkv','webm','wmv','m4v','flv','mxf','r3d','braw','mts','m2ts','ts','vob','3gp','rm','f4v','asf','mpg','mpeg','divx']);
export const AUDIO_EXTS = new Set(['mp3','wav','aac','flac','ogg','m4a','aiff','aif','wma','opus','ac3','dts','caf','ra','amr','mid','midi']);
export const IMAGE_EXTS = new Set(['png','jpg','jpeg','gif','webp','tiff','tif','bmp','svg','psd','heic','heif','dng','raw','cr2','nef','arw','raf','avif','exr']);

export function detectKind(filename: string): AssetKind {
  if (!filename) return 'video';
  const ext = (filename.split('.').pop() || '').toLowerCase();
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (IMAGE_EXTS.has(ext)) return 'image';
  return 'video';
}

const _MOCK_NAMES = [
  'b_roll_city_night.mp4', 'product_closeup_01.mov', 'screen_capture_demo.webm',
  'timelapse_clouds.mp4', 'vox_pop_street.mov', 'logo_sting_final.mp4',
  'voiceover_v3.wav', 'music_ambient.mp3', 'grade_lut_preview.png',
];
let _mockIdx = 0;
export function makeMockAsset(name?: string | null): Asset {
  const nm = name || _MOCK_NAMES[_mockIdx % _MOCK_NAMES.length];
  const kind = detectKind(nm);
  const vidPresets = [
    { width: 1920, height: 1080 }, { width: 1280, height: 720 }, { width: 3840, height: 2160 },
  ];
  const p = (kind === 'video' || kind === 'image') ? vidPresets[_mockIdx % vidPresets.length] : { width: 0, height: 0 };
  const duration = kind === 'image' ? 5 : 10 + Math.floor(Math.random() * 110);
  _mockIdx += 1;
  return { id: uid('a'), name: nm, duration, width: p.width, height: p.height, kind };
}
