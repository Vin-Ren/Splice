<script lang="ts">
  import { Expand, Shrink, Maximize, Minimize } from '@lucide/svelte';
  import SkipBack from '@lucide/svelte/icons/skip-back';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import Play from '@lucide/svelte/icons/play';
  import Pause from '@lucide/svelte/icons/pause';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import SkipForward from '@lucide/svelte/icons/skip-forward';
  import Repeat from '@lucide/svelte/icons/repeat';
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';
  import { onMount } from 'svelte';
  import {
    ui,
    seek,
    getPlaybackBounds,
    getLoopRange,
    getPreviewFrame,
    setPlaybackVolumePercent
  } from '../state/ui.svelte.js';
  import { assets, dispatch, doc } from '../state/document.svelte.js';
  import { wheelVolume } from '../utils/playback.js';
  import { formatTC } from '../utils/helpers.js';
  import { engineSend, getWorker } from '../engine/bridge.js';
  import { meterReader } from '../engine/mediaStore.js';
  import { clipDur } from '../utils/helpers.js';
  import { hitTestTransformedMedia } from '../utils/mediaTransform.js';
  import TransformOverlay from './TransformOverlay.svelte';
  import PreviewRulers from './PreviewRulers.svelte';

  let { dimensions }: { dimensions: { width: number; height: number } } = $props();

  let canvas = $state<HTMLCanvasElement | null>(null);
  let showPreparing = $state(false);
  $effect(() => {
    showPreparing = false;
    if (!ui.playing || !ui.playbackPreparing || ui.scrubbing) return;
    const timer = setTimeout(() => {
      showPreparing = true;
    }, 150);
    return () => clearTimeout(timer);
  });
  const bounds = $derived(getPlaybackBounds());
  const activeLoop = $derived(ui.loop ? getLoopRange() : null);
  const progressTime = $derived(Math.max(bounds.start, Math.min(bounds.end, ui.playhead)));
  const visibleMarkers = $derived(
    doc.markers.filter((m) => m.time >= bounds.start && m.time <= bounds.end)
  );

  const previewFrame = $derived(getPreviewFrame());
  const transformTarget = $derived.by(() => {
    if (ui.previewMode !== 'timeline' || !doc.selectedClipId) return null;
    const clip = doc.clips.find((candidate) => candidate.id === doc.selectedClipId);
    if (
      !clip ||
      ui.playhead < clip.trackStart ||
      ui.playhead >= clip.trackStart + clipDur(clip) ||
      doc.tracks.find((track) => track.id === clip.trackId)?.kind !== 'video'
    )
      return null;
    const asset = assets.find((candidate) => candidate.id === clip.sourceId);
    return asset && (asset.kind === 'video' || asset.kind === 'image') ? { clip, asset } : null;
  });
  // Show the image overlay whenever the resolved preview frame is an image asset —
  // this covers BOTH the SOURCE view (previewMode='asset') and the PROGRAM/timeline
  // view where an image clip sits under the playhead (source='timeline').
  const imagePreviewUrl = $derived(
    previewFrame.source === 'asset' &&
      previewFrame.asset?.kind === 'image' &&
      previewFrame.asset?.objectUrl
      ? previewFrame.asset.objectUrl
      : null
  );

  function selectPreviewClip(e: MouseEvent) {
    if (e.button !== 0 || ui.previewMode !== 'timeline' || !canvas) return;
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const point = {
      x: ((e.clientX - bounds.left) / bounds.width) * dimensions.width,
      y: ((e.clientY - bounds.top) / bounds.height) * dimensions.height
    };
    const tracks = doc.tracks.filter((track) => track.kind === 'video');
    for (const track of tracks) {
      const clip = doc.clips.find(
        (candidate) =>
          candidate.trackId === track.id &&
          ui.playhead >= candidate.trackStart &&
          ui.playhead < candidate.trackStart + clipDur(candidate)
      );
      if (!clip || clip.missing) continue;
      const asset = assets.find((candidate) => candidate.id === clip.sourceId);
      if (
        !asset ||
        asset.missing ||
        (asset.kind !== 'video' && asset.kind !== 'image') ||
        !hitTestTransformedMedia(
          point,
          { width: asset.width, height: asset.height },
          dimensions,
          clip.transform
        )
      )
        continue;
      if (clip.id !== doc.selectedClipId) {
        dispatch({ type: 'SELECT', id: clip.id });
        ui.lastFocused = 'clip';
      }
      return clip.id;
    }
  }

  // Audio meter state — driven by real RMS levels from the AudioMixer analyser taps.
  let meterL = $state(0);
  let meterR = $state(0);
  let peakL = $state(0);
  let peakR = $state(0);
  let peakHoldL = 0;
  let peakHoldR = 0;
  let hasOver = $state(false);

  function startVolumeDial(e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    const pointerId = e.pointerId;
    const startY = e.clientY;
    const startVolume = ui.playbackVolumePercent;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const sensitivity = ev.shiftKey ? 0.5 : 2;
      setPlaybackVolumePercent(startVolume + (startY - ev.clientY) * sensitivity);
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (ev.type === 'pointercancel') {
        setPlaybackVolumePercent(startVolume);
      } else {
        setPlaybackVolumePercent(ui.playbackVolumePercent, true);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  function volumeWheel(node: HTMLElement) {
    const onWheel = (e: WheelEvent) => {
      // Preserve browser zoom and ignore horizontal-only trackpad gestures.
      if (e.ctrlKey || e.metaKey || e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      setPlaybackVolumePercent(
        wheelVolume(ui.playbackVolumePercent, e.deltaY, e.deltaMode, e.shiftKey),
        true
      );
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return { destroy: () => node.removeEventListener('wheel', onWheel) };
  }

  function onVolumeDialKeydown(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : 2;
    let next: number | null = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'PageUp') {
      next = ui.playbackVolumePercent + step;
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'PageDown') {
      next = ui.playbackVolumePercent - step;
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = 200;
    }
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    setPlaybackVolumePercent(next, true);
  }

  function resetVolumeDial(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setPlaybackVolumePercent(100, true);
  }

  onMount(() => {
    // Canvas must be transferred to the worker once. Wait for the worker to be set
    // by App.svelte (they share the same tick), then post init.
    requestAnimationFrame(() => {
      const w = getWorker();
      if (!w || !canvas) return;
      const offscreen = canvas.transferControlToOffscreen();
      w.postMessage({ type: 'init', canvas: offscreen }, [offscreen]);
    });
  });

  $effect(() => {
    // Forward seeks to the worker whenever the user drives the playhead: while paused, or
    // while scrubbing during playback (so the preview follows the cursor mid-playback).
    if (!ui.playing || ui.scrubbing) {
      engineSend({ type: 'seek', time: ui.playhead });
    }
  });

  $effect(() => {
    if (ui.playing) {
      engineSend({ type: 'play', playhead: ui.playhead });
    }
    // pause is a no-op for the worker — rendering freezes naturally
  });

  // Real audio meter — reads RMS levels from the AudioMixer's analyser taps.
  onMount(() => {
    let raf = 0;
    let overUntil = 0;
    function tick() {
      const {
        rms: [vL, vR],
        peak: [pL, pR]
      } = meterReader();
      // Smooth attack/decay so the bars don't jitter at frame rate.
      meterL = vL > meterL ? vL : meterL + (vL - meterL) * 0.3;
      meterR = vR > meterR ? vR : meterR + (vR - meterR) * 0.3;
      if (pL > peakHoldL) {
        peakHoldL = pL;
      } else {
        peakHoldL = Math.max(0, peakHoldL - 0.006);
      }
      if (pR > peakHoldR) {
        peakHoldR = pR;
      } else {
        peakHoldR = Math.max(0, peakHoldR - 0.006);
      }
      peakL = peakHoldL;
      peakR = peakHoldR;
      const now = performance.now();
      if (pL > 1 || pR > 1) overUntil = now + 750;
      const isOver = now < overUntil;
      if (hasOver !== isOver) hasOver = isOver;
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  });

  function togglePlay() {
    ui.previewMode = 'timeline';
    ui.playing = !ui.playing;
  }

  function stepFrame(dir: number) {
    ui.playing = false;
    ui.previewMode = 'timeline';
    seek(Math.max(bounds.start, Math.min(bounds.end, ui.playhead + dir / 30)));
  }

  function jumpTo(where: 'start' | 'end') {
    ui.playing = false;
    ui.previewMode = 'timeline';
    seek(where === 'start' ? bounds.start : bounds.end);
  }

  const PLAYBACK_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4];
  function changeSpeed(direction: -1 | 1) {
    const choices =
      direction < 0
        ? PLAYBACK_SPEEDS.filter((r) => r < ui.playbackRate)
        : PLAYBACK_SPEEDS.filter((r) => r > ui.playbackRate);
    const next = direction < 0 ? choices.at(-1) : choices[0];
    if (next !== undefined) ui.playbackRate = next;
  }
  let scrubHover = $state(false);
  let scrubFocus = $state(false);
  const scrubFraction = $derived(
    bounds.end > bounds.start ? (progressTime - bounds.start) / (bounds.end - bounds.start) : 0
  );
  function scrubKey(e: KeyboardEvent) {
    let time: number;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown')
      time = ui.playhead - (e.shiftKey ? 1 : 1 / 30);
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp')
      time = ui.playhead + (e.shiftKey ? 1 : 1 / 30);
    else if (e.key === 'Home') time = bounds.start;
    else if (e.key === 'End') time = bounds.end;
    else return;
    e.preventDefault();
    e.stopPropagation();
    seek(Math.max(bounds.start, Math.min(bounds.end, time)));
  }

  let scrubEl: HTMLDivElement;
  function onScrubDown(e: PointerEvent) {
    if (e.button !== 0) return;
    if (!e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    ui.scrubbing = true; // suspend the playback clock; audio re-cues on release
    updateScrub(e);
    const pid = e.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId === pid) updateScrub(ev);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      ui.scrubbing = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  function updateScrub(e: PointerEvent) {
    if (!scrubEl) return;
    const r = scrubEl.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    seek(bounds.start + frac * (bounds.end - bounds.start));
  }

  const frameLabel = $derived(() => {
    const f = getPreviewFrame();
    if (f.source === 'asset' && f.asset) return `SOURCE · ${f.asset.name}`;
    if (f.asset) return `PROGRAM · ${f.asset.name}`;
    return 'NO SIGNAL';
  });

  let previewSection = $state<HTMLElement>();
  let isFullscreen = $state(false);
  // In-app "bigger screen": maximise the preview over the app (no OS fullscreen).
  let expanded = $state(false);

  $effect(() => {
    const onChange = () => {
      isFullscreen = !!document.fullscreenElement;
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  });

  // Esc closes the in-app expanded view. Capture + stopPropagation so the global
  // Escape handler (which deselects the clip) doesn't also fire while collapsing.
  $effect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        expanded = false;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  function toggleExpand() {
    expanded = !expanded;
  }

  function toggleFullscreen() {
    if (!previewSection) return;
    if (!document.fullscreenElement) {
      previewSection.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }

  // The meter is dBFS: 0 is full scale; any excess is shown as an over indication.
  function meterColor(pos: number): string {
    if (pos >= dbPos(-3)) return 'var(--danger)';
    if (pos >= dbPos(-12)) return '#e67e22';
    return 'var(--success)';
  }

  // dBFS scale: the visible range tops out at digital full scale (0 dBFS).
  const METER_MIN_DB = -48;
  const METER_MAX_DB = 0;
  const METER_TICKS = [0, -10, -20, -30, -40]; // dBFS labels, top → bottom
  // Level zones drawn as darker bands behind the meter: a mid band for conversational
  // levels and a darker high band for loud/peaking levels.
  const METER_REGIONS = [
    { fromDb: -24, toDb: -12, cls: 'region-mid' }, // talking
    { fromDb: -12, toDb: 0, cls: 'region-high' } // loud / near clipping
  ];
  /** Vertical position (0..1) for an amplitude on the dB scale. */
  function ampToPos(amp: number): number {
    if (amp <= 0) return 0;
    const db = 20 * Math.log10(amp);
    return dbPos(db);
  }
  /** Vertical position (0..1) for a dBFS value on the scale. */
  function dbPos(db: number): number {
    return Math.max(0, Math.min(1, (db - METER_MIN_DB) / (METER_MAX_DB - METER_MIN_DB)));
  }
</script>

<section class="preview" class:preview--expanded={expanded} bind:this={previewSection}>
  <div class="preview-stage">
    <div class="canvas-wrap" aria-busy={ui.playing && ui.playbackPreparing}>
      <canvas
        bind:this={canvas}
        class="comp-canvas"
        width="1280"
        height="720"
        style={`aspect-ratio:${dimensions.width}/${dimensions.height}`}
        onclick={selectPreviewClip}
      ></canvas>
      {#if canvas}
        <PreviewRulers target={canvas} width={dimensions.width} height={dimensions.height} />
      {/if}
      {#if imagePreviewUrl}
        <img src={imagePreviewUrl} alt={previewFrame.asset?.name ?? ''} class="image-overlay" />
      {/if}
      {#if transformTarget && canvas}
        <TransformOverlay
          clip={transformTarget.clip}
          selectAtPointer={selectPreviewClip}
          target={canvas}
          sourceWidth={transformTarget.asset.width}
          sourceHeight={transformTarget.asset.height}
          projectWidth={dimensions.width}
          projectHeight={dimensions.height}
        />
      {/if}
      {#if showPreparing && ui.playing && ui.playbackPreparing}
        <div class="playback-preparing mono" role="status" aria-live="polite">
          <span class="playback-spinner" aria-hidden="true"></span>Preparing playback…
        </div>
      {/if}
      <div class="canvas-tag mono">{frameLabel()}</div>
      <div
        class="canvas-resolution mono"
        aria-label={`Project resolution ${dimensions.width} by ${dimensions.height}`}
      >
        {dimensions.width} × {dimensions.height}
      </div>
      <div class="preview-view-controls">
        <button
          class="preview-view-btn mono"
          onclick={toggleExpand}
          data-tip={expanded ? 'Shrink preview ( Esc )' : 'Expand preview'}
          aria-label={expanded ? 'Shrink preview' : 'Expand preview'}
          >{#if expanded}<Shrink size={16} aria-hidden="true" />{:else}<Expand
              size={16}
              aria-hidden="true"
            />{/if}</button
        >
        <button
          class="preview-view-btn mono"
          onclick={toggleFullscreen}
          data-tip={isFullscreen ? 'Exit fullscreen ( F11 )' : 'Fullscreen preview ( F11 )'}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          >{#if isFullscreen}<Minimize size={16} aria-hidden="true" />{:else}<Maximize
              size={16}
              aria-hidden="true"
            />{/if}</button
        >
      </div>
    </div>
    <div
      class="audio-meter"
      aria-label="Audio level meter"
      aria-hidden="true"
      title="dBFS: 0 is full scale. OVER indicates signal above 0 dBFS."
    >
      <div class="meter-scale mono">
        <div class="meter-scale-track">
          {#each METER_TICKS as t}
            <span
              class="meter-tick"
              style="bottom:{dbPos(t) * 100}%; transform: translateY({t === METER_TICKS[0]
                ? '100%'
                : '50%'})">{t > 0 ? `+${t}` : t}</span
            >
          {/each}
        </div>
        <div class="meter-ch-label mono" class:meter-over-active={hasOver}>
          {hasOver ? 'OVER' : 'dBFS'}
        </div>
      </div>
      <div class="meter-ch">
        <div class="meter-track">
          {#each METER_REGIONS as r}
            <div
              class="meter-region {r.cls}"
              style="bottom:{dbPos(r.fromDb) * 100}%;height:{(dbPos(r.toDb) - dbPos(r.fromDb)) *
                100}%"
            ></div>
          {/each}
          {#each METER_TICKS as t}
            <div class="meter-gridline" style="bottom:{dbPos(t) * 100}%"></div>
          {/each}
          <div
            class="meter-fill"
            style="height:{ampToPos(meterL) * 100}%;background:{meterColor(ampToPos(meterL))}"
          ></div>
          <div
            class="meter-peak-hold"
            style="bottom:{ampToPos(peakL) * 100}%;background:{meterColor(ampToPos(peakL))}"
          ></div>
        </div>
        <div class="meter-ch-label mono">L</div>
      </div>
      <div class="meter-ch">
        <div class="meter-track">
          {#each METER_REGIONS as r}
            <div
              class="meter-region {r.cls}"
              style="bottom:{dbPos(r.fromDb) * 100}%;height:{(dbPos(r.toDb) - dbPos(r.fromDb)) *
                100}%"
            ></div>
          {/each}
          {#each METER_TICKS as t}
            <div class="meter-gridline" style="bottom:{dbPos(t) * 100}%"></div>
          {/each}
          <div
            class="meter-fill"
            style="height:{ampToPos(meterR) * 100}%;background:{meterColor(ampToPos(meterR))}"
          ></div>
          <div
            class="meter-peak-hold"
            style="bottom:{ampToPos(peakR) * 100}%;background:{meterColor(ampToPos(peakR))}"
          ></div>
        </div>
        <div class="meter-ch-label mono">R</div>
      </div>
    </div>
  </div>

  <div class="transport">
    <div class="transport-controls">
      <div class="transport-buttons" role="group" aria-label="Playback controls">
        <button
          class="btn btn--glyph"
          aria-label={activeLoop ? 'Jump to loop start' : 'Jump to start'}
          onclick={() => jumpTo('start')}
          data-tip={activeLoop ? 'Jump to loop start ( Home )' : 'Jump to start ( Home )'}
          ><SkipBack
            class="playback-toggle-icon"
            size={16}
            strokeWidth={2}
            aria-hidden="true"
          /></button
        >
        <button
          class="btn btn--glyph"
          aria-label="Step back one frame"
          onclick={() => stepFrame(-1)}
          data-tip="Step back 1 frame ( , )"
          ><ChevronLeft
            class="playback-toggle-icon"
            size={16}
            strokeWidth={2}
            aria-hidden="true"
          /></button
        >
        <button
          class="btn btn--glyph btn--play{ui.playing ? ' is-active' : ''}"
          aria-label={ui.playing ? 'Pause playback' : 'Play playback'}
          onclick={togglePlay}
          data-tip="Play / Pause ( Space )"
          >{#if ui.playing}<Pause
              class="playback-toggle-icon"
              size={16}
              strokeWidth={2}
              aria-hidden="true"
            />{:else}<Play
              class="playback-toggle-icon"
              size={16}
              strokeWidth={2}
              aria-hidden="true"
            />{/if}</button
        >
        <button
          class="btn btn--glyph"
          aria-label="Step forward one frame"
          onclick={() => stepFrame(1)}
          data-tip="Step forward 1 frame ( . )"
          ><ChevronRight
            class="playback-toggle-icon"
            size={16}
            strokeWidth={2}
            aria-hidden="true"
          /></button
        >
        <button
          class="btn btn--glyph"
          aria-label={activeLoop ? 'Jump to loop end' : 'Jump to end'}
          onclick={() => jumpTo('end')}
          data-tip={activeLoop ? 'Jump to loop end ( End )' : 'Jump to end ( End )'}
          ><SkipForward
            class="playback-toggle-icon"
            size={16}
            strokeWidth={2}
            aria-hidden="true"
          /></button
        >
        <button
          class="btn btn--glyph{ui.loop ? ' is-active' : ''}"
          aria-label="Loop playback"
          aria-pressed={ui.loop}
          onclick={() => {
            ui.loop = !ui.loop;
          }}
          data-tip={ui.loopMarkerIds ? 'Loop selected marker section' : 'Loop whole timeline'}
          ><Repeat
            class="playback-toggle-icon"
            size={16}
            strokeWidth={2}
            aria-hidden="true"
          /></button
        >
      </div>
      <div class="playback-adjustments">
        <div class="monitor-volume" use:volumeWheel>
          <span class="monitor-volume-label mono">VOL</span>
          <div
            class="monitor-volume-dial"
            role="slider"
            aria-label="Playback volume"
            aria-valuemin="0"
            aria-valuemax="200"
            aria-valuenow={ui.playbackVolumePercent}
            aria-valuetext="{ui.playbackVolumePercent}%"
            tabindex="0"
            style="--volume-sweep:{(ui.playbackVolumePercent / 200) * 270}deg;--volume-angle:{-135 +
              (ui.playbackVolumePercent / 200) * 270}deg"
            data-tip="Playback volume {ui.playbackVolumePercent}% · scroll to adjust · hold Shift for fine control · double-click resets"
            onpointerdown={startVolumeDial}
            onkeydown={onVolumeDialKeydown}
            ondblclick={resetVolumeDial}
          >
            <span class="monitor-volume-needle"></span>
          </div>
          <span class="monitor-volume-value mono">{ui.playbackVolumePercent}%</span>
        </div>
        <div class="playback-speed" role="group" aria-label="Playback speed">
          <span class="mono playback-speed-label">SPEED</span>
          <button
            class="btn btn--mono"
            aria-label="Slower playback"
            disabled={ui.playbackRate <= 0.25}
            onclick={() => changeSpeed(-1)}
            data-tip="Slower preview playback"><Minus size={14} aria-hidden="true" /></button
          >
          <button
            class="btn btn--mono playback-speed-value"
            aria-label="Reset playback speed"
            onclick={() => {
              ui.playbackRate = 1;
            }}
            data-tip="Preview speed · click to reset to 1×">{ui.playbackRate}×</button
          >
          <button
            class="btn btn--mono"
            aria-label="Faster playback"
            disabled={ui.playbackRate >= 4}
            onclick={() => changeSpeed(1)}
            data-tip="Faster preview playback"><Plus size={14} aria-hidden="true" /></button
          >
        </div>
      </div>
    </div>

    <div
      class="scrub"
      role="slider"
      aria-label="Timeline position"
      aria-valuemin={bounds.start}
      aria-valuemax={bounds.end}
      aria-valuenow={progressTime}
      aria-valuetext="{formatTC(progressTime - bounds.start)} elapsed, {formatTC(
        bounds.end - progressTime
      )} remaining{activeLoop ? ' in loop' : ''}"
      tabindex="0"
      bind:this={scrubEl}
      onpointerdown={onScrubDown}
      onpointerenter={() => {
        scrubHover = true;
      }}
      onpointerleave={() => {
        scrubHover = false;
      }}
      onfocus={() => {
        scrubFocus = true;
      }}
      onblur={() => {
        scrubFocus = false;
      }}
      onkeydown={scrubKey}
    >
      <div class="scrub-track"></div>
      {#each visibleMarkers as marker (marker.id)}
        <span
          class="scrub-marker marker--{marker.color}"
          style="left:{bounds.end > bounds.start
            ? ((marker.time - bounds.start) / (bounds.end - bounds.start)) * 100
            : 0}%"
          data-tip="{marker.label || 'Marker'} · {formatTC(marker.time)}"
        ></span>
      {/each}
      <div class="scrub-fill" style="width:{scrubFraction * 100}%"></div>
      {#if scrubHover || scrubFocus || ui.scrubbing}
        <div
          class="scrub-readout mono"
          role="tooltip"
          style="left:clamp(100px, {scrubFraction * 100}%, calc(100% - 100px))"
        >
          <span
            >{formatTC(progressTime - bounds.start)}
            <span class="scrub-readout-label">ELAPSED{activeLoop ? ' IN LOOP' : ''}</span></span
          >
          <span
            >−{formatTC(bounds.end - progressTime)}
            <span class="scrub-readout-label">LEFT</span></span
          >
        </div>
      {/if}
      <div class="scrub-head" style="left:{scrubFraction * 100}%"></div>
    </div>
    <div class="scrub-endpoints mono">
      <span>{formatTC(bounds.start)}</span>{#if activeLoop}<span class="scrub-loop-label"
          ><Repeat size={12} aria-hidden="true" /> LOOP · {formatTC(
            bounds.end - bounds.start
          )}</span
        >{/if}<span>{formatTC(bounds.end)}</span>
    </div>
  </div>
</section>
