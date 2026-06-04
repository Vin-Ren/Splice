<script lang="ts">
  import { dispatch, doc, assets } from '../state/document.svelte.js';
  import { ui, getSelectedClip } from '../state/ui.svelte.js';
  import { clipDur, formatTC } from '../utils/helpers.js';
  import type { Asset, Clip } from '../utils/helpers.js';

  const clip = $derived(getSelectedClip());
  const asset = $derived(clip ? assets.find((a: Asset) => a.id === clip!.sourceId) ?? null : null);
  const isImage = $derived(asset?.kind === 'image');
  const timelineDur = $derived(clip ? clipDur(clip) : 0);

  function onSpeedInput(e: Event) {
    const v = parseFloat((e.target as HTMLInputElement).value);
    if (isNaN(v)) return;
    dispatch({ type: 'SPEED', v });
  }

  function onGainInput(e: Event) {
    const v = parseFloat((e.target as HTMLInputElement).value);
    if (isNaN(v)) return;
    dispatch({ type: 'GAIN', v });
  }
</script>

<section class="props panel">
  {#if clip && asset}
    <div class="props-title mono-caps">{asset.name}</div>

    {#if !isImage}
      <div class="prop-row">
        <span class="prop-label">SPEED</span>
        <div class="prop-control">
          <span class="prop-readout mono">{clip.speed.toFixed(2)}×</span>
          <input
            class="slider"
            type="range"
            min="0.1"
            max="4"
            step="0.05"
            value={clip.speed}
            onmousedown={() => dispatch({ type: 'BEGIN' })}
            oninput={onSpeedInput}
          />
        </div>
      </div>

      <div class="prop-row prop-vol">
        <span class="prop-label">GAIN</span>
        <div class="prop-control">
          <span class="prop-readout mono">{Math.round(clip.gain * 100)}%</span>
          <input
            class="slider"
            type="range"
            min="0"
            max="2"
            step="0.01"
            value={clip.gain}
            onmousedown={() => dispatch({ type: 'BEGIN' })}
            oninput={onGainInput}
          />
        </div>
      </div>
    {/if}

    <div class="prop-row">
      <span class="prop-label">DURATION</span>
      <div class="prop-control">
        <span class="prop-readout prop-ro mono" data-tip="Timeline duration (source / speed)">{formatTC(timelineDur)}</span>
      </div>
    </div>

    <div class="prop-row">
      <span class="prop-label">TRIM POINTS</span>
      <div class="prop-control prop-trim">
        <button class="btn btn--icon" onclick={() => dispatch({ type: 'SET_IN', playhead: ui.playhead })} data-tip="Trim Start: move clip's start edge to the playhead ( I )">TRIM START</button>
        <button class="btn btn--icon" onclick={() => dispatch({ type: 'SET_OUT', playhead: ui.playhead })} data-tip="Trim End: move clip's end edge to the playhead ( O )">TRIM END</button>
      </div>
    </div>

    <div class="prop-row">
      <span class="prop-label">TRACK</span>
      <div class="prop-control">
        <span class="prop-readout prop-ro mono">
          {doc.tracks.find((t) => t.id === clip!.trackId)?.name ?? '—'}
        </span>
      </div>
    </div>

    {#if asset.kind === 'video' || asset.kind === 'image'}
      <div class="prop-row">
        <span class="prop-label">SIZE</span>
        <div class="prop-control">
          <span class="prop-readout prop-ro mono">{asset.width}×{asset.height}</span>
        </div>
      </div>
    {/if}

  {:else}
    <div class="panel-empty">NO CLIP SELECTED</div>
  {/if}
</section>
