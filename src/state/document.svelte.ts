import {
  uid, clipDur, clipInterval, clampToGap,
  INITIAL_TRACKS, INITIAL_ASSETS, INITIAL_CLIPS,
  type Doc, type Clip, type Track, type Asset,
} from '../utils/helpers.js';

export type { Doc, Clip, Track, Asset };

const SCHEMA_VERSION = 1;
const STORAGE_KEY = 'splice.doc.v1';

export const INITIAL_DOC: Doc = {
  clips: INITIAL_CLIPS,
  tracks: INITIAL_TRACKS,
  selectedClipId: 'c1',
};

const NON_HISTORY = new Set(['SELECT', 'MOVE', 'SPEED', 'GAIN', 'TRIM']);

export interface Action {
  type: string;
  id?: string | null;
  clipId?: string;
  trackId?: string;
  newStart?: number;
  t?: number;
  leaveGap?: boolean;
  asset?: Asset;
  kind?: 'video' | 'audio';
  in?: number;
  out?: number;
  trackStart?: number;
  v?: number;
  playhead?: number;
  name?: string;
  doc?: Doc;
}

function docReducer(doc: Doc, a: Action): Doc {
  const { clips, tracks } = doc;
  switch (a.type) {
    case 'SELECT':
      return { ...doc, selectedClipId: a.id ?? null };
    case 'MOVE':
      return { ...doc, clips: clips.map((c) => c.id === a.clipId ? { ...c, trackStart: a.newStart! } : c) };
    case 'SPLIT': {
      const i = clips.findIndex((c) => c.id === a.clipId);
      if (i < 0) return doc;
      const c = clips[i];
      const offset = a.t! - c.trackStart;
      const dur = clipDur(c);
      if (offset <= 0.001 || offset >= dur - 0.001) return doc;
      const srcCut = c.in + offset * c.speed;
      const left: Clip = { ...c, out: srcCut };
      const right: Clip = { ...c, id: uid('c'), in: srcCut, trackStart: c.trackStart + offset };
      const next = clips.slice();
      next.splice(i, 1, left, right);
      return { ...doc, clips: next, selectedClipId: right.id };
    }
    case 'DELETE': {
      const c = clips.find((x) => x.id === doc.selectedClipId);
      if (!c) return doc;
      const dur = clipDur(c);
      let next = clips.filter((x) => x.id !== c.id);
      if (!a.leaveGap) {
        next = next.map((x) =>
          x.trackId === c.trackId && x.trackStart > c.trackStart
            ? { ...x, trackStart: x.trackStart - dur } : x);
      }
      return { ...doc, clips: next, selectedClipId: null };
    }
    case 'MOVE_TO_TRACK': {
      const c = clips.find((x) => x.id === a.clipId);
      if (!c) return doc;
      const dur = clipDur(c);
      const others = clips.filter((x) => x.trackId === a.trackId && x.id !== c.id).map(clipInterval);
      const start = clampToGap(Math.max(0, a.t ?? c.trackStart), dur, others);
      return { ...doc, clips: clips.map((x) => x.id === a.clipId ? { ...x, trackId: a.trackId!, trackStart: start } : x) };
    }
    case 'CREATE_TRACK_AND_DROP': {
      const trackId = a.trackId || uid('t');
      const kindLabel = a.kind === 'audio' ? 'Audio' : 'Video';
      const sameKind = tracks.filter((t) => t.kind === a.kind).length;
      const newTrack: Track = { id: trackId, name: kindLabel + ' ' + (sameKind + 1), muted: false, kind: a.kind! };
      const start = clampToGap(Math.max(0, a.t!), a.asset!.duration, []);
      const nc: Clip = { id: a.id || uid('c'), sourceId: a.asset!.id, in: 0, out: a.asset!.duration, speed: 1, gain: 1, trackStart: start, trackId };
      return { ...doc, tracks: [...tracks, newTrack], clips: [...clips, nc], selectedClipId: nc.id };
    }
    case 'DROP': {
      const dur = a.asset!.duration;
      const others = clips.filter((c) => c.trackId === a.trackId).map(clipInterval);
      const start = clampToGap(Math.max(0, a.t!), dur, others);
      const nc: Clip = { id: a.id || uid('c'), sourceId: a.asset!.id, in: 0, out: a.asset!.duration, speed: 1, gain: 1, trackStart: start, trackId: a.trackId! };
      return { ...doc, clips: [...clips, nc], selectedClipId: nc.id };
    }
    case 'DUPLICATE': {
      const c = clips.find((x) => x.id === (a.clipId || doc.selectedClipId));
      if (!c) return doc;
      const others = clips.filter((x) => x.trackId === c.trackId).map(clipInterval);
      const start = clampToGap(c.trackStart + clipDur(c), clipDur(c), others);
      const clone: Clip = { ...c, id: a.id || uid('c'), trackStart: start };
      return { ...doc, clips: [...clips, clone], selectedClipId: clone.id };
    }
    case 'TRIM':
      return { ...doc, clips: clips.map((c) => c.id === a.clipId
        ? { ...c, in: a.in!, out: a.out!, trackStart: a.trackStart! } : c) };
    case 'SPEED':
      return { ...doc, clips: clips.map((c) => c.id === doc.selectedClipId ? { ...c, speed: Math.max(0.1, a.v!) } : c) };
    case 'GAIN':
      return { ...doc, clips: clips.map((c) => c.id === doc.selectedClipId ? { ...c, gain: Math.max(0, a.v!) } : c) };
    case 'SET_IN':
      return { ...doc, clips: clips.map((c) => {
        if (c.id !== doc.selectedClipId) return c;
        const srcAt = c.in + (a.playhead! - c.trackStart) * c.speed;
        const ni = Math.max(0, Math.min(c.out - c.speed * 0.1, srcAt));
        return { ...c, in: ni, trackStart: Math.max(0, a.playhead!) };
      }) };
    case 'SET_OUT':
      return { ...doc, clips: clips.map((c) => {
        if (c.id !== doc.selectedClipId) return c;
        const srcAt = c.in + (a.playhead! - c.trackStart) * c.speed;
        const no = Math.max(c.in + c.speed * 0.1, srcAt);
        return { ...c, out: no };
      }) };
    case 'ADD_TRACK': {
      const kind = a.kind || 'video';
      const kindLabel = kind === 'audio' ? 'Audio' : 'Video';
      const sameKind = tracks.filter((t) => t.kind === kind).length;
      const n: Track = { id: uid('t'), name: kindLabel + ' ' + (sameKind + 1), muted: false, kind };
      return { ...doc, tracks: [...tracks, n] };
    }
    case 'REMOVE_TRACK': {
      if (tracks.length <= 1) return doc;
      return { ...doc, tracks: tracks.filter((t) => t.id !== a.id), clips: clips.filter((c) => c.trackId !== a.id) };
    }
    case 'TOGGLE_MUTE':
      return { ...doc, tracks: tracks.map((t) => t.id === a.id ? { ...t, muted: !t.muted } : t) };
    case 'RENAME_TRACK':
      return { ...doc, tracks: tracks.map((t) => t.id === a.id ? { ...t, name: a.name! } : t) };
    case 'RESET':
      return a.doc ?? INITIAL_DOC;
    default:
      return doc;
  }
}

