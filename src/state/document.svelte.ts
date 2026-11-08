import { forgetMediaHandles } from '../engine/mediaHandles.js';
import { canSplit, resolveTrim, EDIT_EPS, nextMarkerColor } from '../utils/editing.js';
import { validProjectData } from '../utils/projectValidation.js';
import {
  uid,
  markerColor,
  clipDur,
  clampToGap,
  computePaste,
  ripplePlaceClips,
  DEFAULT_EXPORT_SETTINGS,
  DEFAULT_PROJECT_NAME,
  type Doc,
  type Clip,
  type Track,
  type Asset,
  type Marker,
  type MarkerColor,
  type ExportSettings,
  type PasteEntry
} from '../utils/helpers.js';
import {
  canonicalMediaTransform,
  validMediaTransform,
  withIdentityTransform,
  type MediaTransform
} from '../utils/mediaTransform.js';
import { fileStore, bufferReleaser } from '../engine/mediaStore.js';
import { getWaveform, releaseVisuals } from '../engine/visuals.svelte.js';

export type { Doc, Clip, Track, Asset, Marker, MarkerColor };

// ── Clipboard (module-level — not in undo history, survives doc changes) ──────
let clipboard: PasteEntry[] = [];

export function copySelection(): boolean {
  const ids = new Set(
    hist.present.selectedClipIds.length
      ? hist.present.selectedClipIds
      : hist.present.selectedClipId
        ? [hist.present.selectedClipId]
        : []
  );
  if (!ids.size) return false;
  clipboard = hist.present.clips
    .filter((c) => ids.has(c.id))
    .map((c) => ({
      clip: { ...c },
      trackKind: hist.present.tracks.find((t) => t.id === c.trackId)?.kind ?? 'video'
    }));
  return clipboard.length > 0;
}

export function hasClipboard(): boolean {
  return clipboard.length > 0;
}

// Schema 4 added per-project name + render settings and namespaced storage (one
// blob per project under `splice.proj.<id>`, with an active-project pointer and a
// registry so a project switcher can be added later).
const SCHEMA_VERSION = 5;
const ACTIVE_KEY = 'splice.activeProject';
const REGISTRY_KEY = 'splice.projects';
const LEGACY_KEY = 'splice.doc.v2'; // pre-multi-project single-doc key (migrated on first load)
const projKey = (id: string) => `splice.proj.${id}`;

export interface ProjectRegistryEntry {
  id: string;
  name: string;
  updatedAt: number;
  createdAt?: number | null;
}

// Fallback timeline length for a clip dropped from an asset that hasn't reported a
// real duration yet (still demuxing) — matches the default still-image duration.
const DEFAULT_CLIP_DUR = 5;

// Asset metadata we persist so clips can be relinked by name after a reload.
// The media bytes themselves are NOT persisted (localStorage holds JSON, not video) —
// only enough to render a greyed "offline" asset and match a re-imported file by name.
type AssetManifestEntry = Pick<
  Asset,
  'id' | 'name' | 'kind' | 'duration' | 'audioDuration' | 'width' | 'height'
>;

export const INITIAL_DOC: Doc = {
  clips: [],
  tracks: [],
  selectedClipId: null,
  selectedClipIds: [],
  markers: []
};

const NON_HISTORY = new Set([
  'SELECT',
  'MOVE',
  'MOVE_MANY',
  'SPEED',
  'GAIN',
  'CHANNEL_GAIN',
  'PITCH',
  'TRIM',
  'MOVE_MARKER',
  'SET_TRANSFORM'
]);

// Convenience: build the selection fields from a single primary id (or none).
function selOne(id: string | null): { selectedClipId: string | null; selectedClipIds: string[] } {
  return { selectedClipId: id, selectedClipIds: id ? [id] : [] };
}

export interface Action {
  type: string;
  id?: string | null;
  ids?: string[]; // SELECT (marquee): replace the whole selection set
  additive?: boolean; // SELECT: toggle `id` in/out of the set (shift/ctrl-click)
  moves?: { id: string; trackStart: number; trackId: string }[]; // MOVE_MANY: group drag
  baseClips?: Clip[]; // immutable layout captured at drag start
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
  channel?: 'leftGain' | 'rightGain';
  playhead?: number;
  name?: string;
  dir?: 'up' | 'down';
  doc?: Doc;
  time?: number;
  label?: string;
  color?: MarkerColor;
  marker?: Marker;
  updates?: Partial<Omit<Marker, 'id'>>;
  transform?: MediaTransform;
}

