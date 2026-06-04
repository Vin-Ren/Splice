import { clipDur, type Asset, type Clip } from '../utils/helpers.js';
import { doc, assets } from './document.svelte.js';

export interface MenuItem {
  label?: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
  onClick?: () => void;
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

const ZMAX = 320;

function loadTheme(): 'system' | 'light' | 'dark' {
  const v = localStorage.getItem('splice_theme');
  if (v === 'dark' || v === 'light' || v === 'system') return v;
  return 'system';
}

function applyTheme(t: string) {
  if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else if (t === 'light') document.documentElement.setAttribute('data-theme', 'light');
  else document.documentElement.removeAttribute('data-theme');
}

applyTheme(loadTheme());

// ── single mutable state object — properties are reactive via $state ──
export const ui = $state({
  playhead: 0,
  zoom: 8,
  viewportW: 800,
  bladeMode: false,
  playing: false,
  railOpen: true,
  selectedAssetId: 'a1',
  previewMode: 'timeline' as 'timeline' | 'asset',
  railWidth: 180,
  menu: null as MenuState | null,
  flashId: null as string | null,
  shortcutsOpen: false,
  welcomeDone: !!localStorage.getItem('splice_welcome'),
  onboardingVisible: !localStorage.getItem('splice_onboard'),
  theme: loadTheme() as 'system' | 'light' | 'dark',
  // resizable layout
  timelineHVh: 38,
  propsWidthPct: 40,
});

// ── derived values (computed functions — Svelte $derived in components) ──
export function getTotal(): number {
  return doc.clips.reduce((m: number, c: Clip) => Math.max(m, c.trackStart + clipDur(c)), 0);
}

export function getFitZoom(): number {
  const w = Math.max(120, ui.viewportW - 34);
  return Math.max(0.25, w / Math.max(getTotal(), 0.5));
}

export const zoomMax = ZMAX;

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
      (cl: Clip) => cl.trackId === t.id && ui.playhead >= cl.trackStart && ui.playhead < cl.trackStart + clipDur(cl)
    );
    if (c) return { source: 'timeline', asset: assets.find((x: Asset) => x.id === c.sourceId) ?? null, clip: c };
  }
  return { source: 'timeline', asset: null };
}

// ── action helpers ──
export function seek(t: number) {
  ui.previewMode = 'timeline';
  ui.playhead = Math.max(0, Math.min(getTotal() || 0, t));
}

export function zoomTo(z: number) {
  const fz = getFitZoom();
  ui.zoom = Math.max(fz, Math.min(ZMAX, z));
}

export function fit() {
  ui.zoom = getFitZoom();
}

export function flash(id: string) {
  ui.flashId = id;
  setTimeout(() => { if (ui.flashId === id) ui.flashId = null; }, 380);
}

export function openMenu(x: number, y: number, items: MenuItem[]) {
  ui.menu = { x, y, items };
}

export function closeMenu() {
  ui.menu = null;
}
