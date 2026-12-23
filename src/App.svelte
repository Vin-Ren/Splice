<script lang="ts">
  import { onMount, untrack } from 'svelte';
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
  import ConfirmDialog from './components/ConfirmDialog.svelte';
  import ExportDialog from './components/ExportDialog.svelte';
  import ProjectSettings from './components/ProjectSettings.svelte';
  import ReportIssue from './components/ReportIssue.svelte';
  import NewProjectDialog from './components/NewProjectDialog.svelte';
  import RelinkPrompt from './components/RelinkPrompt.svelte';
  import ChangelogDialog from './components/ChangelogDialog.svelte';
  import MarkerDialog from './components/MarkerDialog.svelte';
  import AboutDialog from './components/AboutDialog.svelte';
  import ProjectManager from './components/ProjectManager.svelte';

  import {
    dispatch,
    doc,
    assets,
    addAssets,
    addAssetToTimeline,
    addAssetToNewTrack,
    projectLoad,
    project
  } from './state/document.svelte.js';
  import {
    ui,
    seek,
    getTimelineEnd,
    getLoopRange,
    flash,
    askConfirm,
    openChangelog
  } from './state/ui.svelte.js';
  import { APP_VERSION, LAST_VERSION_KEY, isNewerVersion } from './version.js';
  import { uid, detectKind } from './utils/helpers.js';
  import { canSplit } from './utils/editing.js';
  import type { Asset } from './utils/helpers.js';
  import { setWorker, engineSend } from './engine/bridge.js';
  import { AudioMixer, type AudioClipDesc } from './engine/AudioMixer.js';
  import { fileStore, setMeterReader, setBufferReleaser } from './engine/mediaStore.js';
  import {
    computeWaveform,
    getWaveform,
    generateThumbnails,
    thumbnailCount,
    setPinnedWaveformAssets,
    setWaveformReader,
    releaseVisuals
  } from './engine/visuals.svelte.js';

  import { createExportController } from './editor/exportController.svelte.js';
  import { installEditorKeyboard } from './editor/keyboard.js';
  import { rememberMediaHandle, recoverMediaFile } from './engine/mediaHandles.js';
  import { isClipMissing } from './editor/media.js';

  // AudioMixer lives on the main thread (AudioContext not universally available in workers)
  let mixer: AudioMixer | null = null;
  // Tracks in-flight audio decode promises for files sent via the worker path, so
  // source_error can fall back to the AudioBuffer duration for audio-only formats.
  const pendingAudioDecodes = new Map<string, Promise<AudioBuffer | null>>();
  const waveformReadyAssets = new Set<string>();
  const waveformComputingAssets = new Map<string, number>();
  let waveformComputeSequence = 0;
  const mediaLoadVersions = new Map<string, number>();
  let nextMediaLoad = 0;

  // ── Worker + AudioMixer setup ──
  onMount(() => {
    mixer = new AudioMixer((error) => {
      ui.playing = false;
      void askConfirm(error.message, { title: 'Audio playback failed' });
    });
    mixer.setPlaybackVolume(ui.playbackVolumePercent / 100);
    setMeterReader(() => mixer?.getLevels() ?? { rms: [0, 0], peak: [0, 0] });
    setWaveformReader(async (assetId, start, end, signal) =>
      (await mixer?.getExportBuffers([assetId], signal, new Map([[assetId, { start, end }]])))?.get(
        assetId
      )
    );
    setBufferReleaser((ids) => {
      const released = ids ? [...ids] : undefined;
      mixer?.releaseBuffers(released);
      engineSend({ type: 'release_sources', assetIds: released });
      if (released) {
        for (const id of released) {
          pendingAudioDecodes.delete(id);
          mediaLoadVersions.delete(id);
          waveformReadyAssets.delete(id);
          waveformComputingAssets.delete(id);
        }
      } else {
        ui.playing = false;
        pendingAudioDecodes.clear();
        mediaLoadVersions.clear();
        waveformReadyAssets.clear();
        waveformComputingAssets.clear();
      }
      if (ui.exportJob?.status === 'running') cancelExport();
    });

    // Some browsers require a direct user gesture to start audio output.
    let unlockActive = true;
    const unlock = async () => {
      if (!mixer || !unlockActive) return;
      await mixer.ensureRunning();
      if (mixer.isRunning) {
        unlockActive = false;
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
      }
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);

    const w = new Worker(new URL('./engine/worker.ts', import.meta.url), { type: 'module' });
    setWorker(w);

    w.onmessage = async (e: MessageEvent) => {
      const msg = e.data;
      if (
        (msg.type === 'source_ready' || msg.type === 'source_error') &&
        mediaLoadVersions.get(msg.assetId) !== msg.requestId
      )
        return;
      if (msg.type === 'source_ready' || msg.type === 'source_error')
        console.log(
          `[visuals] worker ${msg.type} · asset ${msg.assetId}${msg.kind ? ' · ' + msg.kind : ''}`
        );
      switch (msg.type) {
        case 'source_ready': {
          const idx = assets.findIndex((a: Asset) => a.id === msg.assetId);
          if (idx >= 0) {
            const existing = assets[idx];
            assets.splice(idx, 1, {
              ...existing,
              duration: msg.duration,
              width: msg.width,
              height: msg.height,
              kind: msg.kind,
              loading: false,
              missing: false
            });
          }
          // Decode a bounded filmstrip for video sources (from the retained raw File).
          if (msg.kind === 'video') {
            const file = fileStore.get(msg.assetId);
            if (file)
              void generateThumbnails(
                msg.assetId,
                file,
                msg.duration,
                thumbnailCount(msg.duration)
              );
            else
              console.warn(
                `[visuals] no retained file for asset ${msg.assetId} — relink to generate thumbnails`
              );
          }
          break;
        }
        case 'source_error': {
          const audioP = pendingAudioDecodes.get(msg.assetId);
          let audioBuf = await (audioP ?? Promise.resolve(mixer?.getBuffer(msg.assetId) ?? null));
          if (!audioBuf && mixer?.getAudioStatus(msg.assetId) === 'ready') {
            try {
              audioBuf = (await mixer.getExportBuffers([msg.assetId])).get(msg.assetId) ?? null;
            } catch {
              audioBuf = null;
            }
          }
          if (mediaLoadVersions.get(msg.assetId) !== msg.requestId) break;
          pendingAudioDecodes.delete(msg.assetId);
          const idx = assets.findIndex((a: Asset) => a.id === msg.assetId);
          if (idx < 0) break;
          const detectedKind = assets[idx].kind;
          // mediabunny demuxes MP4/MOV/MKV/WebM/OGG/etc., so this only fires for genuinely
          // undecodable/corrupt files. Only fall back to 'audio' when the file was actually
          // detected as audio — never silently relabel a video as audio (the old mkv bug).
          if (detectedKind === 'audio' && audioBuf && audioBuf.duration > 0) {
            void cacheWaveform(
              msg.assetId,
              audioBuf,
              () => mediaLoadVersions.get(msg.assetId) === msg.requestId
            );
            assets.splice(idx, 1, {
              ...assets[idx],
              duration: audioBuf.duration,
              audioDuration: audioBuf.duration,
              kind: 'audio',
              loading: false,
              missing: false
            });
          } else {
            console.warn(
              `[App] could not demux ${assets[idx].name} (${detectedKind}) — file may be corrupt or use an unsupported codec`
            );
            assets.splice(idx, 1, {
              ...assets[idx],
              loading: false,
              missing: true,
              unsupported: true
            });
          }
          break;
        }
      }
    };

    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      w.terminate();
      setWaveformReader();
      mixer?.destroy();
    };
  });

  // ── Changelog on version bump ──
  // Show "what's new" the first time the user loads a version newer than the one they
  // last saw, then record the current version. A first-ever visitor with no record
  // gets the changelog only if they're an EXISTING user upgrading from a pre-versioning
  // build (welcome already dismissed) — brand-new users get the WelcomeDialog instead.
  onMount(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(LAST_VERSION_KEY);
    } catch {
      /* private mode */
    }

    if (stored === null) {
      const isExistingUser = !!localStorage.getItem('splice_welcome');
      if (isExistingUser) openChangelog('0.0.0'); // flag every entry as NEW
    } else if (isNewerVersion(APP_VERSION, stored)) {
      openChangelog(stored);
    }

    try {
      localStorage.setItem(LAST_VERSION_KEY, APP_VERSION);
    } catch {
      /* private mode */
    }
  });

  // ── Main-thread rAF clock — AudioContext drives playhead ──
  onMount(() => {
    let rafId = 0;
    function tick() {
      ui.playbackPreparing = ui.playing && !ui.scrubbing && !!mixer?.preparing;
      // While scrubbing, the playhead follows the cursor — don't let the audio clock
      // overwrite it (the drag would be erased every frame). Audio resumes on release.
      if (ui.playing && mixer && !ui.scrubbing) {
        const t = mixer.currentTime;
        const range = ui.loop ? getLoopRange() : null;
        const total = range?.end ?? (getTimelineEnd() || 0);
        if ((t >= total || (range && t < range.start)) && total > 0) {
          if (ui.loop) {
            // Re-cue at the selected range start, or at the timeline start.
            const start = range?.start ?? 0;
            ui.playhead = start;
            mixer.play(buildAudioClips(), start, ui.playbackRate);
            engineSend({ type: 'seek', time: start });
          } else {
            ui.playing = false;
            ui.playhead = total;
            engineSend({ type: 'seek', time: total });
          }
        } else {
          ui.playhead = t;
          engineSend({ type: 'play', playhead: t });
        }
      }
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  });

  // ── Recover from tab backgrounding ──
  // A hidden tab throttles rAF (the worker's render loop pauses), and the browser drops the
  // canvas content + suspends the AudioContext. On return we'd otherwise be left with a black
  // preview and silent audio. Force a fresh repaint, and if we were playing, resume + re-cue
  // audio from the audio clock (its frozen position) so picture and sound continue.
  onMount(() => {
    function onVisible() {
      if (document.visibilityState !== 'visible') return;
      engineSend({ type: 'redraw' });
      // If the AudioContext was suspended while hidden, resume + re-cue from its frozen
      // position. If it kept running (only briefly hidden), leave it — the rAF clock
      // re-syncs the playhead on its own, and re-cueing would just add a glitch.
      if (ui.playing && mixer && !mixer.isRunning) {
        const t = Math.max(0, Math.min(getTimelineEnd() || 0, mixer.currentTime));
        ui.playhead = t;
        mixer.play(buildAudioClips(), t, ui.playbackRate);
        engineSend({ type: 'seek', time: t });
      }
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  // Selection replaces the document object too. Stable value snapshots prevent
  // selection, markers and labels from restarting audio or resubmitting media.
  const audioClipsJSON = $derived(JSON.stringify(buildAudioClips()));
  const editListJSON = $derived(
    JSON.stringify({
      clips: doc.clips.map((c) => ({ ...c, missing: isClipMissing(c) })),
      tracks: doc.tracks
    })
  );

  // ── React to play/pause + playback-rate + scrub changes ──
  // Restart audio on play/pause, clip edits, rate change, and scrub start/end — but NOT on
  // every playhead tick (ui.playhead is read untracked), which would re-cue audio 60×/s.
  // While scrubbing we mute (pause) audio; on release we re-cue from the dropped playhead so
  // playback continues from there.
  let lastMixerEffectKey: string | null = null;
  $effect(() => {
    if (!mixer) return;
    const playing = ui.playing;
    const scrubbing = ui.scrubbing;
    const rate = ui.playbackRate;
    const seekRevision = ui.seekRevision;
    const mixerEffectKey = JSON.stringify([playing, scrubbing, rate, seekRevision, audioClipsJSON]);
    // Svelte can rerun this effect when the document proxy is replaced by a
    // selection-only edit. Re-cue only when an audio-relevant value changed.
    if (mixerEffectKey === lastMixerEffectKey) return;
    lastMixerEffectKey = mixerEffectKey;
    if (playing && !scrubbing) {
      const audioClips: AudioClipDesc[] = JSON.parse(audioClipsJSON);
      // The mixer resumes its context and guards asynchronous tempo preparation
      // against a subsequent pause, seek or edit.
      releaseUnusedAudioBuffers();
      untrack(() => mixer!.play(audioClips, ui.playhead, rate));
    } else {
      mixer.pause();
    }
  });

  $effect(() => {
    const volume = ui.playbackVolumePercent / 100;
    mixer?.setPlaybackVolume(volume);
  });

  function releaseUnusedAudioBuffers() {
    const clips = doc.clips;
    setPinnedWaveformAssets(clips.map((clip) => clip.sourceId));
    const mutedTracks = new Set(doc.tracks.filter((track) => track.muted).map((track) => track.id));
    const audible = clips.filter(
      (clip) =>
        !clip.audioDisabled &&
        clip.gain > 0 &&
        ((clip.leftGain ?? 1) > 0 || (clip.rightGain ?? 1) > 0) &&
        !mutedTracks.has(clip.trackId)
    );
    const used = new Set(audible.map((clip) => clip.sourceId));
    const playhead = untrack(() => ui.playhead);
    const warmAssets = new Set(
      audible
        .filter(
          (clip) =>
            clip.trackStart < playhead + 6 &&
            clip.trackStart + (clip.out - clip.in) / clip.speed > playhead
        )
        .map((clip) => clip.sourceId)
    );
    const missingBuffers: string[] = [];
    for (const assetId of new Set(
      clips.filter((clip) => !clip.audioDisabled).map((c) => c.sourceId)
    )) {
      if (getWaveform(assetId) || mixer?.getAudioStatus(assetId) !== 'ready') continue;
      const buffer = mixer.getBuffer(assetId);
      const file = fileStore.get(assetId);
      if (!file) continue;
      if (buffer) void cacheWaveform(assetId, buffer, () => fileStore.get(assetId) === file);
      else if (warmAssets.has(assetId)) missingBuffers.push(assetId);
    }
    if (missingBuffers.length && mixer) {
      const currentMixer = mixer;
      void currentMixer
        .getExportBuffers(missingBuffers)
        .then((buffers) => {
          for (const [assetId, buffer] of buffers) {
            const file = fileStore.get(assetId);
            if (file && !getWaveform(assetId))
              void cacheWaveform(assetId, buffer, () => fileStore.get(assetId) === file);
          }
        })
        .catch(() => {});
    }
    for (const assetId of waveformReadyAssets)
      if (!used.has(assetId)) mixer?.releaseCachedBuffer(assetId);
  }

  $effect(() => {
    // Keep source PCM for assets used by the current timeline. Imports that exist only in
    // the media bin can release PCM as soon as their reusable waveform peaks are ready.
    releaseUnusedAudioBuffers();
  });

  async function cacheWaveform(assetId: string, buffer: AudioBuffer, isCurrent: () => boolean) {
    const token = ++waveformComputeSequence;
    waveformComputingAssets.set(assetId, token);
    try {
      await computeWaveform(assetId, buffer);
      if (waveformComputingAssets.get(assetId) !== token || !isCurrent()) return;
      waveformReadyAssets.add(assetId);
      releaseUnusedAudioBuffers();
    } finally {
      if (waveformComputingAssets.get(assetId) === token) waveformComputingAssets.delete(assetId);
    }
  }

  // Try stored references before showing the existing manual relink prompt.
  $effect(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- registers reloads
    projectLoad.epoch;
    const projectId = project.id;
    let canceled = false;
    untrack(() => {
      ui.loopMarkerIds = null;
      ui.pendingLoopEndpoint = null;
      ui.markerNavigationAnchorId = null;
      ui.exportRangeOnly = false;
      ui.relinkPromptOpen = false;
      const offline = assets.filter((a: Asset) => a.missing);
      void (async () => {
        await Promise.all(
          offline.map(async (asset) => {
            const file = await recoverMediaFile(projectId, asset.id);
            if (canceled || !file || !assets.includes(asset) || !asset.missing) return;
            const duration = asset.duration;
            asset.loading = true;
            asset.missing = false;
            await loadMediaIntoAsset(asset.id, file, asset.kind, false);
            if (!canceled && asset.kind === 'image' && fileStore.get(asset.id) === file) {
              const restored = assets.find((a) => a.id === asset.id);
              if (restored) restored.duration = duration;
            }
          })
        );
        if (!canceled) ui.relinkPromptOpen = assets.some((a: Asset) => a.missing && !a.unsupported);
      })();
    });
    return () => {
      canceled = true;
    };
  });

  function buildAudioClips(): AudioClipDesc[] {
    // Audio comes from BOTH audio-track clips and video clips that carry an audio
    // track (the mixer skips any clip without a decoded buffer). A video's own audio
    // must play/export — it isn't limited to clips on audio tracks.
    return doc.clips
      .filter((c) => !isClipMissing(c) && assets.find((a) => a.id === c.sourceId)?.kind !== 'image')
      .map((c) => ({
        clipId: c.id,
        assetId: c.sourceId,
        trackStart: c.trackStart,
        in: c.in,
        out: c.out,
        speed: c.speed,
        pitchSemitones: c.pitchSemitones ?? 0,
        gain: c.audioDisabled ? 0 : c.gain,
        leftGain: c.leftGain,
        rightGain: c.rightGain,
        muted: doc.tracks.find((t) => t.id === c.trackId)?.muted ?? false
      }));
  }

  // Only actual edit-list or media availability changes reach the renderer.
  $effect(() => {
    engineSend({ type: 'update_edit_list', ...JSON.parse(editListJSON) });
  });

  // ── Keep the preview canvas resolution in sync with the project/export resolution ──
  $effect(() => {
    const { width, height } = projectDimensions();
    engineSend({ type: 'set_resolution', width, height });
  });

  // ── Media loading ──
  // Load a File's media into an EXISTING asset slot (by id) and flip it online.
  // Shared by import (resolve-or-create id) and explicit rebind (caller-chosen id),
  // so both paths run the same kind-specific loader. `kind` is derived from the file.
  async function loadMediaIntoAsset(
    assetId: string,
    file: File,
    kind: ReturnType<typeof detectKind>,
    remember = true
  ): Promise<void> {
    const requestId = ++nextMediaLoad;
    mediaLoadVersions.set(assetId, requestId);
    const isCurrent = () =>
      mediaLoadVersions.get(assetId) === requestId && fileStore.get(assetId) === file;
    pendingAudioDecodes.delete(assetId);
    waveformReadyAssets.delete(assetId);
    waveformComputingAssets.delete(assetId);
    const existingIndex = assets.findIndex((a: Asset) => a.id === assetId);
    if (existingIndex >= 0) {
      assets[existingIndex].audioDuration = undefined;
      assets[existingIndex].audioStatus = kind === 'image' ? undefined : 'loading';
    }
    mixer?.releaseBuffers([assetId]);
    engineSend({ type: 'release_sources', assetIds: [assetId] });
    releaseVisuals([assetId]);
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    // Audio-only files can use the decoded buffer's duration without a preview worker.
    const isNativeAudioOnly = kind === 'audio' && ext !== 'm4a';
    const isImage = kind === 'image';

    // Keep the raw File on the main thread so the Exporter can re-decode it.
    fileStore.set(assetId, file);
    if (remember) void rememberMediaHandle(project.id, assetId, file);

    if (isImage) {
      // Bypass worker and audio decode — get dimensions from the bitmap directly.
      try {
        const bitmap = await createImageBitmap(file);
        if (!isCurrent()) {
          bitmap.close();
          return;
        }
        const objectUrl = URL.createObjectURL(file);
        const workerBitmap = await createImageBitmap(bitmap);
        if (!isCurrent()) {
          workerBitmap.close();
          bitmap.close();
          URL.revokeObjectURL(objectUrl);
          return;
        }
        engineSend({ type: 'load_image', assetId, file, requestId, bitmap: workerBitmap }, [
          workerBitmap
        ]);
        const idx = assets.findIndex((a: Asset) => a.id === assetId);
        if (idx >= 0) {
          assets.splice(idx, 1, {
            ...assets[idx],
            duration: 5, // default still-image duration on timeline (seconds)
            width: bitmap.width,
            height: bitmap.height,
            kind: 'image',
            loading: false,
            missing: false,
            objectUrl
          });
        }
        bitmap.close();
      } catch (err) {
        if (!isCurrent()) return;
        console.error(`[App] image load failed ${assetId}`, err);
        const idx = assets.findIndex((a: Asset) => a.id === assetId);
        if (idx >= 0) assets.splice(idx, 1, { ...assets[idx], loading: false, missing: true });
      }
      return;
    }

    if (isNativeAudioOnly) {
      const audioBuf = await (mixer?.loadBuffer(assetId, file, file.name) ?? Promise.resolve(null));
      if (!isCurrent()) return;
      if (audioBuf) void cacheWaveform(assetId, audioBuf, isCurrent);
      const idx = assets.findIndex((a: Asset) => a.id === assetId);
      if (idx < 0) return;
      if (audioBuf && audioBuf.duration > 0) {
        assets.splice(idx, 1, {
          ...assets[idx],
          duration: audioBuf.duration,
          audioDuration: audioBuf.duration,
          audioStatus: 'ready',
          kind: 'audio',
          loading: false,
          missing: false
        });
      } else {
        assets.splice(idx, 1, {
          ...assets[idx],
          loading: false,
          missing: true,
          audioStatus: 'error'
        });
      }
      return;
    }

    const audioP = mixer?.loadBuffer(assetId, file, file.name) ?? Promise.resolve(null);
    // Build the waveform once the audio track (if any) decodes.
    void audioP.then((buf) => {
      if (isCurrent()) {
        if (buf) void cacheWaveform(assetId, buf, isCurrent);
        const idx = assets.findIndex((a: Asset) => a.id === assetId);
        if (idx >= 0)
          assets.splice(idx, 1, {
            ...assets[idx],
            audioDuration: buf?.duration,
            audioStatus: mixer?.getAudioStatus(assetId) ?? 'error'
          });
      }
      if (pendingAudioDecodes.get(assetId) === audioP) pendingAudioDecodes.delete(assetId);
    });
    pendingAudioDecodes.set(assetId, audioP);
    engineSend({ type: 'load_source', assetId, file, requestId });
  }

  // ── Import handler ──
  async function importFile(file: File): Promise<void> {
    const name = file.name;
    const kind = detectKind(name);

    const existing = assets.find((a: Asset) => a.name === name);
    // Already have live media for this name — nothing to do.
    if (existing && !existing.missing) return;

    // RELINK an offline asset by name (reuse its id so existing clips rebind by
    // sourceId), or create a fresh placeholder. Both fall through to the same loader.
    let assetId: string;
    if (existing && existing.missing) {
      assetId = existing.id;
      const idx = assets.findIndex((a: Asset) => a.id === assetId);
      if (idx >= 0)
        assets.splice(idx, 1, {
          ...assets[idx],
          loading: true,
          missing: false,
          unsupported: false
        });
    } else {
      assetId = uid('a');
      addAssets([
        { id: assetId, name, duration: 0, width: 0, height: 0, kind, loading: true, missing: false }
      ]);
    }
    ui.selectedAssetId = assetId;
    ui.previewMode = 'asset';
    await loadMediaIntoAsset(assetId, file, kind);
  }

  // Explicitly rebind ANY picked file to a specific (offline) asset slot — no
  // filename match required. Clips stay bound by sourceId; the slot adopts the new
  // file's name/kind so the bin reflects what's actually loaded.
  async function rebindFile(assetId: string, file: File): Promise<void> {
    const idx = assets.findIndex((a: Asset) => a.id === assetId);
    if (idx < 0) return;
    const kind = detectKind(file.name);
    // Release any stale image preview blob before replacing the media.
    const prevUrl = assets[idx].objectUrl;
    if (prevUrl) {
      try {
        URL.revokeObjectURL(prevUrl);
      } catch {
        /* already revoked */
      }
    }
    assets.splice(idx, 1, {
      ...assets[idx],
      name: file.name,
      kind,
      loading: true,
      missing: false,
      unsupported: false,
      objectUrl: undefined
    });
    ui.selectedAssetId = assetId;
    ui.previewMode = 'asset';
    await loadMediaIntoAsset(assetId, file, kind);
  }

  function handleImport(files: File[]) {
    for (const f of files) importFile(f);
  }

  // Tap-to-add from the media bin. Places at the current playhead position so the user
  // has direct control over where the clip lands; switches to the timeline tab on mobile.
  function handleAddToTimeline(asset: Asset) {
    const id = addAssetToTimeline(asset, ui.playhead);
    if (!id) return;
    flash(id);
    ui.previewMode = 'timeline';
    ui.mobilePanel = 'timeline';
  }

  function handleAddToNewTrack(asset: Asset, kind: 'video' | 'audio') {
    const id = addAssetToNewTrack(asset, kind);
    if (!id) return;
    flash(id);
    ui.previewMode = 'timeline';
    ui.mobilePanel = 'timeline';
  }

  const {
    openExport,
    projectDimensions,
    buildExportClips,
    exportDuration,
    refineExportEstimate,
    retryWebm,
    startExport,
    cancelExport,
    closeExport
  } = createExportController(() => mixer);

  function beginExport() {
    if (ui.playing) {
      ui.playing = false;
      mixer?.pause();
    }
    startExport();
  }

  function _handleNewProject() {
    ui.newProjectOpen = true;
  }

  // Reset the view after a blank project is created or a .splice is imported.
  function afterNewProject() {
    seek(0);
    ui.previewMode = 'timeline';
    ui.selectedAssetId = '';
  }

  function openProjectSettings() {
    ui.projectSettingsOpen = true;
    ui.tour.openedProjects = true;
  }

  onMount(installEditorKeyboard);

  // ── Resizable dividers ──
  // Timeline height (px from bottom) — drag the horizontal divider
  let tlHPx = $state(Math.round(window.innerHeight * 0.38));
  // Props width fraction — drag the vertical divider between props and preview
  let propsFrac = $state(0.4);
  // Mobile preview height (px) — drag the handle between preview and the tab panels
  let mobilePreviewPx = $state(Math.round(window.innerHeight * 0.34));
  let appRef: HTMLDivElement;

  function startResizeTimeline(e: MouseEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    ui.tour.resized = true;
    const startY = e.clientY;
    const startH = tlHPx;
    const move = (ev: MouseEvent) => {
      const newH = Math.max(
        100,
        Math.min(window.innerHeight - 200, startH + (startY - ev.clientY))
      );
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
    ui.tour.resized = true;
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

  function startMobilePreviewResize(e: PointerEvent) {
    if (!e.isPrimary) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = mobilePreviewPx;
    const pid = e.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      mobilePreviewPx = Math.max(
        80,
        Math.min(window.innerHeight * 0.72, startH + (ev.clientY - startY))
      );
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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
  data-mpanel={ui.mobilePanel}
  style="--grid-cols:{gridCols};--tl-h:{tlHPx}px;--mobile-preview-h:{mobilePreviewPx}px"
>
  <Tooltip />
  <LeftRail
    onImport={handleImport}
    onRebind={rebindFile}
    onAddToTimeline={handleAddToTimeline}
    onAddToNewTrack={handleAddToNewTrack}
  />
  <Topbar onExport={openExport} onProjectSettings={openProjectSettings} />
  <Properties dimensions={projectDimensions()} />

  <!-- Vertical divider between props and preview -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="resize-handle resize-handle--v"
    role="separator"
    aria-label="Resize properties/preview"
    onmousedown={startResizeProps}
  ></div>

  <Preview dimensions={projectDimensions()} />

  <!-- Mobile-only preview resize handle (hidden on desktop). -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="mobile-preview-resize"
    role="separator"
    aria-label="Resize preview"
    onpointerdown={startMobilePreviewResize}
  ></div>

  <!-- Mobile-only workspace switcher (hidden on desktop via CSS). -->
  <nav class="mobile-tabs" aria-label="Workspace">
    <button
      class="mtab"
      class:is-active={ui.mobilePanel === 'media'}
      onclick={() => {
        ui.mobilePanel = 'media';
        ui.railOpen = true;
      }}
    >
      <span class="mtab-label">Media</span>
      {#if assets.length > 0}
        <span class="mtab-badge">{assets.length}</span>
      {/if}
    </button>
    <button
      class="mtab"
      class:is-active={ui.mobilePanel === 'timeline'}
      onclick={() => (ui.mobilePanel = 'timeline')}
    >
      <span class="mtab-label">Timeline</span>
      {#if doc.clips.length > 0}
        <span class="mtab-badge">{doc.clips.length}</span>
      {/if}
    </button>
    <button
      class="mtab"
      class:is-active={ui.mobilePanel === 'props'}
      onclick={() => (ui.mobilePanel = 'props')}
    >
      <span class="mtab-label">Properties</span>
      {#if doc.selectedClipId != null}
        <span class="mtab-dot"></span>
      {/if}
    </button>
  </nav>

  <!-- Mobile clip action bar: quick actions shown when a clip is selected (hidden on desktop, hidden on media tab). -->
  {#if doc.selectedClipId && ui.mobilePanel !== 'media'}
    <div class="mobile-clip-bar" role="toolbar" aria-label="Clip actions">
      <button
        class="mcb-btn mcb-btn--primary"
        aria-label="Split selected clip at playhead"
        disabled={!doc.clips.some(
          (clip) => clip.id === doc.selectedClipId && canSplit(clip, ui.playhead)
        )}
        onclick={() => {
          if (doc.selectedClipId)
            dispatch({ type: 'SPLIT', clipId: doc.selectedClipId, t: ui.playhead });
        }}>Split</button
      >
      <button
        class="mcb-btn"
        onclick={() => {
          if (!doc.selectedClipId) return;
          const newId = `c${Date.now()}`;
          dispatch({ type: 'DUPLICATE', id: newId, clipId: doc.selectedClipId });
          flash(newId);
        }}>Dup</button
      >
      <button
        class="mcb-btn mcb-btn--danger"
        aria-label="Delete selected clips and close gaps"
        data-tip="Delete selection and close gaps. To keep the space, long-press a clip and choose Delete · keep space."
        onclick={(e) => dispatch({ type: 'DELETE', leaveGap: e.altKey || e.shiftKey })}
        >Delete</button
      >
      <button
        class="mcb-btn"
        onclick={() => {
          ui.mobilePanel = 'props';
        }}>Props</button
      >
    </div>
  {/if}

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
  {#if ui.welcomeDone}
    <OnboardingGuide />
  {/if}
  <ConfirmDialog />
  <MarkerDialog />
  <ExportDialog
    onStart={beginExport}
    onCancel={cancelExport}
    onClose={closeExport}
    onRefine={refineExportEstimate}
    onRetryWebm={retryWebm}
    dimensions={projectDimensions()}
    totalDuration={exportDuration()}
    clips={buildExportClips()}
  />
  <ProjectSettings />
  <AboutDialog />
  <ProjectManager />
  <ReportIssue />
  <NewProjectDialog onCreated={afterNewProject} />
  <RelinkPrompt onImport={handleImport} onRestore={rebindFile} />
  <ChangelogDialog />
</div>
