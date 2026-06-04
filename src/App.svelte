<script lang="ts">
  import { onMount } from 'svelte';
  import Topbar from './components/Topbar.svelte';
  import LeftRail from './components/LeftRail.svelte';
  import Properties from './components/Properties.svelte';
  import Preview from './components/Preview.svelte';
  import Timeline from './components/Timeline.svelte';
  import ContextMenu from './components/ContextMenu.svelte';
  import Tooltip from './components/Tooltip.svelte';
  import WelcomeDialog from './components/WelcomeDialog.svelte';
  import ShortcutsModal from './components/ShortcutsModal.svelte';
  import OnboardingGuide from './components/OnboardingGuide.svelte';

  import { dispatch, doc, assets, addAssets, relinkByName, INITIAL_DOC } from './state/document.svelte.js';
  import { ui, seek, zoomTo, getFitZoom, getTotal, flash } from './state/ui.svelte.js';
  import { makeMockAsset, FRAME } from './utils/helpers.js';
  import type { Asset } from './utils/helpers.js';

  // ── import handler ──
  function handleImport(names: string[]) {
    if (names.length === 0) {
      const a = makeMockAsset(null);
      addAssets([a]);
      ui.selectedAssetId = a.id;
      ui.previewMode = 'asset';
      return;
    }
    const made: Asset[] = [];
    for (const name of names) {
      const existing = assets.find((a: Asset) => a.name === name);
      if (existing && existing.missing) {
        relinkByName([makeMockAsset(name)]);
      } else if (!existing) {
        made.push(makeMockAsset(name));
      }
    }
    if (made.length) {
      addAssets(made);
      ui.selectedAssetId = made[0].id;
      ui.previewMode = 'asset';
    }
  }

  function handleReset() {
    dispatch({ type: 'RESET', doc: INITIAL_DOC });
    seek(0);
  }

  function stepFrame(dir: number) {
    ui.playing = false;
    ui.previewMode = 'timeline';
    seek(Math.max(0, Math.min(getTotal() || 0, ui.playhead + dir * FRAME)));
  }

  function jump(where: 'start' | 'end') {
    ui.playing = false;
    ui.previewMode = 'timeline';
    seek(where === 'start' ? 0 : getTotal() || 0);
  }

  function duplicateSelected() {
    if (!doc.selectedClipId) return;
    const newId = `c${Date.now()}`;
    dispatch({ type: 'DUPLICATE', id: newId, clipId: doc.selectedClipId });
    flash(newId);
  }

  // ── keyboard map ──
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = ((e.target as HTMLElement)?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) dispatch({ type: 'REDO' }); else dispatch({ type: 'UNDO' });
      } else if (mod && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault(); dispatch({ type: 'REDO' });
      } else if (mod && (e.key === 'd' || e.key === 'D')) {
        e.preventDefault(); duplicateSelected();
      } else if (e.code === 'Space') {
        e.preventDefault(); ui.previewMode = 'timeline'; ui.playing = !ui.playing;
      } else if (e.key === ',' || e.key === 'ArrowLeft') {
        e.preventDefault(); stepFrame(e.shiftKey ? -10 : -1);
      } else if (e.key === '.' || e.key === 'ArrowRight') {
        e.preventDefault(); stepFrame(e.shiftKey ? 10 : 1);
      } else if (e.key === 'Home') { e.preventDefault(); jump('start'); }
      else if (e.key === 'End') { e.preventDefault(); jump('end'); }
      else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        if (doc.selectedClipId) dispatch({ type: 'SPLIT', clipId: doc.selectedClipId, t: ui.playhead });
      } else if (!mod && (e.key === 'd' || e.key === 'D')) {
        e.preventDefault(); duplicateSelected();
      } else if (e.key === 'b' || e.key === 'B' || e.key === 'c' || e.key === 'C') {
        e.preventDefault(); ui.bladeMode = !ui.bladeMode;
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault(); dispatch({ type: 'SET_IN', playhead: ui.playhead });
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault(); dispatch({ type: 'SET_OUT', playhead: ui.playhead });
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault(); zoomTo(getFitZoom());
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault(); zoomTo(ui.zoom * 1.3);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault(); zoomTo(ui.zoom / 1.3);
      } else if (e.key === 'Escape') {
        e.preventDefault(); ui.bladeMode = false; dispatch({ type: 'SELECT', id: null });
      } else if (e.key === '?') {
        e.preventDefault(); ui.shortcutsOpen = !ui.shortcutsOpen;
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault(); dispatch({ type: 'DELETE', leaveGap: e.altKey });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ── RAF playback clock (Phase 1 stub; Web Audio clock in Phase 2) ──
  onMount(() => {
    let rafId = 0;
    let lastNow = 0;

    function tick(now: number) {
      if (ui.playing) {
        const dt = (now - lastNow) / 1000;
        const t = getTotal() || 0;
        const next = ui.playhead + dt;
        if (next >= t) {
          ui.playing = false;
          ui.playhead = t;
        } else {
          ui.playhead = next;
        }
      }
      lastNow = now;
      rafId = requestAnimationFrame(tick);
    }

    rafId = requestAnimationFrame((now) => { lastNow = now; tick(now); });
    return () => cancelAnimationFrame(rafId);
  });

  // ── Resizable dividers ──
  // Timeline height (px from bottom) — drag the horizontal divider
  let tlHPx = $state(Math.round(window.innerHeight * 0.38));
  // Props width fraction — drag the vertical divider between props and preview
  let propsFrac = $state(0.4);
  let appRef: HTMLDivElement;

  function startResizeTimeline(e: MouseEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = tlHPx;
    const move = (ev: MouseEvent) => {
      const newH = Math.max(100, Math.min(window.innerHeight - 200, startH + (startY - ev.clientY)));
      tlHPx = newH;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function startResizeProps(e: MouseEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startFrac = propsFrac;
    const move = (ev: MouseEvent) => {
      if (!appRef) return;
      const appW = appRef.getBoundingClientRect().width - ui.railWidth - (ui.railOpen ? 0 : 30);
      const dx = ev.clientX - startX;
      const newFrac = Math.max(0.15, Math.min(0.85, startFrac + dx / appW));
      propsFrac = newFrac;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  const gridCols = $derived(
    ui.railOpen
      ? `${ui.railWidth}px ${propsFrac * 100}fr 8px ${(1 - propsFrac) * 100}fr`
      : `30px ${propsFrac * 100}fr 8px ${(1 - propsFrac) * 100}fr`
  );
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="app"
  bind:this={appRef}
  style="--grid-cols:{gridCols};--tl-h:{tlHPx}px"
>
  <Tooltip />
  <LeftRail onImport={handleImport} />
  <Topbar onImport={handleImport} onReset={handleReset} />
  <Properties />

  <!-- Vertical divider between props and preview -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="resize-handle resize-handle--v"
    role="separator"
    aria-label="Resize properties/preview"
    onmousedown={startResizeProps}
  ></div>

  <Preview />
  <!-- Horizontal divider between top and timeline -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="resize-handle resize-handle--h"
    role="separator"
    aria-label="Resize timeline height"
    onmousedown={startResizeTimeline}
  ></div>
  <Timeline />
  <ContextMenu />
  <WelcomeDialog />
  <ShortcutsModal />
  <OnboardingGuide />
</div>
