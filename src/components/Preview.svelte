<script lang="ts">
  import { onMount } from 'svelte';
  import { ui, seek, getTotal, getPreviewFrame } from '../state/ui.svelte.js';
  import { formatTC } from '../utils/helpers.js';

  let canvas: HTMLCanvasElement;
  let worker: Worker | null = null;

  // Simulated audio meter state (Phase 1: no real audio)
  let meterL = $state(0);
  let meterR = $state(0);
  let peakL = $state(0);
  let peakR = $state(0);
  let peakHoldL = 0;
  let peakHoldR = 0;

  onMount(() => {
    worker = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module' });
    const offscreen = canvas.transferControlToOffscreen();
    worker.postMessage({ type: 'init', canvas: offscreen }, [offscreen]);
    return () => worker?.terminate();
  });

  $effect(() => {
    if (!worker) return;
    worker.postMessage({ type: 'seek', time: ui.playhead });
  });

  $effect(() => {
    if (!worker) return;
    if (ui.playing) {
      worker.postMessage({ type: 'play' });
    } else {
      worker.postMessage({ type: 'pause' });
    }
  });

  // Simulated meter animation
  onMount(() => {
    let raf = 0;
    function tick() {
      if (ui.playing) {
        const t = ui.playhead;
        // Pseudo-random but deterministic-ish simulation based on playhead
        const base = Math.abs(Math.sin(t * 3.1) * Math.cos(t * 7.3 + 0.5));
        const vL = Math.min(1, base * 0.85 + Math.random() * 0.15);
        const vR = Math.min(1, base * 0.8 + Math.random() * 0.2);
        meterL = vL;
        meterR = vR;
        if (vL > peakHoldL) { peakHoldL = vL; peakL = vL; }
        else { peakHoldL = Math.max(0, peakHoldL - 0.005); peakL = peakHoldL; }
        if (vR > peakHoldR) { peakHoldR = vR; peakR = vR; }
        else { peakHoldR = Math.max(0, peakHoldR - 0.005); peakR = peakHoldR; }
      } else {
        meterL = Math.max(0, meterL - 0.08);
        meterR = Math.max(0, meterR - 0.08);
        peakHoldL = Math.max(0, peakHoldL - 0.01);
        peakHoldR = Math.max(0, peakHoldR - 0.01);
        peakL = peakHoldL;
        peakR = peakHoldR;
      }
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
    const t = getTotal() || 0;
    seek(Math.max(0, Math.min(t, ui.playhead + dir / 30)));
  }

  function jumpTo(where: 'start' | 'end') {
    ui.playing = false;
    ui.previewMode = 'timeline';
    seek(where === 'start' ? 0 : getTotal() || 0);
  }

  let scrubEl: HTMLDivElement;
  function onScrubDown(e: MouseEvent) {
    if (e.button !== 0) return;
    updateScrub(e);
    const move = (ev: MouseEvent) => updateScrub(ev);
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }
  function updateScrub(e: MouseEvent) {
    if (!scrubEl) return;
    const r = scrubEl.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    seek(frac * (getTotal() || 0));
  }

  const frameLabel = $derived(() => {
    const f = getPreviewFrame();
    if (f.source === 'asset' && f.asset) return `SOURCE · ${f.asset.name}`;
    if (f.asset) return `PROGRAM · ${f.asset.name}`;
    return 'NO SIGNAL';
  });

  const modeLabel = $derived(ui.previewMode === 'asset' ? 'SOURCE' : 'PROGRAM');

  function meterColor(v: number): string {
    if (v > 0.85) return '#c0392b';
    if (v > 0.65) return '#e67e22';
    return '#27ae60';
  }
</script>

<section class="preview">
  <div class="preview-stage">
    <div class="canvas-wrap">
      <canvas bind:this={canvas} class="comp-canvas" width="1280" height="720"></canvas>
      <div class="canvas-mode mono">{modeLabel}</div>
      <div class="canvas-tag mono">{frameLabel()}</div>
    </div>
    <div class="audio-meter" aria-label="Audio level meter" aria-hidden="true">
      <div class="meter-ch">
        <div class="meter-track">
          <div class="meter-fill" style="height:{meterL * 100}%;background:{meterColor(meterL)}"></div>
          <div class="meter-peak-hold" style="bottom:{peakL * 100}%;background:{meterColor(peakL)}"></div>
        </div>
        <div class="meter-ch-label mono">L</div>
      </div>
      <div class="meter-ch">
        <div class="meter-track">
          <div class="meter-fill" style="height:{meterR * 100}%;background:{meterColor(meterR)}"></div>
          <div class="meter-peak-hold" style="bottom:{peakR * 100}%;background:{meterColor(peakR)}"></div>
        </div>
        <div class="meter-ch-label mono">R</div>
      </div>
    </div>
  </div>

  <div class="transport">
    <div class="transport-controls">
      <button class="btn btn--glyph" onclick={() => jumpTo('start')} data-tip="Jump to start ( Home )">|◀</button>
      <button class="btn btn--glyph" onclick={() => stepFrame(-1)} data-tip="Step back 1 frame ( , )">◀</button>
      <button class="btn btn--glyph btn--play{ui.playing ? ' is-active' : ''}" onclick={togglePlay} data-tip="Play / Pause ( Space )">
        {ui.playing ? '⏸' : '▶'}
      </button>
      <button class="btn btn--glyph" onclick={() => stepFrame(1)} data-tip="Step forward 1 frame ( . )">▶</button>
      <button class="btn btn--glyph" onclick={() => jumpTo('end')} data-tip="Jump to end ( End )">▶|</button>
      <div class="transport-tc mono">
        <span>{formatTC(ui.playhead)}</span>
        <span class="tc-sep">/</span>
        <span>{formatTC(getTotal() || 0)}</span>
      </div>
    </div>

    <div
      class="scrub"
      role="slider"
      aria-label="Timeline position"
      aria-valuemin={0}
      aria-valuemax={getTotal() || 0}
      aria-valuenow={ui.playhead}
      tabindex="0"
      bind:this={scrubEl}
      onmousedown={onScrubDown}
    >
      <div class="scrub-track"></div>
      <div
        class="scrub-head"
        style="left:{getTotal() ? (ui.playhead / getTotal()) * 100 : 0}%"
      ></div>
    </div>
  </div>
</section>
