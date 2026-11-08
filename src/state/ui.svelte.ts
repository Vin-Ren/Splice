import { fitZoom, findMarkerNear, nextMarker, prevMarker, EDIT_EPS } from '../utils/editing.js';
import { clipDur, type Asset, type Clip, type Marker, type MarkerColor } from '../utils/helpers.js';
import { doc, assets, project, setValidEditHandler } from './document.svelte.js';
import { APP_VERSION } from '../version.js';

// Re-export the shared render-settings types/consts (defined in helpers so the
// document store can own per-project settings without importing this module).
export { RESOLUTION_HEIGHTS } from '../utils/helpers.js';
export type { ExportResolution, ExportSettings } from '../utils/helpers.js';

export interface MenuItem {
  label?: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
  onClick?: () => void;
  icon?: 'edit' | 'loop' | 'start' | 'end' | 'clear' | 'delete';
  colorPicker?: { value: MarkerColor; onChange: (color: MarkerColor) => void };
}

export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

export interface PreviewFrame {
  source: 'asset' | 'timeline';
  asset: Asset | null;
  clip?: Clip;
}

export interface ExportJob {
  status: 'setup' | 'running' | 'done' | 'error' | 'canceled' | 'format-retry';
  saved?: boolean;
  committing?: boolean;
  pct: number;
  etaSec: number | null;
  message?: string;
  url?: string; // object URL of the finished file
  filename?: string;
  note?: string; // explanation shown on the done screen (e.g. why WebM not MP4)
  sizeBytes?: number; // size of the finished file
}

// Zoom is pixels per second. Explicit navigation uses duration-aware bounds;
// editing the timeline never forces a zoom change. FIT remains a one-shot action.
const ZMAX = 320;

function loadTheme(): 'system' | 'light' | 'dark' {
  if (typeof localStorage === 'undefined') return 'system';
  const v = localStorage.getItem('splice_theme');
  if (v === 'dark' || v === 'light' || v === 'system') return v;
  return 'system';
}