export function docReducer(doc: Doc, a: Action): Doc {
  const { clips, tracks } = doc;
  switch (a.type) {
    case 'SELECT': {
      // Marquee: replace the entire set.
      if (a.ids) {
        const ids = a.ids.filter((id) => clips.some((c) => c.id === id));
        return {
          ...doc,
          selectedClipIds: ids,
          selectedClipId: ids.length ? ids[ids.length - 1] : null
        };
      }
      // Shift/Ctrl-click: toggle one clip in/out of the set.
      if (a.additive && a.id) {
        const set = doc.selectedClipIds.includes(a.id)
          ? doc.selectedClipIds.filter((x) => x !== a.id)
          : [...doc.selectedClipIds, a.id];
        return {
          ...doc,
          selectedClipIds: set,
          selectedClipId: set.length ? set[set.length - 1] : null
        };
      }
      // Plain click / clear: single selection.
      return { ...doc, ...selOne(a.id ?? null) };
    }
    case 'MOVE': {
      const base = a.baseClips ?? clips;
      const clip = base.find((c) => c.id === a.clipId);
      if (!clip) return doc;
      return {
        ...doc,
        clips: ripplePlaceClips(base, [{ ...clip, trackStart: Math.max(0, a.newStart!) }])
      };
    }
    case 'RESTORE_DRAG':
      return a.baseClips ? { ...doc, clips: a.baseClips } : doc;
    case 'MOVE_MANY': {
      const moves = a.moves;
      if (!moves || !moves.length) return doc;
      const base = a.baseClips ?? clips;
      const proposed = moves.map((m) => {
        const c = base.find((c) => c.id === m.id);
        return c ? { ...c, trackStart: m.trackStart, trackId: m.trackId } : null;
      });
      if (proposed.some((c) => !c)) return doc;
      return { ...doc, clips: ripplePlaceClips(base, proposed as Clip[]) };
    }
    case 'CREATE_TRACK_AND_MOVE': {
      const base = a.baseClips ?? clips;
      const clip = base.find((c) => c.id === a.clipId);
      if (!clip) return doc;
      const kind = tracks.find((t) => t.id === clip.trackId)?.kind ?? 'video';
      const track: Track = {
        id: uid('t'),
        kind,
        muted: false,
        name: `${kind === 'audio' ? 'Audio' : 'Video'} ${tracks.filter((t) => t.kind === kind).length + 1}`
      };
      return {
        ...doc,
        tracks: [...tracks, track],
        clips: base.map((c) =>
          c.id === clip.id
            ? { ...c, trackId: track.id, trackStart: Math.max(0, a.t ?? c.trackStart) }
            : c
        )
      };
    }
    case 'SEPARATE_AUDIO': {
      const clip = clips.find((c) => c.id === a.clipId);
      if (
        !clip ||
        clip.audioDisabled ||
        !a.asset ||
        a.asset.kind !== 'video' ||
        a.asset.missing ||
        a.asset.loading ||
        tracks.find((t) => t.id === clip.trackId)?.kind !== 'video'
      )
        return doc;
      const sourceIndex = tracks.findIndex((t) => t.id === clip.trackId);
      const muted = tracks[sourceIndex].muted;
      const end = clip.trackStart + clipDur(clip);
      const available = tracks
        .map((track, index) => ({ track, distance: Math.abs(index - sourceIndex) }))
        .filter(
          ({ track }) =>
            track.kind === 'audio' &&
            track.muted === muted &&
            !clips.some(
              (c) =>
                c.trackId === track.id &&
                c.trackStart < end - EDIT_EPS &&
                c.trackStart + clipDur(c) > clip.trackStart + EDIT_EPS
            )
        )
        .sort((a, b) => a.distance - b.distance)[0]?.track;
      const track: Track = available ?? {
        id: uid('t'),
        kind: 'audio',
        muted,
        name: `Audio ${tracks.filter((t) => t.kind === 'audio').length + 1}`
      };
      const audio: Clip = { ...clip, id: uid('c'), trackId: track.id, audioDisabled: false };
      return {
        ...doc,
        tracks: available ? tracks : [...tracks, track],
        clips: [...clips.map((c) => (c.id === clip.id ? { ...c, audioDisabled: true } : c)), audio],
        ...selOne(audio.id)
      };
    }
    case 'SPLIT': {
      const i = clips.findIndex((c) => c.id === a.clipId);
      if (i < 0) return doc;
      const c = clips[i];
      const offset = a.t! - c.trackStart;
      if (!canSplit(c, a.t!)) return doc;
      const srcCut = c.in + offset * c.speed;
      const left: Clip = { ...c, out: srcCut };
      const right: Clip = { ...c, id: uid('c'), in: srcCut, trackStart: c.trackStart + offset };
      const next = clips.slice();
      next.splice(i, 1, left, right);
      return { ...doc, clips: next, ...selOne(right.id) };
    }
    case 'DELETE': {
      // The delete tool targets one clip; keyboard/menu actions use the selection.
      // Ripple each track by the duration removed before each surviving clip.
      const ids = new Set(
        a.clipId
          ? [a.clipId]
          : doc.selectedClipIds.length
            ? doc.selectedClipIds
            : doc.selectedClipId
              ? [doc.selectedClipId]
              : []
      );
      if (!ids.size) return doc;
      const removed = clips.filter((c) => ids.has(c.id));
      if (!removed.length) return doc;
      let next = clips.filter((c) => !ids.has(c.id));
      if (!a.leaveGap) {
        next = next.map((c) => {
          const shift = removed
            .filter((r) => r.trackId === c.trackId && r.trackStart < c.trackStart)
            .reduce((s, r) => s + clipDur(r), 0);
          return shift ? { ...c, trackStart: c.trackStart - shift } : c;
        });
      }
      return { ...doc, clips: next, ...selOne(null) };
    }
    case 'MOVE_TO_TRACK': {
      const base = a.baseClips ?? clips;
      const c = base.find((x) => x.id === a.clipId);
      if (!c) return doc;
      return {
        ...doc,
        clips: ripplePlaceClips(base, [
          { ...c, trackId: a.trackId!, trackStart: Math.max(0, a.t ?? c.trackStart) }
        ])
      };
    }
    case 'CREATE_TRACK_AND_DROP': {
      const trackId = a.trackId || uid('t');
      const kindLabel = a.kind === 'audio' ? 'Audio' : 'Video';
      const sameKind = tracks.filter((t) => t.kind === a.kind).length;
      const newTrack: Track = {
        id: trackId,
        name: kindLabel + ' ' + (sameKind + 1),
        muted: false,
        kind: a.kind!
      };
      // Never create a zero-length clip — an asset still loading reports duration 0,
      // which would otherwise drop a 1-frame sliver that can't be grabbed/trimmed.
      const dur = a.asset!.duration > 0 ? a.asset!.duration : DEFAULT_CLIP_DUR;
      const start = clampToGap(Math.max(0, a.t!), dur, []);
      const nc: Clip = {
        id: a.id || uid('c'),
        sourceId: a.asset!.id,
        in: 0,
        out: dur,
        speed: 1,
        gain: 1,
        pitchSemitones: 0,
        trackStart: start,
        trackId
      };
      return { ...doc, tracks: [...tracks, newTrack], clips: [...clips, nc], ...selOne(nc.id) };
    }
    case 'DROP': {
      const dur = a.asset!.duration > 0 ? a.asset!.duration : DEFAULT_CLIP_DUR;
      const start = Math.max(0, a.t!);
      const nc: Clip = {
        id: a.id || uid('c'),
        sourceId: a.asset!.id,
        in: 0,
        out: dur,
        speed: 1,
        gain: 1,
        pitchSemitones: 0,
        trackStart: start,
        trackId: a.trackId!
      };
      return { ...doc, clips: ripplePlaceClips(clips, [nc]), ...selOne(nc.id) };
    }
    case 'DUPLICATE': {
      const c = clips.find((x) => x.id === (a.clipId || doc.selectedClipId));
      if (!c) return doc;
      const start = c.trackStart + clipDur(c);
      const clone: Clip = { ...c, id: a.id || uid('c'), trackStart: start };
      return { ...doc, clips: ripplePlaceClips(clips, [clone]), ...selOne(clone.id) };
    }
    case 'TRIM': {
      const c = clips.find((c) => c.id === a.clipId);
      if (!c) return doc;
      const edge =
        Math.abs(a.trackStart! - c.trackStart) > EDIT_EPS || Math.abs(a.in! - c.in) > EDIT_EPS
          ? 'l'
          : 'r';
      const time = edge === 'l' ? a.trackStart! : c.trackStart + (a.out! - c.in) / c.speed;
      const result = resolveTrim(
        c,
        assets.find((x) => x.id === c.sourceId) ?? null,
        clips,
        edge,
        time,
        [],
        1,
        true,
        tracks.find((t) => t.id === c.trackId)?.kind === 'audio'
      );
      if (!result || sameGeometry(c, result.clip)) return doc;
      return { ...doc, clips: clips.map((x) => (x.id === c.id ? result.clip : x)) };
    }
    case 'SET_TRANSFORM': {
      if (!a.clipId || !validMediaTransform(a.transform)) return doc;
      const c = clips.find((x) => x.id === a.clipId);
      if (
        !c ||
        tracks.find((t) => t.id === c.trackId)?.kind !== 'video' ||
        !['video', 'image'].includes(assets.find((x) => x.id === c.sourceId)?.kind ?? '')
      )
        return doc;
      return {
        ...doc,
        clips: clips.map((x) =>
          x.id === c.id ? { ...x, transform: canonicalMediaTransform(a.transform) } : x
        )
      };
    }
    case 'SPEED': {
      if (!Number.isFinite(a.v)) return doc;
      const base = a.baseClips ?? clips;
      const c = base.find((c) => c.id === doc.selectedClipId);
      if (!c) return doc;
      return {
        ...doc,
        clips: ripplePlaceClips(base, [{ ...c, speed: Math.max(0.1, Math.min(4, a.v!)) }])
      };
    }
    case 'PITCH':
      if (!Number.isFinite(a.v)) return doc;
      return {
        ...doc,
        clips: clips.map((c) =>
          c.id === doc.selectedClipId
            ? { ...c, pitchSemitones: Math.max(-12, Math.min(12, a.v!)) }
            : c
        )
      };
    case 'CHANNEL_GAIN':
      if (!Number.isFinite(a.v) || !a.channel || !['leftGain', 'rightGain'].includes(a.channel))
        return doc;
      return {
        ...doc,
        clips: clips.map((c) =>
          c.id === doc.selectedClipId ? { ...c, [a.channel!]: Math.max(0, Math.min(2, a.v!)) } : c
        )
      };
    case 'GAIN':
      return {
        ...doc,
        clips: clips.map((c) =>
          c.id === doc.selectedClipId ? { ...c, gain: Math.max(0, a.v!) } : c
        )
      };
    case 'SET_IN':
    case 'SET_OUT': {
      const c = clips.find((c) => c.id === doc.selectedClipId);
      if (!c) return doc;
      const result = resolveTrim(
        c,
        assets.find((x) => x.id === c.sourceId) ?? null,
        clips,
        a.type === 'SET_IN' ? 'l' : 'r',
        a.playhead!,
        [],
        1,
        true,
        tracks.find((t) => t.id === c.trackId)?.kind === 'audio'
      );
      if (
        !result ||
        Math.abs(result.value - a.playhead!) > EDIT_EPS ||
        sameGeometry(c, result.clip)
      )
        return doc;
      return { ...doc, clips: clips.map((x) => (x.id === c.id ? result.clip : x)) };
    }
    case 'ADD_TRACK': {
      const kind = a.kind || 'video';
      const kindLabel = kind === 'audio' ? 'Audio' : 'Video';
      const sameKind = tracks.filter((t) => t.kind === kind).length;
      const n: Track = { id: uid('t'), name: kindLabel + ' ' + (sameKind + 1), muted: false, kind };
      return { ...doc, tracks: [...tracks, n] };
    }
    case 'REMOVE_TRACK': {
      if (tracks.length <= 1) return doc;
      return {
        ...doc,
        tracks: tracks.filter((t) => t.id !== a.id),
        clips: clips.filter((c) => c.trackId !== a.id)
      };
    }
    case 'MOVE_TRACK': {
      const i = tracks.findIndex((t) => t.id === a.id);
      const j = a.dir === 'up' ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= tracks.length) return doc;
      const next = tracks.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return { ...doc, tracks: next };
    }
    case 'TOGGLE_MUTE':
      return { ...doc, tracks: tracks.map((t) => (t.id === a.id ? { ...t, muted: !t.muted } : t)) };
    case 'ADD_MARKER': {
      const src = a.marker;
      const id = src?.id || a.id || uid('m');
      const time = Math.max(0, src?.time ?? a.time ?? a.t ?? a.playhead ?? 0);
      const label = (src?.label ?? a.label ?? a.name ?? '').trim();
      const rawColor = src?.color ?? a.color;
      const color = markerColor(
        rawColor,
        nextMarkerColor((doc.markers ?? []).filter((m) => m.id !== id))
      );
      const marker: Marker = { id, time, label, color };
      const current = (doc.markers ?? []).filter((m) => m.id !== id);
      const next = [...current, marker].sort((x, y) => x.time - y.time);
      return { ...doc, markers: next };
    }
    case 'UPDATE_MARKER': {
      const current = doc.markers ?? [];
      if (!a.id) return doc;
      const u = a.updates;
      const next = current
        .map((m) => {
          if (m.id !== a.id) return m;
          const rawColor = u?.color ?? a.color;
          const nextColor = markerColor(rawColor ?? m.color);
          const nextLabel =
            u?.label !== undefined
              ? u.label.trim()
              : a.label !== undefined
                ? a.label.trim()
                : m.label;
          const nextTime =
            u?.time !== undefined
              ? Math.max(0, u.time)
              : a.time !== undefined
                ? Math.max(0, a.time)
                : m.time;
          return {
            ...m,
            label: nextLabel,
            color: nextColor,
            time: nextTime
          };
        })
        .sort((x, y) => x.time - y.time);
      return { ...doc, markers: next };
    }
    case 'DELETE_MARKER': {
      const current = doc.markers ?? [];
      if (!a.id) return doc;
      return { ...doc, markers: current.filter((m) => m.id !== a.id) };
    }
    case 'CLEAR_MARKERS':
      return { ...doc, markers: [] };
    case 'MOVE_MARKER': {
      const current = doc.markers ?? [];
      if (!a.id) return doc;
      const time = Math.max(0, a.time ?? a.t ?? 0);
      const next = current
        .map((m) => (m.id === a.id ? { ...m, time } : m))
        .sort((x, y) => x.time - y.time);
      return { ...doc, markers: next };
    }
    case 'RESET': {
      const incoming = a.doc ?? INITIAL_DOC;
      return {
        ...incoming,
        markers: (incoming.markers ?? []).map((m) => ({ ...m, color: markerColor(m.color) }))
      };
    }
    default:
      return doc;
  }
}

