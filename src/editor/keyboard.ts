import { dispatch, doc, copySelection } from '../state/document.svelte.js';
import {
  ui,
  seek,
  getPlaybackBounds,
  getPreviousNavigationMarker,
  flash
} from '../state/ui.svelte.js';
import { uid, FRAME, type Marker } from '../utils/helpers.js';
import { findMarkerNear, nextMarker, nextMarkerColor } from '../utils/editing.js';

/** Register editor shortcuts and return their lifecycle cleanup. */
export function installEditorKeyboard() {
  function stepFrame(dir: number) {
    ui.playing = false;
    ui.previewMode = 'timeline';
    const bounds = getPlaybackBounds();
    seek(Math.max(bounds.start, Math.min(bounds.end, ui.playhead + dir * FRAME)));
  }

  function jump(where: 'start' | 'end') {
    ui.playing = false;
    ui.previewMode = 'timeline';
    const bounds = getPlaybackBounds();
    seek(where === 'start' ? bounds.start : bounds.end);
  }

  // J/K/L shuttle: K pauses, L plays/faster, J slower (no reverse playback support).
  const SPEED_LADDER = [0.25, 0.5, 1, 1.5, 2, 4];
  function shuttle(dir: 1 | -1) {
    ui.previewMode = 'timeline';
    if (!ui.playing) {
      ui.playing = true;
      ui.playbackRate = 1;
      return;
    }
    let idx = SPEED_LADDER.indexOf(ui.playbackRate);
    if (idx < 0) idx = SPEED_LADDER.indexOf(1);
    ui.playbackRate = SPEED_LADDER[Math.max(0, Math.min(SPEED_LADDER.length - 1, idx + dir))];
  }

  function duplicateSelected() {
    if (!doc.selectedClipId) return;
    const newId = `c${Date.now()}`;
    dispatch({ type: 'DUPLICATE', id: newId, clipId: doc.selectedClipId });
    flash(newId);
  }

  // ── keyboard map ──

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const tag = ((e.target as HTMLElement)?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (
      (e.target as HTMLElement)?.isContentEditable ||
      document.querySelector('[role="dialog"], .shortcuts-overlay')
    )
      return;
    const mod = e.metaKey || e.ctrlKey;
    // Let native copy handle selected property/help text before clip shortcuts.
    if (mod && e.key.toLowerCase() === 'c' && window.getSelection()?.toString()) return;
    if (mod && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) dispatch({ type: 'REDO' });
      else dispatch({ type: 'UNDO' });
    } else if (mod && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      dispatch({ type: 'REDO' });
    } else if (mod && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      copySelection();
    } else if (mod && (e.key === 'v' || e.key === 'V')) {
      e.preventDefault();
      dispatch({ type: 'PASTE', playhead: ui.playhead });
    } else if (mod && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      duplicateSelected();
    } else if (e.code === 'Space') {
      e.preventDefault();
      ui.previewMode = 'timeline';
      ui.playing = !ui.playing;
    } else if (e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      ui.playing = false;
      ui.playbackRate = 1;
    } else if (e.key === 'l' || e.key === 'L') {
      e.preventDefault();
      shuttle(1);
    } else if (e.key === 'j' || e.key === 'J') {
      e.preventDefault();
      shuttle(-1);
    } else if (e.key === ',' || e.key === 'ArrowLeft') {
      e.preventDefault();
      stepFrame(e.shiftKey ? -10 : -1);
    } else if (e.key === '.' || e.key === 'ArrowRight') {
      e.preventDefault();
      stepFrame(e.shiftKey ? 10 : 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      jump('start');
    } else if (e.key === 'End') {
      e.preventDefault();
      jump('end');
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      if (doc.selectedClipId)
        dispatch({ type: 'SPLIT', clipId: doc.selectedClipId, t: ui.playhead });
    } else if (!mod && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      duplicateSelected();
    } else if (e.key === 'b' || e.key === 'B') {
      e.preventDefault();
      ui.bladeMode = !ui.bladeMode;
      ui.deleteMode = false;
    } else if (e.key === 'i' || e.key === 'I') {
      e.preventDefault();
      dispatch({ type: 'SET_IN', playhead: ui.playhead });
    } else if (e.key === 'o' || e.key === 'O') {
      e.preventDefault();
      dispatch({ type: 'SET_OUT', playhead: ui.playhead });
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('splice-navigation', { detail: { kind: 'fit' } }));
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      window.dispatchEvent(
        new CustomEvent('splice-navigation', { detail: { kind: 'zoom', zoom: ui.zoom * 1.3 } })
      );
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      window.dispatchEvent(
        new CustomEvent('splice-navigation', { detail: { kind: 'zoom', zoom: ui.zoom / 1.3 } })
      );
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ui.pendingLoopEndpoint = null;
      ui.bladeMode = false;
      ui.deleteMode = false;
      dispatch({ type: 'SELECT', id: null });
    } else if (e.key === '?') {
      e.preventDefault();
      ui.shortcutsOpen = !ui.shortcutsOpen;
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      dispatch({ type: 'DELETE', leaveGap: e.altKey || e.shiftKey });
    } else if (e.code === 'KeyM' || e.key === 'm' || e.key === 'M' || e.key === 'µ') {
      if (e.altKey && !e.shiftKey) {
        e.preventDefault();
        const near = findMarkerNear(doc.markers, ui.playhead, 8 / ui.zoom);
        if (near) dispatch({ type: 'DELETE_MARKER', id: near.id });
      } else if (e.shiftKey && (mod || e.altKey)) {
        e.preventDefault();
        const prev = getPreviousNavigationMarker();
        if (prev) {
          seek(prev.time);
          flash(prev.id);
        }
      } else if (e.shiftKey && !mod && !e.altKey) {
        e.preventDefault();
        const next = nextMarker(doc.markers, ui.playhead);
        if (next) {
          seek(next.time);
          flash(next.id);
        }
      } else if (!e.shiftKey && !e.altKey && !mod) {
        e.preventDefault();
        const near = findMarkerNear(doc.markers, ui.playhead, 8 / ui.zoom);
        if (near) {
          ui.editingMarkerId = near.id;
        } else {
          const newMarker: Marker = {
            id: uid('m'),
            time: Number(ui.playhead.toFixed(3)),
            label: '',
            color: nextMarkerColor(doc.markers)
          };
          dispatch({ type: 'ADD_MARKER', marker: newMarker });
          flash(newMarker.id);
        }
      }
    } else if (e.key === 'F11') {
      e.preventDefault();
      const el = document.querySelector('.preview') as HTMLElement | null;
      if (el) {
        if (!document.fullscreenElement) el.requestFullscreen().catch(() => {});
        else document.exitFullscreen().catch(() => {});
      }
    }
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
}
