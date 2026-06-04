<script lang="ts">
  import { onMount } from 'svelte';
  import { ui, seek, getTotal, getPreviewFrame } from '../state/ui.svelte.js';
  import { formatTC } from '../utils/helpers.js';

  let canvas: HTMLCanvasElement;
  let worker: Worker | null = null;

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
</script>

<section class="preview">
  <div class="preview-stage">
    <div class="canvas-wrap">
      <canvas bind:this={canvas} class="comp-canvas" width="1280" height="720"></canvas>
      <div class="canvas-mode mono">{modeLabel}</div>
      <div class="canvas-tag mono">{frameLabel()}</div>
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