interface LoadedProject {
  id: string;
  name: string;
  settings: ExportSettings;
  doc: Doc;
  assets: Asset[];
}

function emptyProject(id: string): LoadedProject {
  return {
    id,
    name: DEFAULT_PROJECT_NAME,
    settings: { ...DEFAULT_EXPORT_SETTINGS },
    doc: INITIAL_DOC,
    assets: []
  };
}

function normalizeProjectSettings(raw?: Partial<ExportSettings>): ExportSettings {
  const settings = { ...DEFAULT_EXPORT_SETTINGS, ...(raw ?? {}) };
  // Older projects used explicit W×H for custom resolution. Preserve that shape
  // as a custom ratio instead of applying the new source-ratio default.
  if (raw?.aspectRatio === undefined)
    settings.aspectRatio = raw?.resolution === 'custom' ? 'custom' : 'source';
  return settings;
}

/** Migrate only known .splice generations; future versions stay visibly incompatible. */
function migratePortableProject(value: Record<string, unknown>): Record<string, unknown> | null {
  const fileVersion = value.fileVersion,
    schemaVersion = value.schemaVersion;
  if (
    !Number.isInteger(fileVersion) ||
    !Number.isInteger(schemaVersion) ||
    ![0, 1].includes(fileVersion as number) ||
    (schemaVersion as number) < 1 ||
    (schemaVersion as number) > SCHEMA_VERSION ||
    (fileVersion === 0 && schemaVersion === SCHEMA_VERSION) ||
    !validProjectData(value)
  )
    return null;
  if (schemaVersion === SCHEMA_VERSION && fileVersion === 1) return value;
  return {
    ...value,
    fileVersion: 1,
    schemaVersion: SCHEMA_VERSION,
    clips: (value.clips as Clip[]).map(withIdentityTransform)
  };
}

