<script lang="ts">
  import { dispatch, doc, assets, setAssetDuration } from '../state/document.svelte.js';
  import { ui, getSelectedClip } from '../state/ui.svelte.js';
  import { clipDur, formatTC } from '../utils/helpers.js';
  import type { Asset } from '../utils/helpers.js';
  import TimecodeInput from './TimecodeInput.svelte';

  // When an asset was the last thing selected, show the asset's details instead of the clip.
  const focusedAsset = $derived(
    ui.lastFocused === 'asset'
      ? (assets.find((a: Asset) => a.id === ui.selectedAssetId) ?? null)
      : null
  );

  const clip = $derived(getSelectedClip());
  const asset = $derived(
    clip ? (assets.find((a: Asset) => a.id === clip!.sourceId) ?? null) : null
  );
  const isImage = $derived(asset?.kind === 'image');
  const timelineDur = $derived(clip ? clipDur(clip) : 0);
  const startT = $derived(clip ? clip!.trackStart : 0);
  const endT = $derived(startT + timelineDur);

  function num(e: Event): number {
    return parseFloat((e.target as HTMLInputElement).value);
  }
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

  function onSpeedInput(e: Event) {
    const v = num(e);
    if (!isNaN(v)) dispatch({ type: 'SPEED', v });
  }
  function onGainInput(e: Event) {
    const v = num(e);
    if (!isNaN(v)) dispatch({ type: 'GAIN', v });
  }
  // Typed edits (commit on change): grouped under one history step, then clamped to the slider range.
  function onSpeedCommit(e: Event) {
    const v = num(e);
    if (isNaN(v)) return;
    dispatch({ type: 'BEGIN' });
    dispatch({ type: 'SPEED', v: clamp(v, 0.1, 4) });
  }
  function onGainCommit(e: Event) {
    const pct = num(e);
    if (isNaN(pct)) return;
    dispatch({ type: 'BEGIN' });
    dispatch({ type: 'GAIN', v: clamp(pct / 100, 0, 2) });
  }

  // Resize the clip to a given timeline duration, keeping its in-point + start fixed.
  function setClipDuration(durSec: number) {
    if (!clip) return;
    let out = clip.in + Math.max(0.02, durSec) * clip.speed;
    if (asset && asset.kind !== 'image') out = Math.min(out, asset.duration); // can't exceed source
    out = Math.max(clip.in + 0.02, out);
    dispatch({ type: 'BEGIN' });
    dispatch({ type: 'TRIM', clipId: clip.id, in: clip.in, out, trackStart: clip.trackStart });
  }
  function onStart(sec: number) {
    if (!clip) return;
    dispatch({ type: 'BEGIN' });
    dispatch({ type: 'MOVE', clipId: clip.id, newStart: Math.max(0, sec) });
  }
  function onDuration(sec: number) {
    setClipDuration(sec);
  }
  function onEnd(sec: number) {
    if (clip) setClipDuration(sec - clip.trackStart);
  }
  function onAssetDuration(sec: number) {
    if (focusedAsset && Number.isFinite(sec) && sec > 0) setAssetDuration(focusedAsset.id, sec);
  }

  const assetStatus = (a: Asset) => (a.missing ? 'OFFLINE' : a.loading ? 'LOADING…' : 'ONLINE');
</script>

<section class="props panel">
  {#if focusedAsset}
    <div class="props-title mono-caps" title={focusedAsset.name}>{focusedAsset.name}</div>
    <div class="prop-row">
      <span class="prop-label">KIND</span>
      <div class="prop-control">
        <span class="prop-readout prop-ro mono">{focusedAsset.kind.toUpperCase()}</span>
      </div>
    </div>
    {#if focusedAsset.width > 0}
      <div class="prop-row">
        <span class="prop-label">SIZE</span>
        <div class="prop-control">
          <span class="prop-readout prop-ro mono">{focusedAsset.width}×{focusedAsset.height}</span>
        </div>
      </div>
    {/if}
    <div class="prop-row">
      <span class="prop-label">STATUS</span>
      <div class="prop-control">
        <span class="prop-readout prop-ro mono">{assetStatus(focusedAsset)}</span>
      </div>
    </div>
    <div class="prop-row">
      <span class="prop-label">DURATION</span>
      <div class="prop-control">
        {#if focusedAsset.kind === 'image'}
          <TimecodeInput
            value={focusedAsset.duration}
            onCommit={onAssetDuration}
            min={0.05}
            tip="Default length for new clips made from this image (existing clips keep their length)"
          />
        {:else}
          <span class="prop-readout prop-ro mono" data-tip="Source length"
            >{formatTC(focusedAsset.duration)}</span
          >
        {/if}
      </div>
    </div>
  {:else if clip && asset}
    <div class="props-title mono-caps" title={asset.name}>{asset.name}</div>

    {#if !isImage}
      <div class="prop-row">
        <span class="prop-label">SPEED</span>
        <div class="prop-control">
          <span class="prop-edit-wrap">
            <input
              class="prop-edit mono"
              type="number"
              min="0.1"
              max="4"
              step="0.05"
              value={clip.speed.toFixed(2)}
              onchange={onSpeedCommit}
              data-tip="Playback speed — type or use the slider"
            />
            <span class="prop-unit mono">×</span>
          </span>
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
          <span class="prop-edit-wrap">
            <input
              class="prop-edit mono"
              type="number"
              min="0"
              max="200"
              step="1"
              value={Math.round(clip.gain * 100)}
              onchange={onGainCommit}
              data-tip="Volume — type or use the slider"
            />
            <span class="prop-unit mono">%</span>
          </span>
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
      <span class="prop-label">START</span>
      <div class="prop-control">
        <TimecodeInput
          value={startT}
          onCommit={onStart}
          min={0}
          tip="Clip start on the timeline (hh:mm:ss.ms)"
        />
      </div>
    </div>
    <div class="prop-row">
      <span class="prop-label">DURATION</span>
      <div class="prop-control">
        <TimecodeInput
          value={timelineDur}
          onCommit={onDuration}
          min={0.05}
          tip="Timeline duration — resizes from the left edge"
        />
      </div>
    </div>
    <div class="prop-row">
      <span class="prop-label">END</span>
      <div class="prop-control">
        <TimecodeInput
          value={endT}
          onCommit={onEnd}
          min={0.05}
          tip="Clip end on the timeline (hh:mm:ss.ms)"
        />
      </div>
    </div>

    <div class="prop-row">
      <span class="prop-label">TRIM POINTS</span>
      <div class="prop-control prop-trim">
        <button
          class="btn btn--icon"
          onclick={() => dispatch({ type: 'SET_IN', playhead: ui.playhead })}
          data-tip="Trim Start: move clip's start edge to the playhead ( I )">TRIM START</button
        >
        <button
          class="btn btn--icon"
          onclick={() => dispatch({ type: 'SET_OUT', playhead: ui.playhead })}
          data-tip="Trim End: move clip's end edge to the playhead ( O )">TRIM END</button
        >
      </div>
    </div>

    <div class="prop-row">
      <span class="prop-label">TRACK</span>
      <div class="prop-control">
        <span class="prop-readout prop-ro mono"
          >{doc.tracks.find((t) => t.id === clip!.trackId)?.name ?? '—'}</span
        >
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
  {:else if assets.length === 0}
    <div class="panel-empty">IMPORT MEDIA<br />TO GET STARTED</div>
  {:else}
    <div class="panel-empty">NO CLIP SELECTED</div>
  {/if}
</section>
