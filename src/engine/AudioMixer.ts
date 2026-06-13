export interface AudioClipDesc {
  clipId: string;
  assetId: string;
  trackStart: number; // timeline seconds
  in: number; // source-space in (seconds)
  out: number; // source-space out (seconds)
  speed: number;
  gain: number;
  muted: boolean;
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
  /** Running source nodes keyed by clipId */
  private nodes = new Map<string, { src: AudioBufferSourceNode; gain: GainNode }>();
  private startCtxTime = 0;
  private startPlayhead = 0;
  private _playing = false;
  /** Global playback-rate multiplier (preview speed). 1 = realtime. */
  private _rate = 1;

  constructor() {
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

  /** Real-time output levels [L, R] in 0..1 (RMS), read from analyser taps. */
  getLevels(): [number, number] {
    if (!this._playing) return [0, 0];
    this.analyserL.getFloatTimeDomainData(this.meterBufL);
    this.analyserR.getFloatTimeDomainData(this.meterBufR);
    const rms = (buf: Float32Array) => {
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      // True RMS amplitude (0..1). The meter maps this to dBFS, so no visual fudge here.
      return Math.min(1, Math.sqrt(sum / buf.length));
    };
    return [rms(this.meterBufL), rms(this.meterBufR)];
  }

  /**
   * Decode a raw file ArrayBuffer and store it keyed by assetId.
   * Call once per imported file, on the main thread.
   */
  async loadBuffer(assetId: string, buffer: ArrayBuffer): Promise<AudioBuffer | null> {
    try {
      const decoded = await this.ctx.decodeAudioData(buffer);
      this.buffers.set(assetId, decoded);
      return decoded;
    } catch (e) {
      // Non-fatal — file may be video-only or unsupported audio format
      console.warn('[AudioMixer] decodeAudioData failed for', assetId, e);
      return null;
    }
  }

  /** Decoded AudioBuffer for an asset, if its audio was decoded (used by the Exporter). */
  getBuffer(assetId: string): AudioBuffer | null {
    return this.buffers.get(assetId) ?? null;
  }

  /** Drop decoded audio for the given assets (or all) so buffers don't accumulate
      across project switches / asset removals. */
  releaseBuffers(ids?: Iterable<string>) {
    if (ids) {
      for (const id of ids) this.buffers.delete(id);
    } else this.buffers.clear();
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

  get playing(): boolean {
    return this._playing;
  }

  play(clips: AudioClipDesc[], playhead: number, rate = 1) {
    this.stopAll();
    this._rate = rate > 0 ? rate : 1;
    this.startPlayhead = playhead;
    this.startCtxTime = this.ctx.currentTime;
    this._playing = true;

    void this.ensureRunning();

    for (const clip of clips) {
      const buf = this.buffers.get(clip.assetId);
      if (!buf || clip.muted) continue;

      const clipEnd = clip.trackStart + (clip.out - clip.in) / clip.speed;
      if (clipEnd <= playhead) continue;

      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      // Per-clip speed × global preview rate.
      src.playbackRate.value = clip.speed * this._rate;

      const gainNode = this.ctx.createGain();
      gainNode.gain.value = clip.gain;
      src.connect(gainNode);
      gainNode.connect(this.masterGain);

      // Real-time delay until this clip starts is compressed by the preview rate.
      const ctxOffset = Math.max(0, clip.trackStart - playhead) / this._rate;
      const srcOffset = clip.in + Math.max(0, playhead - clip.trackStart) * clip.speed;
      const duration = (clip.out - srcOffset) / clip.speed;

      src.start(this.ctx.currentTime + ctxOffset, srcOffset, duration);
      this.nodes.set(clip.clipId, { src, gain: gainNode });
    }
  }

  pause() {
    this.startPlayhead = this.currentTime;
    this.stopAll();
    this._playing = false;
  }

  seek(t: number) {
    this.startPlayhead = t;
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
    this.stopAll();
    this.ctx.close();
  }
}