// Parse a stored per-project blob into a LoadedProject (or null if invalid/wrong schema).
function parseProjectBlob(id: string, raw: string | null): LoadedProject | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!validProjectData(parsed)) return null;
    if (![4, SCHEMA_VERSION].includes(parsed.schemaVersion)) return null;
    let { clips, tracks } = parsed;
    const { selectedClipId } = parsed;
    if (!Array.isArray(clips) || !Array.isArray(tracks)) return null;
    // Deduplicate tracks (can accumulate when uid counter resets across reloads)
    const seenIds = new Set<string>();
    tracks = tracks.filter((t: Track) => {
      if (seenIds.has(t.id)) return false;
      seenIds.add(t.id);
      return true;
    });
    clips = clips
      .filter((c: Clip) => seenIds.has(c.trackId))
      .map((c: Clip) => ({
        ...withIdentityTransform(c),
        pitchSemitones: Number.isFinite(c.pitchSemitones)
          ? Math.max(-12, Math.min(12, c.pitchSemitones!))
          : 0
      }));
    const clipIds = new Set(clips.map((c: Clip) => c.id));
    const selectedClipIds: string[] = Array.isArray(parsed.selectedClipIds)
      ? parsed.selectedClipIds.filter((id: string) => clipIds.has(id))
      : selectedClipId && clipIds.has(selectedClipId)
        ? [selectedClipId]
        : [];
    // Restore the asset bin as OFFLINE stubs — media must be re-imported (relink by name).
    const restoredAssets: Asset[] = Array.isArray(parsed.assets)
      ? parsed.assets.map((a: AssetManifestEntry) => ({
          id: a.id,
          name: a.name,
          kind: a.kind,
          duration: a.duration,
          audioDuration: a.audioDuration,
          width: a.width,
          height: a.height,
          missing: true,
          loading: false
        }))
      : [];
    const markers: Marker[] = Array.isArray(parsed.markers)
      ? parsed.markers
          .map((m: Marker): Marker => ({
            id: m.id,
            time: Math.max(0, m.time),
            label: typeof m.label === 'string' ? m.label.slice(0, 100) : '',
            color: markerColor(m.color)
          }))
          .sort((x: Marker, y: Marker) => x.time - y.time)
      : [];
    return {
      id,
      name: typeof parsed.name === 'string' && parsed.name ? parsed.name : DEFAULT_PROJECT_NAME,
      settings: normalizeProjectSettings(parsed.settings),
      doc: {
        clips,
        tracks,
        selectedClipId: clipIds.has(selectedClipId)
          ? selectedClipId
          : (selectedClipIds.at(-1) ?? null),
        selectedClipIds,
        markers
      },
      assets: restoredAssets
    };
  } catch {
    return null;
  }
}

