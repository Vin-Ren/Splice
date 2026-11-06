import { prepareAudioRegion, releaseAudioRegions, type AudioRegion } from './audioRegions.js';
import { decodeSourceAudio } from './audioDecode.js';
import { audioAbortError, waitForAudio } from './audioAsync.js';
import { audibleClips } from './audioTimeline.js';
import type { AudioMeterLevels } from './mediaStore.js';

export interface AudioClipDesc {
  clipId: string;
  assetId: string;
  trackStart: number; // timeline seconds
  in: number; // source-space in (seconds)
  out: number; // source-space out (seconds)
  speed: number;
  gain: number;
  muted: boolean;
  pitchSemitones?: number;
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
  private nodes = new Map<string, { src: AudioBufferSourceNode; gain: GainNode }>();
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
   * Decode a raw file ArrayBuffer and store it keyed by assetId.
   * Call once per imported file, on the main thread.
   */
  loadBuffer(assetId: string, buffer: ArrayBuffer, name = assetId): Promise<AudioBuffer | null> {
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
      (error) => {
        if (generation !== this.playGeneration) return;
        this._playing = false;
        this._preparing = false;
        this.stopAll();
        this.playbackController = null;
        controller.abort();
        console.error('[AudioMixer] playback failed', error);
        this.onPlaybackError?.(error instanceof Error ? error : new Error(String(error)));
      }
    );
  }

  private async preparePlayback(
    clips: AudioClipDesc[],
    playhead: number,
    generation: number,
    signal: AbortSignal
  ) {
    const prepared: { clip: AudioClipDesc; region: AudioRegion }[] = [];
    const rate = this._rate;
    if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(playhead) || playhead < 0)
      throw new Error('Invalid audio playback position or rate.');
    const audible = audibleClips(clips, playhead);
    await this.getExportBuffers(
      audible.map((clip) => clip.assetId),
      signal
    );

    for (const clip of audible) {
      if (generation !== this.playGeneration) return;
      const error = this.decodeErrors.get(clip.assetId);
      if (error) throw error;
      const buf = this.buffers.get(clip.assetId);
      if (!buf) continue;

      const region = await prepareAudioRegion(
        buf,
        clip.in,
        clip.out,
        clip.speed * rate,
        signal,
        clip.pitchSemitones ?? 0
      );
      if (region) prepared.push({ clip, region });
    }
    await waitForAudio(this.ensureRunning(), signal);
    if (generation !== this.playGeneration) return;
    this.startCtxTime = this.ctx.currentTime;
    this._playing = true;
    this._preparing = false;

    for (const { clip, region } of prepared) {
      const ctxOffset = Math.max(0, clip.trackStart - playhead) / rate;
      const elapsed = Math.max(0, playhead - clip.trackStart) / rate;
      const duration = region.duration - elapsed;
      if (duration <= 0) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = region.buffer;

      const gainNode = this.ctx.createGain();
      gainNode.gain.value = clip.gain;
      src.connect(gainNode);
      gainNode.connect(this.masterGain);

      // Real-time delay until this clip starts is compressed by the preview rate.
      // Prepared buffers are already at the requested tempo. All timings below
      // are buffer seconds at rate 1, including when resuming inside a clip.
      src.start(this.startCtxTime + ctxOffset, region.offset + elapsed, duration);
      this.nodes.set(clip.clipId, { src, gain: gainNode });
    }
  }

  pause() {
    this.playGeneration++;
    this.startPlayhead = this.currentTime;
    this.stopAll();
    this._playing = false;
    this._preparing = false;
    this.playbackController?.abort();
    this.playbackController = null;
    this.playbackAssets.clear();
  }

  seek(t: number) {
    if (!Number.isFinite(t) || t < 0) throw new Error('Invalid audio playback position.');
    if (this.playbackController) this.play(this.lastClips, t, this._rate);
    else this.startPlayhead = t;
  }

  private stopAll() {
    for (const { src, gain } of this.nodes.values()) {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
      src.disconnect();
      gain.disconnect();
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