function loadDoc(): Doc {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return INITIAL_DOC;
    const parsed = JSON.parse(raw);
    if (parsed.schemaVersion !== SCHEMA_VERSION) return INITIAL_DOC;
    let { clips, tracks, selectedClipId } = parsed;
    if (!Array.isArray(clips) || !Array.isArray(tracks)) return INITIAL_DOC;
    // Deduplicate tracks (can accumulate when uid counter resets across reloads)
    const seenIds = new Set<string>();
    tracks = tracks.filter((t: Track) => { if (seenIds.has(t.id)) return false; seenIds.add(t.id); return true; });
    clips = clips.filter((c: Clip) => seenIds.has(c.trackId));
    return { clips, tracks, selectedClipId: selectedClipId ?? null };
  } catch {
    return INITIAL_DOC;
  }
}

interface HistoryState {
  past: Doc[];
  present: Doc;
  future: Doc[];
}

// ── Svelte 5 rune-based store ──
const hist = $state<HistoryState>({
  past: [],
  present: loadDoc(),
  future: [],
});

let _saveTimer = 0;

function scheduleSave() {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => {
    const p = hist.present;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        clips: p.clips,
        tracks: p.tracks,
        selectedClipId: p.selectedClipId,
      }));
    } catch { /* quota or private mode */ }
  }, 350) as unknown as number;
}

export function dispatch(action: Action) {
  if (action.type === 'UNDO') {
    if (!hist.past.length) return;
    const past = hist.past.slice();
    const prev = past.pop()!;
    hist.past = past;
    hist.future = [hist.present, ...hist.future];
    hist.present = prev;
    scheduleSave();
    return;
  }
  if (action.type === 'REDO') {
    if (!hist.future.length) return;
    const [next, ...rest] = hist.future;
    hist.past = [...hist.past, hist.present];
    hist.present = next;
    hist.future = rest;
    scheduleSave();
    return;
  }
  if (action.type === 'BEGIN') {
    hist.past = [...hist.past, hist.present];
    hist.future = [];
    return;
  }
  const next = docReducer(hist.present, action);
  if (next === hist.present) return;
  if (NON_HISTORY.has(action.type)) {
    hist.present = next;
  } else {
    hist.past = [...hist.past, hist.present];
    hist.present = next;
    hist.future = [];
    scheduleSave();
  }
}

// readable proxies for components
export const doc = {
  get clips() { return hist.present.clips; },
  get tracks() { return hist.present.tracks; },
  get selectedClipId() { return hist.present.selectedClipId; },
};

export const canUndo = { get value() { return hist.past.length > 0; } };
export const canRedo = { get value() { return hist.future.length > 0; } };

// Assets live outside the undoable doc (they are the session media bin)
export const assets = $state<Asset[]>(INITIAL_ASSETS);

export function addAssets(newAssets: Asset[]) {
  for (const a of newAssets) assets.push(a);
}

// Relink missing clips when user re-imports a file matching by name
export function relinkByName(importedAssets: Asset[]) {
  for (const imported of importedAssets) {
    const existingIdx = assets.findIndex((a: Asset) => a.name === imported.name);
    if (existingIdx >= 0) {
      const existing = assets[existingIdx];
      const existingId = existing.id;
      assets.splice(existingIdx, 1, {
        ...existing,
        missing: false,
        duration: imported.duration,
        width: imported.width,
        height: imported.height,
      });
      hist.present = {
        ...hist.present,
        clips: hist.present.clips.map((c: Clip) =>
          c.sourceId === existingId ? { ...c, missing: false } : c
        ),
      };
    } else {
      assets.push(imported);
    }
  }
}
