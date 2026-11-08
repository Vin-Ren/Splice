import { connectStereoLevels } from './stereoLevels.js';
import { releaseAudioRegions, type AudioRegion } from './audioRegions.js';
import { decodeSourceAudio } from './audioDecode.js';
import { audioAbortError, waitForAudio } from './audioAsync.js';
import { PreviewAudioStream } from './audioPreview.js';
import { audibleClips } from './audioTimeline.js';
import type { AudioMeterLevels } from './mediaStore.js';

// Only near-term audio blocks Play; later clips prepare while playback runs.
const STARTUP_LOOKAHEAD = 0.5;
const PLAYBACK_LOOKAHEAD = 6;
const SCHEDULER_INTERVAL_MS = 100;

export interface AudioClipDesc {
  clipId: string;
  assetId: string;
  trackStart: number; // timeline seconds
  in: number; // source-space in (seconds)
  out: number; // source-space out (seconds)
  speed: number;
  gain: number;
  leftGain?: number;
  rightGain?: number;
  muted: boolean;
  pitchSemitones?: number;
}

interface PreviewEntry {
  clip: AudioClipDesc;
  start: number;
  nextTime: number;
  stream: PreviewAudioStream | null;
  done: boolean;
}

export class AudioMixer {
  private ctx: AudioContext;
  private masterGain: GainNode;
  /** Per-channel analysers tapping the master bus for real metering */
  private splitter: ChannelSplitterNode;
  private analyserL: AnalyserNode;
  private analyserR: AnalyserNode;
  private meterBufL: Float32Array<ArrayBuffer>;
  private meterBufR: Float32Array<ArrayBuffer>;
  /** Decoded AudioBuffers keyed by assetId */
  private buffers = new Map<string, AudioBuffer>();
  private pendingDecodes = new Map<string, Promise<AudioBuffer | null>>();
  private decodeControllers = new Map<string, AbortController>();
  private silentAssets = new Set<string>();
  private decodeErrors = new Map<string, Error>();
  private playGeneration = 0;
  private playbackController: AbortController | null = null;
  private playbackAssets = new Set<string>();
  private lastClips: AudioClipDesc[] = [];
  private destroyed = false;
  /** Running source nodes keyed by clipId */
  private nodes = new Map<
    string,
    { src: AudioBufferSourceNode; gain: GainNode; channels: AudioNode[] }
  >();
  private streams = new Set<PreviewAudioStream>();
  private preparationTimer: ReturnType<typeof setInterval> | null = null;
  private startCtxTime = 0;
  private startPlayhead = 0;
  private _playing = false;
  private _preparing = false;
  /** Global playback-rate multiplier (preview speed). 1 = realtime. */
  private _rate = 1;
  constructor(private onPlaybackError?: (error: Error) => void) {
    this.ctx = new AudioContext();
    this.masterGain = this.ctx.createGain();
    // master → analysers (metering) → destination
    this.splitter = this.ctx.createChannelSplitter(2);
    this.analyserL = this.ctx.createAnalyser();
    this.analyserR = this.ctx.createAnalyser();
    this.analyserL.fftSize = 256;
    this.analyserR.fftSize = 256;
    this.masterGain.connect(this.splitter);
    this.splitter.connect(this.analyserL, 0);
    this.splitter.connect(this.analyserR, 1);
    this.masterGain.connect(this.ctx.destination);
    this.meterBufL = new Float32Array(new ArrayBuffer(this.analyserL.fftSize * 4));
    this.meterBufR = new Float32Array(new ArrayBuffer(this.analyserR.fftSize * 4));
  }

  /** Real-time RMS and sample peak levels after preview-only monitor gain. */
  getLevels(): AudioMeterLevels {
    if (!this._playing) return { rms: [0, 0], peak: [0, 0] };
    this.analyserL.getFloatTimeDomainData(this.meterBufL);
    this.analyserR.getFloatTimeDomainData(this.meterBufR);
    const measure = (buf: Float32Array) => {
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < buf.length; i++) {
        const sample = buf[i];
        sum += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
      return { rms: Math.sqrt(sum / buf.length), peak };
    };
    const left = measure(this.meterBufL);
    const right = measure(this.meterBufR);
    return {
      rms: [left.rms, right.rms],
      peak: [left.peak, right.peak]
    };
  }