// Resolve which project to open and load it. Handles first-run (mint a fresh id)
// and one-time migration of the pre-multi-project `splice.doc.v2` blob.
function loadActiveProject(): LoadedProject {
  try {
    let activeId = localStorage.getItem(ACTIVE_KEY);

    // First run with no active pointer: migrate a legacy single-doc blob if present.
    if (!activeId) {
      const legacy = localStorage.getItem(LEGACY_KEY);
      activeId = uid('p');
      localStorage.setItem(ACTIVE_KEY, activeId);
      if (legacy) {
        // Explicitly migrate the known pre-multiproject schema 3 blob. Never
        // restamp unknown or future data as if it were a current project.
        try {
          const old = JSON.parse(legacy);
          if (old?.schemaVersion === 3 && validProjectData(old)) {
            localStorage.setItem(
              projKey(activeId),
              JSON.stringify({
                ...old,
                schemaVersion: SCHEMA_VERSION,
                clips: old.clips.map(withIdentityTransform)
              })
            );
          }
        } catch {
          /* ignore corrupt legacy blob */
        }
        localStorage.removeItem(LEGACY_KEY);
      }
    }

    const loaded =
      parseProjectBlob(activeId, localStorage.getItem(projKey(activeId))) ?? emptyProject(activeId);
    return loaded;
  } catch {
    return emptyProject(uid('p'));
  }
}

function readRegistry(): ProjectRegistryEntry[] {
  try {
    const raw = localStorage.getItem(REGISTRY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeRegistry(entries: ProjectRegistryEntry[]) {
  try {
    localStorage.setItem(REGISTRY_KEY, JSON.stringify(entries));
  } catch {
    /* quota */
  }
}

interface HistoryState {
  past: Doc[];
  present: Doc;
  future: Doc[];
}

const _loaded = loadActiveProject();

// ── Svelte 5 rune-based store ──
const hist = $state<HistoryState>({
  past: [],
  present: _loaded.doc,
  future: []
});

// Active project identity + per-project settings (reactive). Render settings used
// to live in ui.exportSettings; they're now persisted per project here.
export const project = $state<{ id: string; name: string; settings: ExportSettings }>({
  id: _loaded.id,
  name: _loaded.name,
  settings: _loaded.settings
});

// Bumped whenever a STORED project becomes active (project switch or .splice import;
// the initial load is the effect's first run). Lets the UI react to "a project came
// back" — e.g. prompt the user to relink offline media. Not bumped for newProject(),
// which starts empty and has nothing to relink.
export const projectLoad = $state({ epoch: 0 });

let _saveTimer = 0;

// Synchronously write the active project blob + pointer + registry entry.
function persistNow(): boolean {
  const p = hist.present;
  try {
    const manifest: AssetManifestEntry[] = assets.map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      duration: a.duration,
      audioDuration: a.audioDuration,
      width: a.width,
      height: a.height
    }));
    const previousRaw = localStorage.getItem(projKey(project.id));
    const serialized = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      name: project.name,
      settings: project.settings,
      clips: p.clips,
      tracks: p.tracks,
      selectedClipId: p.selectedClipId,
      selectedClipIds: p.selectedClipIds,
      markers: p.markers ?? [],
      assets: manifest
    });
    localStorage.setItem(projKey(project.id), serialized);
    localStorage.setItem(ACTIVE_KEY, project.id);
    // Preserve creation dates and avoid marking unchanged projects as updated on open.
    const registry = readRegistry();
    const previous = registry.find((entry) => entry.id === project.id);
    const now = Date.now();
    const reg = registry.filter((e) => e.id !== project.id);
    reg.push({
      id: project.id,
      name: project.name,
      createdAt: previous?.createdAt ?? (previous || previousRaw ? null : now),
      updatedAt: previous && previousRaw === serialized ? previous.updatedAt : now
    });
    writeRegistry(reg);
    return true;
  } catch {
    return false;
  }
}

// Flush pending autosave work before long-running exports or page lifecycle changes.
export function flushProjectSave(): boolean {
  clearTimeout(_saveTimer);
  _saveTimer = 0;
  return persistNow();
}

function scheduleSave() {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(persistNow, 350) as unknown as number;
}

function releaseAssetUrls() {
  for (const a of assets) {
    if (a.objectUrl) {
      try {
        URL.revokeObjectURL(a.objectUrl);
      } catch {
        /* already revoked */
      }
    }
  }
}

