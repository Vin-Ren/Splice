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
  import { IDENTITY_TRANSFORM } from '../utils/mediaTransform.js';

  let { dimensions }: { dimensions: { width: number; height: number } } = $props();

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
  const canTransform = $derived(
    !!clip &&
      doc.tracks.find((t) => t.id === clip.trackId)?.kind === 'video' &&
      (asset?.kind === 'video' || asset?.kind === 'image')
  );
  const mediaTransform = $derived({ ...IDENTITY_TRANSFORM, ...clip?.transform });
  function setTransform(key: 'x' | 'y' | 'scaleX' | 'scaleY' | 'rotation', e: Event) {
    if (!clip) return;
    const value = Number((e.currentTarget as HTMLInputElement).value);
    if (!Number.isFinite(value)) return;
    const next =
      key === 'x'
        ? clamp(value / dimensions.width, -10000, 10000)
        : key === 'y'
          ? clamp(value / dimensions.height, -10000, 10000)
          : key === 'scaleX' || key === 'scaleY'
            ? value / 100
            : value;
    const transform = {
      ...mediaTransform,
      [key]: key === 'scaleX' || key === 'scaleY' ? clamp(next, 0.01, 100) : next
    };
    if (ui.transformAspectLocked && key === 'scaleX')
      transform.scaleY = clamp(
        mediaTransform.scaleY * (transform.scaleX / mediaTransform.scaleX),
        0.01,
        100
      );
    if (ui.transformAspectLocked && key === 'scaleY')
      transform.scaleX = clamp(
        mediaTransform.scaleX * (transform.scaleY / mediaTransform.scaleY),
        0.01,
        100
      );
    dispatch({ type: 'BEGIN_TRANSFORM', clipId: clip.id });
    dispatch({ type: 'SET_TRANSFORM', clipId: clip.id, transform });
    dispatch({ type: 'COMMIT_TRANSFORM' });
  }
  function applyTransform(transform: typeof mediaTransform) {
    if (!clip) return;
    dispatch({ type: 'BEGIN_TRANSFORM', clipId: clip.id });
    dispatch({ type: 'SET_TRANSFORM', clipId: clip.id, transform });
    dispatch({ type: 'COMMIT_TRANSFORM' });
  }
  function centerTransform() {
    applyTransform({ ...mediaTransform, x: 0.5, y: 0.5 });
  }
  function fitTransform() {
    applyTransform({ ...IDENTITY_TRANSFORM });
  }
  function fillTransform() {
    if (!asset) return;
    const projectAspect = dimensions.width / dimensions.height;
    const sourceAspect = asset.width / asset.height;
    const scale = Math.max(projectAspect / sourceAspect, sourceAspect / projectAspect);
    applyTransform({ ...IDENTITY_TRANSFORM, scaleX: scale, scaleY: scale });
  }
  function rotateTransform(delta: number) {
    applyTransform({ ...mediaTransform, rotation: mediaTransform.rotation + delta });
  }
  function resetTransform() {
    fitTransform();
  }
  let nudgeKey = '';
  function transformKeydown(e: KeyboardEvent) {
    if (!clip || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const label = (e.target as HTMLElement).getAttribute('aria-label') ?? '';
    if (!label.includes('position')) return;
    e.preventDefault();
    e.stopPropagation();
    if (nudgeKey !== e.key) {
      nudgeKey = e.key;
      dispatch({ type: 'BEGIN_TRANSFORM', clipId: clip.id });
    }
    const step = (e.shiftKey ? 10 : 1) / keyDimension(e.key);
    const key = e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? 'x' : 'y';
    const sign = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    dispatch({
      type: 'SET_TRANSFORM',
      clipId: clip.id,
      transform: { ...mediaTransform, [key]: mediaTransform[key] + sign * step }
    });
  }
  function keyDimension(key: string) {
    return key === 'ArrowLeft' || key === 'ArrowRight' ? dimensions.width : dimensions.height;
  }
  function transformKeyup(e: KeyboardEvent) {
    if (nudgeKey === e.key) {
      nudgeKey = '';
      dispatch({ type: 'COMMIT_TRANSFORM' });
    }
  }
  function finishNudge() {
    if (nudgeKey) {
      nudgeKey = '';
      dispatch({ type: 'COMMIT_TRANSFORM' });
    }
  }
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
  let resumeAfterSpeedAdjustment = false;
  function beginSpeedAdjustment() {
    if (speedBase) return;
    speedBase = doc.clips.map((c) => ({ ...c }));
    resumeAfterSpeedAdjustment = ui.playing;
    if (resumeAfterSpeedAdjustment) ui.playing = false;
    dispatch({ type: 'BEGIN' });
  }
  function finishSpeedAdjustment() {
    speedBase = undefined;
    if (resumeAfterSpeedAdjustment) {
      resumeAfterSpeedAdjustment = false;
      ui.playing = true;
    }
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

    {#if canTransform}
      <div class="prop-row">
        <span
          class="prop-label"
          title="Project-frame pixels; the frame dimensions follow project settings"
          >POSITION PX</span
        >
        <div class="prop-control">
          <span class="prop-unit mono">X</span>
          <input
            class="prop-edit mono"
            type="number"
            min={-dimensions.width * 10000}
            max={dimensions.width * 10000}
            step="1"
            value={(mediaTransform.x * dimensions.width).toFixed(1)}
            aria-label="Media X position pixels"
            onkeydown={transformKeydown}
            onkeyup={transformKeyup}
            onblur={finishNudge}
            onchange={(e) => setTransform('x', e)}
          />
          <span class="prop-unit mono">Y</span>
          <input
            class="prop-edit mono"
            type="number"
            min={-dimensions.height * 10000}
            max={dimensions.height * 10000}
            step="1"
            value={(mediaTransform.y * dimensions.height).toFixed(1)}
            aria-label="Media Y position pixels"
            onkeydown={transformKeydown}
            onkeyup={transformKeyup}
            onblur={finishNudge}
            onchange={(e) => setTransform('y', e)}
          />
        </div>
      </div>
      <div class="prop-row">
        <span class="prop-label">SCALE %</span>
        <div class="prop-control">
          <span class="prop-unit mono">X</span>
          <input
            class="prop-edit mono"
            type="number"
            min="1"
            max="10000"
            step="1"
            value={(mediaTransform.scaleX * 100).toFixed(0)}
            aria-label="Media horizontal scale percent"
            onchange={(e) => setTransform('scaleX', e)}
          />
          <span class="prop-unit mono">Y</span>
          <input
            class="prop-edit mono"
            type="number"
            min="1"
            max="10000"
            step="1"
            value={(mediaTransform.scaleY * 100).toFixed(0)}
            aria-label="Media vertical scale percent"
            onchange={(e) => setTransform('scaleY', e)}
          />
          <button
            class="btn btn--mono"
            class:active={ui.transformAspectLocked}
            aria-label="Toggle linked media scale"
            aria-pressed={ui.transformAspectLocked}
            title="Keep scale proportions linked"
            onclick={() => (ui.transformAspectLocked = !ui.transformAspectLocked)}
            >{ui.transformAspectLocked ? 'Linked' : 'Free'}</button
          >
        </div>
      </div>
      <div class="prop-row">
        <span class="prop-label">ROTATION °</span>
        <div class="prop-control">
          <input
            class="prop-edit mono"
            type="number"
            step="1"
            value={mediaTransform.rotation.toFixed(1)}
            aria-label="Media rotation degrees"
            onchange={(e) => setTransform('rotation', e)}
          />
          <button
            class="btn btn--mono"
            onclick={() => rotateTransform(-90)}
            aria-label="Rotate media 90 degrees counterclockwise">−90°</button
          >
          <button
            class="btn btn--mono"
            onclick={() => rotateTransform(90)}
            aria-label="Rotate media 90 degrees clockwise">+90°</button
          >
          <button class="btn btn--mono" onclick={resetTransform} aria-label="Reset media transform"
            >Reset</button
          >
        </div>
      </div>
      <div class="prop-row">
        <span class="prop-label">PRESETS</span>
        <div class="prop-control">
          <button class="btn btn--mono" onclick={centerTransform} aria-label="Center media"
            >Center</button
          >
          <button class="btn btn--mono" onclick={fitTransform} aria-label="Fit media to project"
            >Fit</button
          >
          <button class="btn btn--mono" onclick={fillTransform} aria-label="Fill project with media"
            >Fill</button
          >
        </div>
      </div>
    {/if}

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
            aria-label="Clip speed slider"
            onpointerdown={beginSpeedAdjustment}
            onpointerup={finishSpeedAdjustment}
            onpointercancel={finishSpeedAdjustment}
            onkeydown={beginSpeedKey}
            onkeyup={finishSpeedAdjustment}
            onblur={finishSpeedAdjustment}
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