function applyTheme(t: string) {
  if (typeof document === 'undefined') return;
  if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else if (t === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
}

export function setTheme(theme: 'system' | 'light' | 'dark') {
  ui.theme = theme;
  try {
    localStorage.setItem('splice_theme', theme);
  } catch {
    /* storage can be unavailable */
  }
  applyTheme(theme);
}

function loadPlaybackVolumePercent(): number {
  try {
    const saved = localStorage.getItem('splice_playback_volume');
    if (saved === null) return 100;
    const value = Number(saved);
    return Number.isFinite(value) ? Math.round(Math.max(0, Math.min(200, value))) : 100;
  } catch {
    return 100;
  }
}

applyTheme(loadTheme());

// ── single mutable state object — properties are reactive via $state ──
export const ui = $state({
  playhead: 0,
  // User seeks re-cue audio; normal clock ticks only update playhead.
  seekRevision: 0,
  playbackRate: 1,
  playbackVolumePercent: loadPlaybackVolumePercent(),
  zoom: 8,
  viewportW: 800,
  bladeMode: false,
  deleteMode: false,
  playing: false,
  playbackPreparing: false,
  markerNavigationAnchorId: null as string | null,
  exportRangeOnly: false,
  // True while the user is dragging the playhead/ruler/scrub bar. Lets playback continue:
  // the rAF clock stops overwriting the playhead, and audio is muted during the drag then
  // re-cued from the drop point on release (see App.svelte).
  scrubbing: false,
  loop: false,
  loopMarkerIds: null as [string, string] | null,
  pendingLoopEndpoint: null as { id: string; edge: 'start' | 'end' } | null,
  railOpen: true,
  // Mobile-only: which lower panel shows under the fixed preview (ignored on desktop).
  mobilePanel: (doc.clips.length > 0 ? 'timeline' : 'media') as 'media' | 'props' | 'timeline',
  selectedAssetId: 'a1',
  // Which kind of item was focused most recently — drives what the settings panel
  // shows (asset properties vs. project settings).
  lastFocused: 'asset' as 'asset' | 'clip',
  previewMode: 'timeline' as 'timeline' | 'asset',
  // Transform inspector/handles share this editor preference; corner scaling is
  // always proportional, while side handles are available only when unlocked.
  transformAspectLocked: true,
  railWidth: 180,
  menu: null as MenuState | null,
  flashId: null as string | null,
  shortcutsOpen: false,
  aboutOpen: false,
  welcomeDone: typeof localStorage !== 'undefined' && !!localStorage.getItem('splice_welcome'),
  onboardingVisible: typeof localStorage === 'undefined' || !localStorage.getItem('splice_onboard'),
  theme: loadTheme() as 'system' | 'light' | 'dark',
  // resizable layout
  timelineHVh: 38,
  propsWidthPct: 40,
  // export job (null = idle / dialog closed). Render settings now live per-project
  // in the document store (project.settings).
  exportJob: null as ExportJob | null,
  exportReady: false,
  exportPreparation: '',
  // Human-readable progress log for the current/last export — a running narrative
  // (stage transitions, fast-remux vs re-encode, milestones, result) shown in the
  // export dialog so a long render isn't an opaque progress bar. Reset per export.
  exportLog: [] as string[],
  // project settings dialog visibility
  projectSettingsOpen: false,
  projectManagerOpen: false,
  // "report an issue" dialog visibility
  reportOpen: false,
  // "new project" chooser (blank vs. import .splice) visibility
  newProjectOpen: false,
  // "relink media" prompt — shown when a (re)loaded project has offline assets whose
  // bytes must be re-imported (media isn't persisted, only the manifest).
  relinkPromptOpen: false,
  // "what's new" changelog dialog. `changelogSince` is the version the user last saw —
  // entries newer than it are flagged NEW. Auto-shown on a version bump (see App), or
  // opened manually (since = current version, so nothing is flagged).
  changelogOpen: false,
  changelogSince: APP_VERSION,
  // marker editor modal (marker id or null when closed)
  editingMarkerId: null as string | null,
  // Onboarding "you did it" flags for actions that can't be inferred from doc state
  // alone (this session only). Set at the relevant handlers; read by the guide.
  tour: {
    moved: false,
    resized: false,
    exported: false,
    sharedFile: false,
    openedProjects: false,
    tracks: false
  },
  // in-page confirm dialog (replaces native confirm())
  confirm: null as { message: string; title: string; confirmLabel: string; danger: boolean } | null
});

export function setPlaybackVolumePercent(percent: number, persist = false) {
  const next = Number.isFinite(percent) ? Math.round(Math.max(0, Math.min(200, percent))) : 100;
  ui.playbackVolumePercent = next;
  if (persist) {
    try {
      localStorage.setItem('splice_playback_volume', String(next));
    } catch {
      /* private mode */
    }
  }
}

// ── in-page confirm dialog ──
let _confirmResolve: ((v: boolean) => void) | null = null;

export function askConfirm(
  message: string,
  opts: { title?: string; confirmLabel?: string; danger?: boolean } = {}
): Promise<boolean> {
  // Resolve any prior pending confirm as cancelled before opening a new one.
  if (_confirmResolve) {
    _confirmResolve(false);
    _confirmResolve = null;
  }
  return new Promise((resolve) => {
    _confirmResolve = resolve;
    ui.confirm = {
      message,
      title: opts.title ?? 'Confirm',
      confirmLabel: opts.confirmLabel ?? 'OK',
      danger: opts.danger ?? false
    };
  });
}

export function resolveConfirm(value: boolean) {
  ui.confirm = null;
  const r = _confirmResolve;
  _confirmResolve = null;
  r?.(value);
}

// ── derived values (computed functions — Svelte $derived in components) ──
export function getTotal(): number {
  return doc.clips.reduce((m: number, c: Clip) => Math.max(m, c.trackStart + clipDur(c)), 0);
}

// Sequence/export length: the explicit project duration if set, else the clips' extent.
export function getDuration(): number {
  return project.settings.duration > 0 ? project.settings.duration : getTotal();
}

// Visible/navigable timeline extent: never shorter than the clips or markers, so a sequence length
// set below the content still shows (and lets you reach) the overhanging clips and markers.
export function getTimelineEnd(): number {
  const markerMax = doc.markers?.length
    ? doc.markers.reduce((m: number, x: Marker) => Math.max(m, x.time), 0)
    : 0;
  return Math.max(getDuration(), getTotal(), markerMax);
}

export function getFitZoom(): number {
  return fitZoom(ui.viewportW, getTimelineEnd());
}

export const zoomMax = ZMAX;
export function getZoomMin(): number {
  return getFitZoom() * 0.8;
}

export function getSelectedClip(): Clip | null {
  return doc.clips.find((c: Clip) => c.id === doc.selectedClipId) ?? null;
}

export function getPreviewFrame(): PreviewFrame {
  if (ui.previewMode === 'asset' && ui.selectedAssetId) {
    const a = assets.find((x: Asset) => x.id === ui.selectedAssetId);
    if (a) return { source: 'asset', asset: a };
  }
  const videoTracks = doc.tracks.filter((t) => t.kind !== 'audio');
  for (const t of videoTracks) {
    const c = doc.clips.find(
      (cl: Clip) =>
        cl.trackId === t.id &&
        ui.playhead >= cl.trackStart &&
        ui.playhead < cl.trackStart + clipDur(cl)
    );
    if (c)
      return {
        source: 'timeline',
        asset: assets.find((x: Asset) => x.id === c.sourceId) ?? null,
        clip: c
      };
  }
  return { source: 'timeline', asset: null };
}

// ── action helpers ──
export function seek(t: number) {
  ui.previewMode = 'timeline';
  ui.playhead = Math.max(0, Math.min(getTimelineEnd() || 0, t));
  ui.markerNavigationAnchorId = findMarkerNear(doc.markers, ui.playhead, EDIT_EPS)?.id ?? null;
  ui.seekRevision++;
}

export function zoomTo(z: number) {
  // Leave a little room after the timeline at the widest view, while keeping the
  // content readable. Apply the limit on navigation so edits do not move the view.
  ui.zoom = Math.max(getZoomMin(), Math.min(ZMAX, z));
}

export function fit() {
  ui.zoom = getFitZoom();
}

export function flash(id: string) {
  ui.flashId = id;
  setTimeout(() => {
    if (ui.flashId === id) ui.flashId = null;
  }, 380);
}

// Open the changelog. `since` flags entries newer than that version as NEW; omit it
// (manual open from the brand logo) to show the notes without any NEW badges.
export function openChangelog(since?: string) {
  ui.changelogSince = since ?? APP_VERSION;
  ui.changelogOpen = true;
}

export function openMenu(x: number, y: number, items: MenuItem[]) {
  ui.menu = { x, y, items };
}

export function closeMenu() {
  ui.menu = null;
}

setValidEditHandler(() => {
  ui.playing = false;
});

// Resolve by id so a loop follows marker moves and safely disappears on deletion.
export function getLoopRange() {
  if (!ui.loopMarkerIds) return null;
  const [a, b] = ui.loopMarkerIds.map((id) => doc.markers.find((m) => m.id === id));
  if (!a || !b || a.time === b.time) return null;
  return { start: Math.min(a.time, b.time), end: Math.max(a.time, b.time) };
}

export function loopBetweenMarkers(a: Marker, b: Marker) {
  if (a.time === b.time) return;
  ui.pendingLoopEndpoint = null;
  ui.loopMarkerIds = [a.id, b.id];
  ui.loop = true;
  seek(Math.min(a.time, b.time));
}

export function getLoopEndpoint(edge: 'start' | 'end') {
  const pending = ui.pendingLoopEndpoint;
  if (pending && doc.markers.some((m) => m.id === pending.id)) {
    return pending.edge === edge ? doc.markers.find((m) => m.id === pending.id) : undefined;
  }
  if (!getLoopRange()) return undefined;
  const markers = ui.loopMarkerIds!.map((id) => doc.markers.find((m) => m.id === id)!);
  markers.sort((a, b) => a.time - b.time);
  return markers[edge === 'start' ? 0 : 1];
}

export function canSetLoopEndpoint(marker: Marker, edge: 'start' | 'end') {
  const other = getLoopEndpoint(edge === 'start' ? 'end' : 'start');
  return !other || (edge === 'start' ? marker.time < other.time : marker.time > other.time);
}

export function setLoopEndpoint(marker: Marker, edge: 'start' | 'end') {
  if (!doc.markers.some((m) => m.id === marker.id) || !canSetLoopEndpoint(marker, edge)) return;
  const other = getLoopEndpoint(edge === 'start' ? 'end' : 'start');
  if (!other) {
    ui.pendingLoopEndpoint = { id: marker.id, edge };
    return;
  }
  const start = edge === 'start' ? marker : other;
  const end = edge === 'end' ? marker : other;
  ui.loopMarkerIds = [start.id, end.id];
  ui.pendingLoopEndpoint = null;
  ui.loop = true;
  // Preserve running/paused transport state; re-cue inside the completed range.
  if (ui.playhead < start.time || ui.playhead >= end.time) seek(start.time);
}

export function getPlaybackBounds() {
  return (ui.loop && getLoopRange()) || { start: 0, end: getTimelineEnd() };
}

// Playback clock ticks preserve the last marker jump; explicit seeks reset it.
export function getPreviousNavigationMarker() {
  const anchor = doc.markers.find((m) => m.id === ui.markerNavigationAnchorId);
  if (ui.playing && anchor && ui.playhead >= anchor.time - EDIT_EPS) {
    const next = nextMarker(doc.markers, anchor.time);
    if (!next || ui.playhead < next.time - EDIT_EPS)
      return prevMarker(doc.markers, anchor.time, EDIT_EPS);
  }
  return prevMarker(
    doc.markers,
    ui.playhead,
    ui.playing ? Math.max(0.1, ui.playbackRate * 0.5) : 0.1
  );
}