// Drop the retained raw Files for the current assets (or all, when clearing/switching
// projects) so they don't accumulate across sessions.
function releaseFiles(ids?: Iterable<string>) {
  if (ids) {
    const arr = [...ids];
    for (const id of arr) fileStore.delete(id);
    bufferReleaser(arr);
    releaseVisuals(arr);
  } else {
    fileStore.clear();
    bufferReleaser();
    releaseVisuals();
  }
}

// ── Project lifecycle ──────────────────────────────────────────────────────────
// Start a fresh project: new id, default name/settings, empty doc + asset bin.
// Not undoable — switching projects is a context change, so history is reset.
// `savePrevious` is false only when the outgoing project is being deleted (so we
// don't re-persist/resurrect it).
export function newProject(savePrevious = true) {
  if (trimSnapshot) dispatch({ type: 'CANCEL_TRIM' });
  if (savePrevious) persistNow();
  releaseAssetUrls();
  releaseFiles();
  assets.splice(0, assets.length);
  project.id = uid('p');
  project.name = DEFAULT_PROJECT_NAME;
  project.settings = { ...DEFAULT_EXPORT_SETTINGS };
  hist.past = [];
  hist.present = INITIAL_DOC;
  hist.future = [];
  persistNow();
}

// Make a parsed project the active one: swap in its doc/assets/settings + persist.
function activateLoaded(loaded: LoadedProject) {
  trimSnapshot = null;
  releaseAssetUrls();
  releaseFiles();
  assets.splice(0, assets.length, ...loaded.assets);
  project.id = loaded.id;
  project.name = loaded.name;
  project.settings = loaded.settings;
  hist.past = [];
  hist.present = loaded.doc;
  hist.future = [];
  localStorage.setItem(ACTIVE_KEY, loaded.id);
  persistNow();
  projectLoad.epoch++;
}

// Switch to an existing saved project, loading its doc + asset stubs + settings.
// App tries saved file handles before asking for manual relinking.
export function openProject(id: string, savePrevious = true) {
  if (id === project.id) return;
  if (trimSnapshot) dispatch({ type: 'CANCEL_TRIM' });
  if (savePrevious) persistNow(); // flush current project before switching
  const loaded = parseProjectBlob(id, localStorage.getItem(projKey(id)));
  if (!loaded) return; // missing/corrupt — ignore
  activateLoaded(loaded);
}

// Delete a saved project. Deleting the active project switches to the most-recent
// remaining one (or a fresh project) WITHOUT re-saving the deleted one.
export function deleteProject(id: string) {
  void forgetMediaHandles(id);
  try {
    localStorage.removeItem(projKey(id));
  } catch {
    /* ignore */
  }
  writeRegistry(readRegistry().filter((e) => e.id !== id));
  if (id === project.id) {
    const next = listProjects()[0];
    if (next) openProject(next.id, false);
    else newProject(false);
  }
}

export function separateAudioReason(clip: Clip, asset: Asset | null): string | null {
  if (!asset || asset.missing || asset.loading)
    return 'Source media is unavailable or still loading.';
  if (asset.kind !== 'video' || doc.tracks.find((t) => t.id === clip.trackId)?.kind !== 'video')
    return 'Select a video clip.';
  if (clip.audioDisabled) return 'Audio has already been split to a track.';
  if (!getWaveform(asset.id))
    return 'No decoded audio available. The source may be silent or still preparing.';
  return null;
}
export function separateAudio(clip: Clip, asset: Asset | null) {
  if (separateAudioReason(clip, asset)) return;
  dispatch({ type: 'SEPARATE_AUDIO', clipId: clip.id, asset: asset! });
}

export function renameProject(name: string) {
  project.name = name.trim() || DEFAULT_PROJECT_NAME;
  scheduleSave();
}

/** Rename an inactive project without switching or releasing current media. */
export function renameSavedProject(id: string, name: string): boolean {
  const nextName = name.trim();
  if (!nextName) return false;
  if (id === project.id) {
    const previousName = project.name;
    project.name = nextName;
    if (flushProjectSave()) return true;
    project.name = previousName;
    return false;
  }
  try {
    const raw = localStorage.getItem(projKey(id));
    if (!raw) return false;
    const blob = JSON.parse(raw);
    if (blob.name === nextName) return true;
    localStorage.setItem(projKey(id), JSON.stringify({ ...blob, name: nextName }));
    writeRegistry(
      readRegistry().map((entry) =>
        entry.id === id ? { ...entry, name: nextName, updatedAt: Date.now() } : entry
      )
    );
    return true;
  } catch {
    return false;
  }
}

// ── Portable project file (.splice) ─────────────────────────────────────────────
// A .splice file is the project blob (name + settings + doc + asset MANIFEST) as
// JSON. Media bytes are NOT included (same as localStorage persistence) — on import
// assets come back as offline stubs to relink by re-importing the files.
const PROJECT_FILE_MAGIC = 'splice.project';
const PROJECT_FILE_EXT = 'splice';

// Serialize the active project to a .splice JSON string.
export function exportProjectJSON(): string {
  const p = hist.present;
  const manifest: AssetManifestEntry[] = assets.map((a) => ({
    id: a.id,
    name: a.name,
    kind: a.kind,
    duration: a.duration,
    audioDuration: a.audioDuration,
    width: a.width,
    height: a.height
  }));
  return JSON.stringify(
    {
      magic: PROJECT_FILE_MAGIC,
      fileVersion: 1,
      schemaVersion: SCHEMA_VERSION,
      name: project.name,
      settings: project.settings,
      clips: p.clips,
      tracks: p.tracks,
      selectedClipId: p.selectedClipId,
      selectedClipIds: p.selectedClipIds,
      markers: p.markers ?? [],
      assets: manifest
    },
    null,
    2
  );
}

