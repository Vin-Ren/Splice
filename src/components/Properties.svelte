<script lang="ts">
  import { RotateCcw, PanelLeftClose, PanelRightClose, AudioLines } from '@lucide/svelte';
  import { resolveTrim, EDIT_EPS } from '../utils/editing.js';
  import {
    dispatch,
    doc,
    assets,
    setAssetDuration,
    separateAudio,
    separateAudioReason
  } from '../state/document.svelte.js';
  import { ui, getSelectedClip } from '../state/ui.svelte.js';
  import { clipDur, formatTC } from '../utils/helpers.js';
  import type { Asset } from '../utils/helpers.js';
  import { getWaveform } from '../engine/visuals.svelte.js';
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
  const hasAudio = $derived(
    asset && !clip?.audioDisabled && (asset.kind === 'audio' || getWaveform(asset.id) !== undefined)
  );
  const channels = [
    { key: 'leftGain', label: 'LEFT' },
    { key: 'rightGain', label: 'RIGHT' }
  ] as const;
  function onChannelInput(e: Event, channel: 'leftGain' | 'rightGain', typed = false) {
    const v = num(e);
    if (!Number.isFinite(v)) return;
    if (typed) dispatch({ type: 'BEGIN' });
    dispatch({ type: 'CHANNEL_GAIN', channel, v: typed ? v / 100 : v });
  }
  const isImage = $derived(asset?.kind === 'image');
  const timelineDur = $derived(clip ? clipDur(clip) : 0);
  const startT = $derived(clip ? clip!.trackStart : 0);
  const endT = $derived(startT + timelineDur);

  function canTrim(edge: 'l' | 'r') {
    if (!clip) return false;
    const result = resolveTrim(
      clip,
      asset,
      doc.clips,
      edge,
      ui.playhead,
      [],
      1,
      true,
      doc.tracks.find((t) => t.id === clip.trackId)?.kind === 'audio'
    );
    return (
      result != null &&
      Math.abs(result.value - ui.playhead) < EDIT_EPS &&
      Math.abs((edge === 'l' ? clip.trackStart : endT) - ui.playhead) > EDIT_EPS
    );
  }
  function num(e: Event): number {
    return parseFloat((e.target as HTMLInputElement).value);
  }
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  let speedBase: typeof doc.clips | undefined;
  function beginSpeedAdjustment() {
    speedBase = doc.clips.map((c) => ({ ...c }));
    dispatch({ type: 'BEGIN' });
  }
  function beginSpeedKey(e: KeyboardEvent) {
    if (
      [
        'ArrowLeft',
        'ArrowRight',
        'ArrowUp',
        'ArrowDown',
        'Home',
        'End',
        'PageUp',
        'PageDown'
      ].includes(e.key)
    )
      beginSpeedAdjustment();
  }

  function onSpeedInput(e: Event) {
    const v = num(e);
    if (Number.isFinite(v)) dispatch({ type: 'SPEED', v, baseClips: speedBase });
  }
  function onGainInput(e: Event) {
    const v = num(e);
    if (!isNaN(v)) dispatch({ type: 'GAIN', v });
  }
  function onPitchInput(e: Event) {
    const v = num(e);
    if (Number.isFinite(v)) dispatch({ type: 'PITCH', v: clamp(v, -12, 12) });
  }
  function onPitchCommit(e: Event) {
    if (!Number.isFinite(num(e))) return;
    dispatch({ type: 'BEGIN' });
    onPitchInput(e);
  }
  function beginAdjustmentKey(e: KeyboardEvent) {
    if (
      [
        'ArrowLeft',
        'ArrowRight',
        'ArrowUp',
        'ArrowDown',
        'Home',
        'End',
        'PageUp',
        'PageDown'
      ].includes(e.key)
    )
      dispatch({ type: 'BEGIN' });
  }
  // Typed edits (commit on change): grouped under one history step, then clamped to the slider range.
  function onSpeedCommit(e: Event) {
    const v = num(e);
    if (!Number.isFinite(v)) return;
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
    const out = clip.in + durSec * clip.speed;
    dispatch({ type: 'BEGIN_TRIM' });
    dispatch({ type: 'TRIM', clipId: clip.id, in: clip.in, out, trackStart: clip.trackStart });
    dispatch({ type: 'COMMIT_TRIM' });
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
            label="Source duration"
            onCommit={onAssetDuration}
            min={0.1}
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
              aria-label="Clip speed"
              onchange={onSpeedCommit}
              data-tip="Playback speed — preserves pitch; use Pitch for a voice effect"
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
            onpointerdown={beginSpeedAdjustment}
            onpointerup={() => {
              speedBase = undefined;
            }}
            onpointercancel={() => {
              speedBase = undefined;
            }}
            onkeydown={beginSpeedKey}
            onkeyup={() => {
              speedBase = undefined;
            }}
            oninput={onSpeedInput}
          />
        </div>
      </div>
      <div class="prop-row">
        <span class="prop-label">PITCH</span>
        <div class="prop-control">
          <span class="prop-edit-wrap">
            <input
              class="prop-edit mono"
              type="number"
              min="-12"
              max="12"
              step="1"
              aria-label="Pitch in semitones"
              disabled={clip.audioDisabled}
              value={clip.pitchSemitones ?? 0}
              onchange={onPitchCommit}
              data-tip="Pitch in semitones — 0 keeps the original voice; positive values add a chipmunk effect"
            />
            <span class="prop-unit mono">st</span>
          </span>
          <input
            class="slider"
            type="range"
            min="-12"
            max="12"
            step="1"
            aria-label="Pitch shift"
            disabled={clip.audioDisabled}
            value={clip.pitchSemitones ?? 0}
            onpointerdown={() => dispatch({ type: 'BEGIN' })}
            onkeydown={beginAdjustmentKey}
            oninput={onPitchInput}
          />
          <button
            class="btn btn--icon"
            aria-label="Reset pitch to natural"
            disabled={clip.audioDisabled}
            data-tip="Natural pitch (0 semitones)"
            onclick={() => {
              dispatch({ type: 'BEGIN' });
              dispatch({ type: 'PITCH', v: 0 });
            }}><RotateCcw size={14} aria-hidden="true" /></button
          >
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
              aria-label="Clip gain"
              disabled={clip.audioDisabled}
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
            aria-label="Clip gain slider"
            disabled={clip.audioDisabled}
            value={clip.gain}
            onpointerdown={() => dispatch({ type: 'BEGIN' })}
            onkeydown={beginAdjustmentKey}
            oninput={onGainInput}
          />
        </div>
      </div>
    {/if}

    {#if hasAudio}
      {#each channels as channel}
        <div class="prop-row prop-vol">
          <span class="prop-label">{channel.label}</span>
          <div class="prop-control">
            <span class="prop-edit-wrap">
              <input
                class="prop-edit mono"
                type="number"
                min="0"
                max="200"
                step="1"
                aria-label={`${channel.label === 'LEFT' ? 'Left' : 'Right'} channel gain`}
                value={Math.round((clip[channel.key] ?? 1) * 100)}
                onchange={(e) => onChannelInput(e, channel.key, true)}
              />
              <span class="prop-unit mono">%</span>
            </span>
            <input
              class="slider"
              type="range"
              min="0"
              max="2"
              step="0.01"
              aria-label={`${channel.label === 'LEFT' ? 'Left' : 'Right'} channel gain slider`}
              value={clip[channel.key] ?? 1}
              onpointerdown={() => dispatch({ type: 'BEGIN' })}
              onkeydown={beginAdjustmentKey}
              oninput={(e) => onChannelInput(e, channel.key)}
            />
          </div>
        </div>
      {/each}
    {/if}
    {#if asset.kind === 'video'}
      <div class="prop-row">
        <span class="prop-label">AUDIO</span>
        <div class="prop-control">
          {#if clip.audioDisabled}<span class="prop-readout prop-ro mono">Audio split</span>{:else}
            <button
              class="btn"
              disabled={separateAudioReason(clip, asset) !== null}
              data-tip={separateAudioReason(clip, asset) ?? 'Move audio to its own track'}
              onclick={() => separateAudio(clip, asset)}
              ><AudioLines size={14} /> Split Audio (Track)</button
            >{/if}
        </div>
      </div>
    {/if}
    <div class="prop-row">
      <span class="prop-label">START</span>
      <div class="prop-control">
        <TimecodeInput
          value={startT}
          label="Start"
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
          label="Duration"
          onCommit={onDuration}
          min={0.1}
          tip="Timeline duration — resizes from the left edge"
        />
      </div>
    </div>
    <div class="prop-row">
      <span class="prop-label">END</span>
      <div class="prop-control">
        <TimecodeInput
          value={endT}
          label="End"
          onCommit={onEnd}
          min={0.1}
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
          disabled={!canTrim('l')}
          data-tip="Trim Start: move clip's start edge to the playhead ( I )"
          ><PanelLeftClose size={14} aria-hidden="true" /> TRIM START</button
        >
        <button
          class="btn btn--icon"
          onclick={() => dispatch({ type: 'SET_OUT', playhead: ui.playhead })}
          disabled={!canTrim('r')}
          data-tip="Trim End: move clip's end edge to the playhead ( O )"
          ><PanelRightClose size={14} aria-hidden="true" /> TRIM END</button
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
