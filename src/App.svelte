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
    project,
    projectLoad,
    flushProjectSave,
    copySelection
  } from './state/document.svelte.js';
  import {
    ui,
    seek,
    getTimelineEnd,
    getLoopRange,
    getPlaybackBounds,
    getPreviousNavigationMarker,
    getDuration,
    flash,
    askConfirm,
    openChangelog,
    RESOLUTION_HEIGHTS
  } from './state/ui.svelte.js';
  import { APP_VERSION, LAST_VERSION_KEY, isNewerVersion } from './version.js';
  import { trimToExportRange } from './utils/exportRange.js';
  import { uid, FRAME, detectKind } from './utils/helpers.js';
  import type { Asset, ExportSettings, Marker } from './utils/helpers.js';
  import { findMarkerNear, nextMarker, nextMarkerColor } from './utils/editing.js';
  import { setWorker, engineSend } from './engine/bridge.js';
  import { AudioMixer, type AudioClipDesc } from './engine/AudioMixer.js';
  import { audibleClips } from './engine/audioTimeline.js';
  import {
    exportTimeline,
    ExportCanceled,
    lastExportFailures,
    type ExportClip
  } from './engine/Exporter.js';
  import { fastConcatExport, FastConcatIneligible, type FastClip } from './engine/FastConcat.js';
  import { fileStore, setMeterReader, setBufferReleaser } from './engine/mediaStore.js';
  import { computeWaveform, generateThumbnails, thumbnailCount } from './engine/visuals.svelte.js';

  // AudioMixer lives on the main thread (AudioContext not universally available in workers)
  let mixer: AudioMixer | null = null;
  // Tracks in-flight audio decode promises for files sent via the worker path, so
  // source_error can fall back to the AudioBuffer duration for audio-only formats.
  const pendingAudioDecodes = new Map<string, Promise<AudioBuffer | null>>();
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
    setBufferReleaser((ids) => {
      const released = ids ? [...ids] : undefined;
      mixer?.releaseBuffers(released);
      if (released) {
        for (const id of released) {
          pendingAudioDecodes.delete(id);
          mediaLoadVersions.delete(id);
        }
      } else {
        ui.playing = false;
        pendingAudioDecodes.clear();
        mediaLoadVersions.clear();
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
          await pendingAudioDecodes.get(msg.assetId);
          if (mediaLoadVersions.get(msg.assetId) !== msg.requestId) break;
          pendingAudioDecodes.delete(msg.assetId);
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
          const audioBuf = await (audioP ?? Promise.resolve(null));
          if (mediaLoadVersions.get(msg.assetId) !== msg.requestId) break;
          pendingAudioDecodes.delete(msg.assetId);
          const idx = assets.findIndex((a: Asset) => a.id === msg.assetId);
          if (idx < 0) break;
          const detectedKind = assets[idx].kind;
          // mediabunny demuxes MP4/MOV/MKV/WebM/OGG/etc., so this only fires for genuinely
          // undecodable/corrupt files. Only fall back to 'audio' when the file was actually
          // detected as audio — never silently relabel a video as audio (the old mkv bug).
          if (detectedKind === 'audio' && audioBuf && audioBuf.duration > 0) {
            computeWaveform(msg.assetId, audioBuf);
            assets.splice(idx, 1, {
              ...assets[idx],
              duration: audioBuf.duration,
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
          engineSend({ type: 'seek', time: t });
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

  // ── React to play/pause + playback-rate + scrub changes ──
  // Restart audio on play/pause, clip edits, rate change, and scrub start/end — but NOT on
  // every playhead tick (ui.playhead is read untracked), which would re-cue audio 60×/s.
  // While scrubbing we mute (pause) audio; on release we re-cue from the dropped playhead so
  // playback continues from there.
  $effect(() => {
    if (!mixer) return;
    const playing = ui.playing;
    const scrubbing = ui.scrubbing;
    const rate = ui.playbackRate;
    void ui.seekRevision;
    if (playing && !scrubbing) {
      const audioClips = buildAudioClips();
      // The mixer resumes its context and guards asynchronous tempo preparation
      // against a subsequent pause, seek or edit.
      untrack(() => mixer!.play(audioClips, ui.playhead, rate));
    } else {
      mixer.pause();
    }
  });

  $effect(() => {
    const volume = ui.playbackVolumePercent / 100;
    mixer?.setPlaybackVolume(volume);
  });

  // ── Relink prompt ──
  // When a stored project becomes active (initial load, project switch, or .splice
  // import) its media comes back as offline stubs — only the manifest is persisted.
  // Prompt the user to re-import those files. Runs once on setup (initial load) and
  // again on each project (re)load; the asset check is untracked so mid-session
  // availability changes don't re-trigger it.
  $effect(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- read registers the dep
    projectLoad.epoch;
    untrack(() => {
      ui.loopMarkerIds = null;
      ui.markerNavigationAnchorId = null;
      ui.exportRangeOnly = false;
      if (assets.some((a: Asset) => a.missing && !a.unsupported)) ui.relinkPromptOpen = true;
    });
  });

  function isClipMissing(c: { sourceId: string }): boolean {
    const a = assets.find((x: Asset) => x.id === c.sourceId);
    return !a || a.missing === true || a.loading === true;
  }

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
        gain: c.gain,
        muted: doc.tracks.find((t) => t.id === c.trackId)?.muted ?? false
      }));
  }

  // ── Sync edit-list to worker whenever doc OR asset availability changes ──
  $effect(() => {
    // Compute each clip's EFFECTIVE missing state from live asset availability rather
    // than a stale stored flag — so relinked clips start rendering and offline clips
    // stay inert. Reading `assets` here makes this effect re-run on relink.
    const clips = doc.clips.map((c) => ({ ...c, missing: isClipMissing(c) }));
    const tracks = doc.tracks;
    engineSend({
      type: 'update_edit_list',
      clips: JSON.parse(JSON.stringify(clips)),
      tracks: JSON.parse(JSON.stringify(tracks))
    });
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
    kind: ReturnType<typeof detectKind>
  ): Promise<void> {
    const requestId = ++nextMediaLoad;
    mediaLoadVersions.set(assetId, requestId);
    const isCurrent = () =>
      mediaLoadVersions.get(assetId) === requestId && fileStore.get(assetId) === file;
    pendingAudioDecodes.delete(assetId);
    mixer?.releaseBuffers([assetId]);
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    // Files mp4box/worker can't parse but decodeAudioData can (MP3, WAV, OGG, FLAC…).
    // M4A is an MP4 container — let the worker handle it.
    const isNativeAudioOnly = kind === 'audio' && ext !== 'm4a';
    const isImage = kind === 'image';

    // Keep the raw File on the main thread so the Exporter can re-decode it.
    fileStore.set(assetId, file);

    if (isImage) {
      // Bypass worker and audio decode — get dimensions from the bitmap directly.
      try {
        const bitmap = await createImageBitmap(file);
        if (!isCurrent()) {
          bitmap.close();
          return;
        }
        const objectUrl = URL.createObjectURL(file);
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

    const buffer = await file.arrayBuffer();
    if (!isCurrent()) return;

    if (isNativeAudioOnly) {
      // Bypass the worker — decodeAudioData handles these formats natively.
      const audioBuf = await (mixer?.loadBuffer(assetId, buffer, file.name) ??
        Promise.resolve(null));
      if (!isCurrent()) return;
      if (audioBuf) computeWaveform(assetId, audioBuf);
      const idx = assets.findIndex((a: Asset) => a.id === assetId);
      if (idx < 0) return;
      if (audioBuf && audioBuf.duration > 0) {
        assets.splice(idx, 1, {
          ...assets[idx],
          duration: audioBuf.duration,
          kind: 'audio',
          loading: false,
          missing: false
        });
      } else {
        assets.splice(idx, 1, { ...assets[idx], loading: false, missing: true });
      }
      return;
    }

    const audioCopy = buffer.slice(0); // keep a copy for main-thread audio decode
    const audioP = mixer?.loadBuffer(assetId, audioCopy, file.name) ?? Promise.resolve(null);
    // Build the waveform once the audio track (if any) decodes.
    void audioP.then((buf) => {
      if (buf && isCurrent()) computeWaveform(assetId, buf);
    });
    pendingAudioDecodes.set(assetId, audioP);
    engineSend({ type: 'load_source', assetId, buffer, requestId }, [buffer]);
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

  // ── Export (main thread — see engine/Exporter.ts) ──
  let exportCancelFlag = false;
  let exportController: AbortController | null = null;

  // Native browser warning only while rendering. Browsers control its wording.
  $effect(() => {
    if (ui.exportJob?.status !== 'running') return;
    const protectExport = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', protectExport);
    return () => window.removeEventListener('beforeunload', protectExport);
  });

  onMount(() => {
    const flush = () => flushProjectSave();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
    };
  });

  // Append a timestamped line to the export log shown in the dialog.
  function logExport(msg: string) {
    const t = new Date().toLocaleTimeString([], { hour12: false });
    ui.exportLog.push(`${t}  ${msg}`);
  }

  // EXPORT button opens the dialog in its settings step; the user picks options then starts.
  function openExport() {
    if (ui.exportJob?.status === 'running') return;
    ui.exportRangeOnly = false;
    ui.exportJob = { status: 'setup', pct: 0, etaSec: null };
  }

  // Compute the project resolution from the chosen preset, keeping source aspect.
  // This drives BOTH the export and the live preview canvas (encoders + the preview
  // compositor require even dimensions), so the two always match.
  function projectDimensions(): { width: number; height: number } {
    const res = project.settings.resolution;

    // Custom: use the explicit W×H if valid, otherwise fall back to 1920×1080.
    if (res === 'custom') {
      const cw = project.settings.customWidth ?? 1920;
      const ch = project.settings.customHeight ?? 1080;
      if (Number.isFinite(cw) && cw > 0 && Number.isFinite(ch) && ch > 0) {
        return { width: cw - (cw % 2), height: ch - (ch % 2) };
      }
      return { width: 1920, height: 1080 };
    }

    // Resolve the source asset — prefer the explicit base asset, then fall back to
    // the first online video/image clip on the timeline.
    const baseId = project.settings.baseAssetId;
    const baseAsset = baseId ? assets.find((a: Asset) => a.id === baseId && a.width > 0) : null;
    const firstVideo =
      baseAsset ??
      doc.clips
        .filter((c) => !isClipMissing(c))
        .map((c) => assets.find((a: Asset) => a.id === c.sourceId))
        .find((a) => a && (a.kind === 'video' || a.kind === 'image') && a.width > 0);
    const srcW = firstVideo?.width || 1280;
    const srcH = firstVideo?.height || 720;

    if (res === 'source') {
      return { width: srcW - (srcW % 2), height: srcH - (srcH % 2) };
    }
    const targetH = RESOLUTION_HEIGHTS[res as Exclude<typeof res, 'source' | 'custom'>];
    const w = Math.round((srcW / srcH) * targetH);
    return { width: w - (w % 2), height: targetH - (targetH % 2) };
  }

  function buildExportClips(): ExportClip[] {
    const clips: ExportClip[] = doc.clips
      .filter((c) => !isClipMissing(c))
      .map((c) => {
        const track = doc.tracks.find((t) => t.id === c.trackId);
        const asset = assets.find((a: Asset) => a.id === c.sourceId);
        return {
          clipId: c.id,
          trackId: c.trackId,
          assetId: c.sourceId,
          kind: asset?.kind ?? 'video',
          trackKind: track?.kind ?? 'video',
          trackIndex: doc.tracks.findIndex((t) => t.id === c.trackId),
          trackStart: c.trackStart,
          in: c.in,
          out: c.out,
          speed: c.speed,
          pitchSemitones: c.pitchSemitones ?? 0,
          gain: c.gain,
          muted: track?.muted ?? false
        };
      });
    const range = ui.exportRangeOnly ? getLoopRange() : null;
    return range ? trimToExportRange(clips, range) : clips;
  }

  function exportDuration() {
    const range = ui.exportRangeOnly ? getLoopRange() : null;
    return range ? range.end - range.start : getDuration();
  }

  async function refineExportEstimate(
    settings: ExportSettings,
    dimensions: { width: number; height: number },
    totalDuration: number,
    clips: ExportClip[],
    shouldCancel?: () => boolean
  ): Promise<{ bytes: number; note: string } | null> {
    if (!mixer || !clips.length || totalDuration <= 0) return null;
    // Encode short edits in full. For longer edits, take five 2s windows spread
    // through the timeline so scene changes and varying motion are less likely to
    // make a single easy section dominate the prediction.
    const sampleDuration = totalDuration <= 10 ? totalDuration : 2;
    const samplePositions = [0.04, 0.27, 0.5, 0.73, 0.96];
    const starts =
      totalDuration <= 10 ? [0] : samplePositions.map((p) => p * (totalDuration - sampleDuration));
    const sampledClips: ExportClip[] = [];
    starts.forEach((start, sampleIndex) => {
      const end = Math.min(totalDuration, start + sampleDuration);
      const offset = sampleIndex * sampleDuration;
      for (const clip of clips) {
        const clipStart = Math.max(0, clip.trackStart);
        const clipEnd = clip.trackStart + (clip.out - clip.in) / clip.speed;
        const from = Math.max(start, clipStart);
        const to = Math.min(end, totalDuration, clipEnd);
        if (to <= from) continue;
        const inPoint = Math.max(0, clip.in + (from - clip.trackStart) * clip.speed);
        sampledClips.push({
          ...clip,
          clipId: `${clip.clipId}-sample-${sampleIndex}`,
          in: inPoint,
          out: Math.max(inPoint, Math.min(clip.out, inPoint + (to - from) * clip.speed)),
          trackStart: offset + from - start
        });
      }
    });
    if (!sampledClips.length) return null;
    const sampledDuration = sampleDuration * starts.length;
    const audioIds = [
      ...new Set(
        audibleClips(sampledClips, 0, sampledDuration)
          .filter((c) => c.kind !== 'image')
          .map((c) => c.assetId)
      )
    ];
    const audioBuffers = await mixer.getExportBuffers(audioIds);
    const blob = await exportTimeline({
      width: dimensions.width,
      height: dimensions.height,
      frameRate: settings.fps,
      quality: settings.quality,
      format: settings.format,
      totalDuration: sampledDuration,
      clips: sampledClips,
      files: new Map(fileStore),
      audioBuffers,
      onProgress: () => {},
      shouldCancel: shouldCancel ?? (() => false)
    });
    return {
      bytes: Math.round((blob.size / sampledDuration) * totalDuration),
      note: `Sampled estimate · encoded ${sampledDuration.toFixed(1)}s across ${starts.length} timeline position(s) using the selected settings. Actual size can still vary with scene complexity.`
    };
  }

  async function startExport() {
    if (ui.exportJob?.status === 'running') return;

    const range = ui.exportRangeOnly ? getLoopRange() : null;
    if (ui.exportRangeOnly && !range) {
      ui.exportJob = {
        status: 'error',
        pct: 0,
        etaSec: null,
        message:
          'The selected marker range is no longer available. Select a valid range and try again.'
      };
      return;
    }
    const relevantClips = range ? trimToExportRange(doc.clips, range) : doc.clips;
    if (relevantClips.some((c) => assets.find((a: Asset) => a.id === c.sourceId)?.loading)) {
      ui.exportJob = {
        status: 'error',
        pct: 0,
        etaSec: null,
        message: 'Media is still loading. Wait for import to finish before exporting.'
      };
      return;
    }
    const onlineClips = relevantClips.filter((c) => !isClipMissing(c));
    if (!onlineClips.length) {
      ui.exportJob = {
        status: 'error',
        pct: 0,
        etaSec: null,
        message: range
          ? 'No online clips overlap the selected marker range.'
          : 'Nothing to export — add online clips to the timeline first.'
      };
      return;
    }

    const { width, height } = projectDimensions();
    const totalDuration = exportDuration() || 0;
    const exportFiles = new Map(fileStore);

    // Ensure the latest timeline/settings survive a refresh during rendering.
    flushProjectSave();

    const exportClips = buildExportClips();

    exportCancelFlag = false;
    exportController = new AbortController();
    const signal = exportController.signal;
    ui.exportJob = { status: 'running', pct: 0, etaSec: null };
    ui.exportLog = [];
    logExport(
      `Export started · ${project.settings.format.toUpperCase()} · ${width}×${height} · ${onlineClips.length} clip(s)`
    );

    if (range)
      logExport(
        `Marker range · ${range.start.toFixed(3)}s → ${range.end.toFixed(3)}s · ${totalDuration.toFixed(3)}s duration`
      );

    // Throttle the per-frame progress into the log: one line per ~20% step plus any
    // stage message change, so the log narrates without flooding.
    let lastBucket = -1;
    let lastMsg = '';
    const onProgress = (pct: number, etaSec: number | null, message?: string) => {
      if (ui.exportJob?.status === 'running')
        ui.exportJob = { status: 'running', pct, etaSec, message };
      if (message && message !== lastMsg) {
        lastMsg = message;
        logExport(message);
      }
      const bucket = Math.floor(pct / 20);
      if (pct > 0 && pct < 100 && bucket > lastBucket) {
        lastBucket = bucket;
        logExport(`${pct}%${etaSec != null ? ` · ~${Math.ceil(etaSec)}s left` : ''}`);
      }
    };
    const shouldCancel = () => exportCancelFlag;

    try {
      let blob: Blob | null = null;
      let usedFast = false;
      let fastSkip: string | undefined;

      // ── Fast path: stream-copy / remux when the timeline is concat-compatible ──
      // No decode/encode → fast, lossless, and keeps the source codec (so H.264
      // sources export as a real MP4 even when the browser can't encode H.264).
      // Analysis happens once inside fastConcatExport; ineligibility throws a typed
      // error we catch to fall back silently to the re-encoder.
      if (project.settings.fastConcat) {
        logExport('Trying ⚡ Fast Remux (stream copy, no re-encode)…');
        const fastClips: FastClip[] = exportClips.map((c) => ({ ...c, trackId: c.trackId ?? '' }));
        try {
          blob = await fastConcatExport({
            clips: fastClips,
            files: exportFiles,
            totalDuration,
            resolution: project.settings.resolution,
            format: project.settings.format,
            onProgress: (pct, eta) => onProgress(pct, eta, 'Fast remux — no re-encode'),
            shouldCancel
          });
          usedFast = true;
          logExport('Fast Remux succeeded — lossless, no re-encode.');
        } catch (err) {
          if (err instanceof ExportCanceled) throw err;
          if (err instanceof FastConcatIneligible) {
            fastSkip = err.reason;
            console.log('[Export] fast remux not eligible —', err.reason);
            logExport(`Fast Remux skipped: ${err.reason}`);
          } else {
            fastSkip = 'fast remux failed';
            console.warn('[Export] fast remux errored, falling back to re-encode', err);
            logExport('Fast Remux failed — falling back to re-encode.');
          }
        }
      }

      // ── Fallback: full decode → composite → single-encode ──
      // The Exporter chooses the encoder internally: native H.264/AAC when the browser
      // can encode AVC, software openh264 + AAC otherwise, or WebM for format 'webm' /
      // 'auto' without native AVC. It self-falls-back to WebM if an MP4 path errors, so
      // the export never hard-fails on a codec gap.
      if (!blob) {
        logExport('Preparing audio…');
        if (!mixer) throw new Error('Audio engine is not ready.');
        const audioBuffers = await mixer.getExportBuffers(
          audibleClips(exportClips, 0, totalDuration)
            .filter((c) => c.kind !== 'image')
            .map((c) => c.assetId),
          signal
        );
        if (shouldCancel()) throw new ExportCanceled();
        logExport(
          `Re-encoding ${width}×${height} @ ${project.settings.fps}fps (${project.settings.quality})…`
        );
        blob = await exportTimeline({
          width,
          height,
          frameRate: project.settings.fps,
          quality: project.settings.quality,
          format: project.settings.format,
          totalDuration,
          clips: exportClips,
          files: exportFiles,
          audioBuffers,
          onProgress: (pct, etaSec) => onProgress(pct, etaSec),
          shouldCancel,
          signal
        });
      }

      const ext = blob.type.includes('webm') ? 'webm' : 'mp4';
      // Name the download after the project (sanitised for the filesystem).
      const base =
        (project.name || 'export')
          .trim()
          .replace(/[^\w.-]+/g, '_')
          .replace(/^[_.]+|_+$/g, '') || 'export';
      const filename = `${base}${range ? '_range' : ''}.${ext}`;
      let note: string | undefined;

      // Asked for MP4 but got WebM → both the native and software H.264 paths failed.
      if (!usedFast && ext === 'webm' && project.settings.format === 'mp4') {
        const why = lastExportFailures();
        note =
          'MP4 encoding failed on this browser — exported WebM instead.' + (why ? ` (${why})` : '');
      }
      // 'auto' keeps WebM (no native H.264) for speed; MP4 is one setting away.
      if (!note && !usedFast && ext === 'webm' && project.settings.format === 'auto') {
        note =
          'Exported WebM (fast). Set Format → MP4 for an H.264/AAC file' +
          (fastSkip ? ` (Fast Remux skipped: ${fastSkip}).` : '.');
      }

      const url = URL.createObjectURL(blob);
      const sizeMB = (blob.size / 1_000_000).toFixed(1);
      logExport(`✓ Complete · ${filename} · ${sizeMB} MB`);
      if (note) logExport(`⚠ ${note}`);
      ui.exportJob = {
        status: 'done',
        pct: 100,
        etaSec: 0,
        url,
        filename,
        note,
        sizeBytes: blob.size
      };
      ui.tour.exported = true;
    } catch (err) {
      if (err instanceof ExportCanceled || signal.aborted) {
        logExport('Export canceled.');
        ui.exportJob = { status: 'canceled', pct: 0, etaSec: null };
      } else {
        console.error('[Export]', err);
        logExport(`✗ Failed: ${String(err)}`);
        ui.exportJob = { status: 'error', pct: 0, etaSec: null, message: String(err) };
      }
    } finally {
      exportController = null;
    }
  }

  function cancelExport() {
    exportCancelFlag = true;
    exportController?.abort();
  }

  function closeExport() {
    if (ui.exportJob?.url) {
      const url = ui.exportJob.url;
      setTimeout(() => URL.revokeObjectURL(url), 5_000);
    }
    ui.exportJob = null;
    ui.exportRangeOnly = false;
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
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = ((e.target as HTMLElement)?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (
        (e.target as HTMLElement)?.isContentEditable ||
        document.querySelector('[role="dialog"], .shortcuts-overlay')
      )
        return;
      const mod = e.metaKey || e.ctrlKey;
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
  });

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
        onclick={(e) => dispatch({ type: 'DELETE', leaveGap: e.altKey || e.shiftKey })}>Del</button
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
  <OnboardingGuide />
  <ConfirmDialog />
  <MarkerDialog />
  <ExportDialog
    onStart={startExport}
    onCancel={cancelExport}
    onClose={closeExport}
    onRefine={refineExportEstimate}
    dimensions={projectDimensions()}
    totalDuration={exportDuration()}
    clips={buildExportClips()}
  />
  <ProjectSettings />
  <AboutDialog />
  <ProjectManager />
  <ReportIssue />
  <NewProjectDialog onCreated={afterNewProject} />
  <RelinkPrompt onImport={handleImport} />
  <ChangelogDialog />
</div>