/** Suggested download filename for the active project, e.g. "My Edit.splice". */
export function projectFileName(): string {
  const base =
    (project.name || 'project')
      .trim()
      .replace(/[^\w.-]+/g, '_')
      .replace(/^[_.]+|_+$/g, '') || 'project';
  return `${base}.${PROJECT_FILE_EXT}`;
}

// Import a .splice file as a NEW project (fresh id, becomes active). Returns an error
// string on failure, or null on success.
export function importProjectJSON(text: string): string | null {
  let parsed: { magic?: string; fileVersion?: number; schemaVersion?: number };
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'Not a valid .splice file (could not parse JSON).';
  }
  if (!parsed || parsed.magic !== PROJECT_FILE_MAGIC) return 'Not a Splice project file.';
  const migrated = migratePortableProject(parsed as Record<string, unknown>);
  if (!migrated) return 'Project file is corrupt or incompatible.';
  const id = uid('p');
  const loaded = parseProjectBlob(id, JSON.stringify(migrated));
  if (!loaded) return 'Project file is corrupt or incompatible.';
  if (trimSnapshot) dispatch({ type: 'CANCEL_TRIM' });
  persistNow(); // save current project before switching into the imported one
  activateLoaded(loaded);
  return null;
}

export function listProjects(): ProjectRegistryEntry[] {
  return readRegistry()
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

let onValidEdit = () => {};
export function setValidEditHandler(handler: () => void) {
  onValidEdit = handler;
}
function sameGeometry(a: Clip, b: Clip) {
  return (
    Math.abs(a.in - b.in) < EDIT_EPS &&
    Math.abs(a.out - b.out) < EDIT_EPS &&
    Math.abs(a.trackStart - b.trackStart) < EDIT_EPS
  );
}
let trimSnapshot: Doc | null = null;
let transformSnapshot: Doc | null = null;
let transformClipId: string | null = null;
let markerDragSnapshot: Doc | null = null;
export function dispatch(action: Action) {
  if (action.type === 'BEGIN_TRANSFORM') {
    transformSnapshot ??= hist.present;
    transformClipId ??= action.clipId ?? null;
    return;
  }
  if (action.type === 'COMMIT_TRANSFORM') {
    if (!transformSnapshot) return;
    const before = transformSnapshot;
    transformSnapshot = null;
    transformClipId = null;
    if (JSON.stringify(before.clips) !== JSON.stringify(hist.present.clips)) {
      hist.past = [...hist.past, before];
      hist.future = [];
      scheduleSave();
    }
    return;
  }
  if (action.type === 'CANCEL_TRANSFORM') {
    if (transformSnapshot && transformClipId) {
      const before = transformSnapshot.clips.find((c) => c.id === transformClipId);
      if (before) {
        hist.present = {
          ...hist.present,
          clips: hist.present.clips.map((c) => {
            if (c.id !== transformClipId) return c;
            if (before.transform === undefined) {
              const { transform: _transform, ...rest } = c;
              return rest;
            }
            return { ...c, transform: before.transform };
          })
        };
      }
    }
    transformSnapshot = null;
    transformClipId = null;
    scheduleSave();
    return;
  }
  if (action.type === 'BEGIN_TRIM') {
    trimSnapshot ??= hist.present;
    return;
  }
  if (action.type === 'COMMIT_TRIM' || action.type === 'CANCEL_TRIM') {
    if (!trimSnapshot) return;
    const before = trimSnapshot;
    trimSnapshot = null;
    if (action.type === 'CANCEL_TRIM') hist.present = before;
    else if (JSON.stringify(before.clips) !== JSON.stringify(hist.present.clips)) {
      hist.past = [...hist.past, before];
      hist.future = [];
    }
    scheduleSave();
    return;
  }
  if (action.type === 'BEGIN_MARKER_DRAG') {
    markerDragSnapshot ??= hist.present;
    return;
  }
  if (action.type === 'COMMIT_MARKER_DRAG' || action.type === 'CANCEL_MARKER_DRAG') {
    if (!markerDragSnapshot) return;
    const before = markerDragSnapshot;
    markerDragSnapshot = null;
    if (action.type === 'CANCEL_MARKER_DRAG') {
      hist.present = before;
      scheduleSave();
    } else if (JSON.stringify(before.markers) !== JSON.stringify(hist.present.markers)) {
      hist.past = [...hist.past, before];
      hist.future = [];
      scheduleSave();
    }
    return;
  }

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
  if (action.type === 'PASTE') {
    if (!clipboard.length) return;
    const newClips = computePaste(clipboard, action.playhead ?? 0, hist.present);
    if (!newClips.length) return;
    const newIds = newClips.map((c) => c.id);
    const next: typeof doc = {
      ...doc,
      clips: ripplePlaceClips(doc.clips, newClips),
      selectedClipId: newIds[newIds.length - 1],
      selectedClipIds: newIds
    };
    hist.past = [...hist.past, hist.present];
    hist.present = next;
    hist.future = [];
    scheduleSave();
    return;
  }

  const next = docReducer(hist.present, action);
  if (next !== hist.present && ['SPLIT', 'SET_IN', 'SET_OUT'].includes(action.type)) onValidEdit();
  if (next === hist.present) return;
  if (
    NON_HISTORY.has(action.type) ||
    action.type === 'RESTORE_DRAG' ||
    (['MOVE_TO_TRACK', 'CREATE_TRACK_AND_MOVE'].includes(action.type) && action.baseClips)
  ) {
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
  get clips() {
    return hist.present.clips;
  },
  get tracks() {
    return hist.present.tracks;
  },
  get selectedClipId() {
    return hist.present.selectedClipId;
  },
  get selectedClipIds() {
    return hist.present.selectedClipIds;
  },
  get markers() {
    return hist.present.markers ?? [];
  }
};

export const canUndo = {
  get value() {
    return hist.past.length > 0;
  }
};
export const canRedo = {
  get value() {
    return hist.future.length > 0;
  }
};

// Always create a NEW track of the given kind and drop the asset at t=0.
// Use this when the user explicitly wants a new track rather than appending to an existing one.
export function addAssetToNewTrack(asset: Asset, kind: 'video' | 'audio'): string | null {
  if (!asset || asset.missing) return null;
  const newId = uid('c');
  dispatch({ type: 'CREATE_TRACK_AND_DROP', id: newId, asset, t: 0, kind });
  return newId;
}

// Append an asset to the timeline without drag-and-drop — the tap-to-add path used
// on touch/mobile, where dragging from the bin onto a lane isn't available. Drops the
// clip just after the last clip on the first track of a matching kind, or creates one.
// Returns the new clip id (to flash it) or null if the asset can't be placed.
export function addAssetToTimeline(asset: Asset, t?: number): string | null {
  if (!asset || asset.missing) return null;
  const kind: 'video' | 'audio' = asset.kind === 'audio' ? 'audio' : 'video';
  const newId = uid('c');
  const track = hist.present.tracks.find((tk) => tk.kind === kind);
  if (track) {
    const targetT =
      t ??
      hist.present.clips
        .filter((c) => c.trackId === track.id)
        .reduce((m, c) => Math.max(m, c.trackStart + clipDur(c)), 0);
    dispatch({ type: 'DROP', id: newId, asset, t: targetT, trackId: track.id });
  } else {
    dispatch({ type: 'CREATE_TRACK_AND_DROP', id: newId, asset, t: t ?? 0, kind });
  }
  return newId;
}

// Assets live outside the undoable doc (they are the session media bin).
// Restored as OFFLINE stubs after a reload so clips can relink by name.
export const assets = $state<Asset[]>(_loaded.assets);

export function addAssets(newAssets: Asset[]) {
  for (const a of newAssets) assets.push(a);
}

// Set an asset's default duration (seconds). Intended for images, whose timeline
// length is arbitrary. Only affects clips created from this point on — existing copies
// on the timeline keep their length (edit a clip directly to resize it). Subsecond
// values are allowed.
export function setAssetDuration(assetId: string, seconds: number) {
  const idx = assets.findIndex((a) => a.id === assetId);
  if (idx < 0) return;
  const dur = Math.max(0.05, seconds);
  assets.splice(idx, 1, { ...assets[idx], duration: dur });
  scheduleSave();
}

// Remove an asset from the bin and ripple-delete every clip that referenced it.
export function removeAsset(assetId: string) {
  const idx = assets.findIndex((a) => a.id === assetId);
  if (idx < 0) return;
  // Release the image preview blob URL so it isn't leaked.
  const url = assets[idx].objectUrl;
  if (url) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* already revoked */
    }
  }
  void forgetMediaHandles(project.id, assetId);
  releaseFiles([assetId]);
  assets.splice(idx, 1);
  // Drop clips sourced from this asset (history step so it's undoable).
  const next = hist.present.clips.filter((c) => c.sourceId !== assetId);
  if (next.length !== hist.present.clips.length) {
    hist.past = [...hist.past, hist.present];
    const keptIds = new Set(next.map((c) => c.id));
    const selIds = hist.present.selectedClipIds.filter((id) => keptIds.has(id));
    hist.present = {
      ...hist.present,
      clips: next,
      selectedClipId:
        hist.present.selectedClipId && keptIds.has(hist.present.selectedClipId)
          ? hist.present.selectedClipId
          : null,
      selectedClipIds: selIds
    };
    hist.future = [];
  }
}