  /** Set preview-only output gain. Values are clamped to the UI's 0–200% range. */
  setPlaybackVolume(volume: number) {
    if (!Number.isFinite(volume)) return;
    const target = Math.max(0, Math.min(2, volume));
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  /**
   * Decode a File/Blob (or raw bytes) and store it keyed by assetId.
   * Call once per imported file, on the main thread.
   */
  loadBuffer(
    assetId: string,
    buffer: ArrayBuffer | Blob,
    name = assetId
  ): Promise<AudioBuffer | null> {
    if (this.destroyed) return Promise.resolve(null);
    this.releaseBuffers([assetId]);
    const controller = new AbortController();
    this.decodeControllers.set(assetId, controller);
    const promise = Promise.resolve().then(async () => {
      try {
        const decoded = await waitForAudio(
          decodeSourceAudio(this.ctx, buffer, controller.signal),
          controller.signal
        );
        if (this.pendingDecodes.get(assetId) !== promise) return null;
        if (decoded) this.buffers.set(assetId, decoded);
        else this.silentAssets.add(assetId);
        return decoded;
      } catch (error) {
        if (!controller.signal.aborted && this.pendingDecodes.get(assetId) === promise) {
          this.decodeErrors.set(
            assetId,
            new Error(`Audio in “${name}” could not be decoded on this browser.`)
          );
          console.warn('[AudioMixer] decodeAudioData failed for', assetId, error);
        }
        return null;
      }
    });
    this.pendingDecodes.set(assetId, promise);
    const cleanup = () => {
      if (this.pendingDecodes.get(assetId) === promise) {
        this.pendingDecodes.delete(assetId);
        this.decodeControllers.delete(assetId);
      }
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  /** Wait for imports before export takes its audio snapshot. */
  async getExportBuffers(
    assetIds: Iterable<string>,
    signal?: AbortSignal
  ): Promise<Map<string, AudioBuffer>> {
    if (signal?.aborted) throw audioAbortError();
    const ids = [...new Set(assetIds)];
    await Promise.all(
      ids.map(async (id) => {
        // A relink can replace a pending import while we're waiting for it.
        while (this.pendingDecodes.has(id)) {
          await waitForAudio(this.pendingDecodes.get(id)!, signal);
        }
      })
    );
    const buffers = new Map<string, AudioBuffer>();
    if (signal?.aborted) throw audioAbortError();
    for (const id of ids) {
      const error = this.decodeErrors.get(id);
      if (error) throw error;
      const buffer = this.buffers.get(id);
      if (buffer) buffers.set(id, buffer);
      else if (!this.silentAssets.has(id))
        throw new Error('Source audio is unavailable. Re-import the media before exporting.');
    }
    return buffers;
  }

  /** Decoded AudioBuffer for an asset, if its audio was decoded (used by the Exporter). */
  getBuffer(assetId: string): AudioBuffer | null {
    return this.buffers.get(assetId) ?? null;
  }

  getAudioStatus(assetId: string): 'loading' | 'ready' | 'silent' | 'error' {
    if (this.pendingDecodes.has(assetId)) return 'loading';
    if (this.decodeErrors.has(assetId)) return 'error';
    return this.buffers.has(assetId) ? 'ready' : 'silent';
  }

  /** Drop decoded audio for the given assets (or all) so buffers don't accumulate
      across project switches / asset removals. */
  releaseBuffers(ids?: Iterable<string>) {
    const released = ids ? [...ids] : undefined;
    if (!released || released.some((id) => this.playbackAssets.has(id))) this.pause();
    if (released) {
      for (const id of released) {
        const buffer = this.buffers.get(id);
        if (buffer) releaseAudioRegions(buffer);
        this.buffers.delete(id);
        this.pendingDecodes.delete(id);
        this.decodeControllers.get(id)?.abort();
        this.decodeControllers.delete(id);
        this.silentAssets.delete(id);
        this.decodeErrors.delete(id);
      }
    } else {
      releaseAudioRegions();
      this.buffers.clear();
      this.pendingDecodes.clear();
      for (const controller of this.decodeControllers.values()) controller.abort();
      this.decodeControllers.clear();
      this.silentAssets.clear();
      this.decodeErrors.clear();
    }
  }

  get currentTime(): number {
    if (!this._playing) return this.startPlayhead;
    // Timeline advances `_rate`× faster than wall-clock when playing at speed.
    return this.startPlayhead + (this.ctx.currentTime - this.startCtxTime) * this._rate;
  }

  get isRunning(): boolean {
    return this.ctx.state === 'running';
  }

  async ensureRunning(): Promise<void> {
    if (this.ctx.state === 'running') return;
    try {
      await this.ctx.resume();
    } catch {
      /* blocked until user gesture */
    }
  }

  get preparing(): boolean {
    return this._preparing;
  }

  get playing(): boolean {
    return this._playing;
  }

  play(clips: AudioClipDesc[], playhead: number, rate = 1) {
    if (this.destroyed) return;
    this.pause();
    const generation = ++this.playGeneration;
    const controller = new AbortController();
    this.playbackController = controller;
    this.lastClips = clips.map((clip) => ({ ...clip }));
    this.playbackAssets = new Set(
      clips.filter((clip) => !clip.muted && clip.gain !== 0).map((clip) => clip.assetId)
    );
    this._rate = rate;
    this.startPlayhead = playhead;
    // Keep the timeline clock still while tempo buffers are prepared. Pausing,
    // seeking or editing invalidates this request before it can schedule nodes.
    this._playing = false;
    this._preparing = true;
    void this.preparePlayback(this.lastClips, playhead, generation, controller.signal).catch(
      (error) => this.playbackFailed(error, generation, controller)
    );
  }

  private playbackFailed(error: unknown, generation: number, controller: AbortController) {
    if (generation !== this.playGeneration) return;
    this.pause();
    controller.abort();
    console.error('[AudioMixer] playback failed', error);
    this.onPlaybackError?.(error instanceof Error ? error : new Error(String(error)));
  }

  private async prepareWindow(entry: PreviewEntry, rate: number, signal: AbortSignal) {
    const { clip } = entry;
    if (!entry.stream) {
      await this.getExportBuffers([clip.assetId], signal);
      const buffer = this.buffers.get(clip.assetId);
      if (!buffer) {
        entry.done = true;
        return null;
      }
      const sourceStart = clip.in + (entry.start - clip.trackStart) * clip.speed;
      entry.stream = new PreviewAudioStream(
        buffer,
        sourceStart,
        clip.out,
        clip.speed * rate,
        clip.pitchSemitones ?? 0,
        signal
      );
      this.streams.add(entry.stream);
    }
    const window = await entry.stream.next();
    entry.done = entry.stream.done;
    if (entry.done) {
      entry.stream.close();
      this.streams.delete(entry.stream);
    }
    if (!window) return null;
    const trackStart = entry.start + window.offset * rate;
    entry.nextTime = trackStart + window.region.duration * rate;
    return {
      clip: {
        ...clip,
        trackStart,
        clipId: window.offset === 0 ? clip.clipId : `${clip.clipId}:${window.offset}`
      },
      region: window.region
    };
  }

  private scheduleClip(clip: AudioClipDesc, region: AudioRegion | null, rate: number) {
    if (!region) return;
    const start = this.startCtxTime + (clip.trackStart - this.startPlayhead) / rate;
    const when = Math.max(this.ctx.currentTime, start);
    const elapsed = Math.max(0, when - start);
    const duration = region.duration - elapsed;
    if (duration <= 0) return;
    const src = this.ctx.createBufferSource();
    src.buffer = region.buffer;
    const gainNode = this.ctx.createGain();
    gainNode.gain.value = clip.gain;
    src.connect(gainNode);
    const channels = connectStereoLevels(
      this.ctx,
      gainNode,
      this.masterGain,
      clip.leftGain,
      clip.rightGain
    );
    const dispose = () => {
      src.disconnect();
      gainNode.disconnect();
      channels.forEach((node) => node.disconnect());
      if (this.nodes.get(clip.clipId)?.src === src) this.nodes.delete(clip.clipId);
    };
    src.onended = dispose;
    this.nodes.set(clip.clipId, { src, gain: gainNode, channels });
    src.start(when, region.offset + elapsed, duration);
  }

  private async preparePlayback(
    clips: AudioClipDesc[],
    playhead: number,
    generation: number,
    signal: AbortSignal
  ) {
    const rate = this._rate;
    if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(playhead) || playhead < 0)
      throw new Error('Invalid audio playback position or rate.');
    const entries: PreviewEntry[] = audibleClips(clips, playhead).map((clip) => ({
      clip,
      start: Math.max(playhead, clip.trackStart),
      nextTime: Math.max(playhead, clip.trackStart),
      stream: null,
      done: false
    }));
    const startup = entries.filter((entry) => entry.start <= playhead + STARTUP_LOOKAHEAD * rate);
    const running = waitForAudio(this.ensureRunning(), signal);
    const [prepared] = await Promise.all([
      Promise.all(startup.map((entry) => this.prepareWindow(entry, rate, signal))),
      running
    ]);
    if (generation !== this.playGeneration) return;
    this.startCtxTime = this.ctx.currentTime;
    this._playing = true;
    this._preparing = false;
    for (const window of prepared) if (window) this.scheduleClip(window.clip, window.region, rate);

    let busy = false;
    const prepareAhead = async () => {
      if (busy || generation !== this.playGeneration) return;
      busy = true;
      try {
        while (generation === this.playGeneration) {
          const entry = entries
            .filter((entry) => !entry.done)
            .sort((a, b) => a.nextTime - b.nextTime)[0];
          if (!entry) {
            if (this.preparationTimer !== null) clearInterval(this.preparationTimer);
            this.preparationTimer = null;
            return;
          }
          if (entry.nextTime > this.currentTime + PLAYBACK_LOOKAHEAD * rate) break;
          const deadline = entry.nextTime;
          const window = await this.prepareWindow(entry, rate, signal);
          if (generation !== this.playGeneration) return;
          // If the device cannot prepare a window before it is needed, rebuffer
          // there rather than dropping source audio or losing picture sync.
          if (window && this.currentTime > deadline) {
            this.play(this.lastClips, deadline, rate);
            return;
          }
          if (window) this.scheduleClip(window.clip, window.region, rate);
        }
      } finally {
        busy = false;
      }
    };
    const tick = () =>
      void prepareAhead().catch((error) => {
        const controller = this.playbackController;
        if (controller) this.playbackFailed(error, generation, controller);
      });
    this.preparationTimer = setInterval(tick, SCHEDULER_INTERVAL_MS);
    tick();
  }

  pause() {
    if (this.preparationTimer !== null) clearInterval(this.preparationTimer);
    this.preparationTimer = null;
    this.playGeneration++;
    this.startPlayhead = this.currentTime;
    this.stopAll();
    this._playing = false;
    this._preparing = false;
    this.playbackController?.abort();
    for (const stream of this.streams) stream.close();
    this.streams.clear();
    this.playbackController = null;
    this.playbackAssets.clear();
  }

  seek(t: number) {
    if (!Number.isFinite(t) || t < 0) throw new Error('Invalid audio playback position.');
    if (this.playbackController) this.play(this.lastClips, t, this._rate);
    else this.startPlayhead = t;
  }

  private stopAll() {
    for (const { src, gain, channels } of this.nodes.values()) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
      src.onended = null;
      src.disconnect();
      gain.disconnect();
      channels.forEach((node) => node.disconnect());
    }
    this.nodes.clear();
  }

  destroy() {
    if (this.destroyed) return;
    this.pause();
    this.destroyed = true;
    this.releaseBuffers();
    this.ctx.close();
  }
}