// Remove every asset from the bin and ripple-delete all clips that reference them.
// Single undoable history step. Returns the number of assets cleared.
export function clearAssets(): number {
  if (assets.length === 0) return 0;
  const count = assets.length;
  for (const a of assets) {
    if (a.objectUrl) {
      try {
        URL.revokeObjectURL(a.objectUrl);
      } catch {
        /* already revoked */
      }
    }
  }
  const removedIds = new Set(assets.map((a) => a.id));
  for (const id of removedIds) void forgetMediaHandles(project.id, id);
  releaseFiles(removedIds);
  assets.splice(0, assets.length);
  const next = hist.present.clips.filter((c) => !removedIds.has(c.sourceId));
  if (next.length !== hist.present.clips.length) {
    hist.past = [...hist.past, hist.present];
    hist.present = { ...hist.present, clips: next, selectedClipId: null, selectedClipIds: [] };
    hist.future = [];
  }
  return count;
}

// Auto-persist the Doc + asset manifest whenever either changes (debounced).
// Reading hist.present and the asset fields here registers the reactive deps;
// this also means live TRIM/MOVE edits survive a reload (they previously didn't).
$effect.root(() => {
  $effect(() => {
    const _p = hist.present;
    // touch the asset fields we persist so metadata changes (duration after demux,
    // missing→online after relink) also trigger a save
    const _a = assets
      .map((a) => `${a.id}:${a.name}:${a.duration}:${a.audioDuration}:${a.missing}`)
      .join('|');
    // touch project meta so name / render-setting edits also persist
    const _m = `${project.id}:${project.name}:${JSON.stringify(project.settings)}`;
    void _p;
    void _a;
    void _m;
    scheduleSave();
  });
});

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
        height: imported.height
      });
      hist.present = {
        ...hist.present,
        clips: hist.present.clips.map((c: Clip) =>
          c.sourceId === existingId ? { ...c, missing: false } : c
        )
      };
    } else {
      assets.push(imported);
    }
  }
}
