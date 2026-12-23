import { audioAbortError, waitForAudio } from './audioAsync.js';
import { audioBufferSourceOffset } from './audioDecode.js';
import type { AudioRegion } from './audioRegions.js';
import { tempoInputBlockSize } from './audioTempo.js';

export const PREVIEW_WINDOW_SECONDS = 2;
export const STARTUP_PREVIEW_WINDOW_SECONDS = 0.75;
let worker: Worker | null = null;
let nextStream = 0;
let nextJob = 0;
interface Reply {
  channels?: Float32Array[];
  needsInput?: boolean;
}
const jobs = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void }>();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./audioPreview.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const job = jobs.get(data.id);
      if (!job) return;
      jobs.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data);
    };
    worker.onerror = () => {
      for (const job of jobs.values()) job.reject(new Error('Preview audio worker failed'));
      jobs.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

/** A bounded, continuous tempo stream starting directly at the requested source
 * position. Only decoded source audio is retained; processed windows are released
 * by Web Audio as they finish playing. Export keeps its separate full render. */
export class PreviewAudioStream {
  private readonly id = nextStream++;
  private readonly sourceStart: number;
  private readonly sourceEnd: number;
  private readonly totalFrames: number;
  private readonly blockSize: number;
  private sourceCursor: number;
  private outputCursor = 0;
  private closed = false;
  private initialized = false;
  private owner: Worker | null = null;
  private readonly abort = () => this.close();

  constructor(
    private source: AudioBuffer,
    inPoint: number,
    outPoint: number,
    private speed: number,
    private pitchSemitones: number,
    private signal: AbortSignal,
    private windowSeconds = PREVIEW_WINDOW_SECONDS,
    sourceOffset = audioBufferSourceOffset(source)
  ) {
    if (
      !Number.isFinite(speed) ||
      speed <= 0 ||
      speed > 16 ||
      !Number.isFinite(pitchSemitones) ||
      Math.abs(pitchSemitones) > 12 ||
      !Number.isFinite(inPoint) ||
      !Number.isFinite(outPoint) ||
      inPoint < 0
    )
      throw new Error('Invalid preview audio timing, speed or pitch');
    if (signal.aborted) throw audioAbortError();
    this.blockSize = tempoInputBlockSize(speed);
    this.sourceCursor = Math.round((inPoint - sourceOffset) * source.sampleRate);
    this.sourceStart = this.sourceCursor;
    this.sourceEnd = Math.min(
      source.length,
      Math.round((outPoint - sourceOffset) * source.sampleRate)
    );
    this.totalFrames = Math.max(0, Math.round((this.sourceEnd - this.sourceCursor) / speed));
    signal.addEventListener('abort', this.abort, { once: true });
  }

  get done() {
    return this.outputCursor >= this.totalFrames;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.signal.removeEventListener('abort', this.abort);
    this.owner?.postMessage({ close: this.id });
  }

  private async inputFrames(count: number) {
    const start = this.sourceCursor;
    const end = Math.min(this.sourceEnd, start + count);
    this.sourceCursor = end;
    if (end <= start)
      return Array.from(
        { length: Math.min(2, this.source.numberOfChannels) },
        () => new Float32Array()
      );
    if (this.source.numberOfChannels <= 2)
      return Array.from({ length: this.source.numberOfChannels }, (_, c) =>
        this.source.getChannelData(c).slice(start, end)
      );
    // Preserve Web Audio's speakers downmix, including center and surround audio.
    const context = new OfflineAudioContext(2, Math.max(1, end - start), this.source.sampleRate);
    const node = context.createBufferSource();
    node.buffer = this.source;
    node.connect(context.destination);
    node.start(0, start / this.source.sampleRate, (end - start) / this.source.sampleRate);
    const stereo = await waitForAudio(context.startRendering(), this.signal);
    return [stereo.getChannelData(0).slice(), stereo.getChannelData(1).slice()];
  }

  private async request(channels: Float32Array[], frames: number): Promise<Reply> {
    if (this.signal.aborted || this.closed) throw audioAbortError();
    const currentWorker = getWorker();
    if (this.owner && this.owner !== currentWorker) throw new Error('Preview audio worker failed');
    this.owner = currentWorker;
    const id = nextJob++;
    return new Promise((resolve, reject) => {
      const abort = () => {
        jobs.delete(id);
        cleanup();
        reject(audioAbortError());
      };
      const cleanup = () => this.signal.removeEventListener('abort', abort);
      jobs.set(id, {
        resolve: (reply) => {
          cleanup();
          resolve(reply);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        }
      });
      this.signal.addEventListener('abort', abort, { once: true });
      try {
        currentWorker.postMessage(
          {
            id,
            streamId: this.id,
            channels,
            outputFrames: frames,
            final: this.sourceCursor >= this.sourceEnd,
            config: !this.initialized
              ? {
                  sampleRate: this.source.sampleRate,
                  speed: this.speed,
                  pitchSemitones: this.pitchSemitones
                }
              : undefined
          },
          channels.map((c) => c.buffer)
        );
        this.initialized = true;
      } catch (error) {
        jobs.delete(id);
        cleanup();
        reject(error);
      }
    });
  }

  async next(
    windowSeconds = this.windowSeconds
  ): Promise<{ region: AudioRegion; offset: number } | null> {
    if (this.signal.aborted) throw audioAbortError();
    if (this.done) return null;
    if (this.closed) throw audioAbortError();
    const offset = this.outputCursor / this.source.sampleRate;
    if (this.speed === 1 && this.pitchSemitones === 0) {
      const region = {
        buffer: this.source,
        offset: this.sourceCursor / this.source.sampleRate,
        duration: (this.sourceEnd - this.sourceCursor) / this.source.sampleRate
      };
      this.outputCursor = this.totalFrames;
      this.close();
      return { region, offset };
    }
    const frames = Math.min(
      this.totalFrames - this.outputCursor,
      Math.max(1, Math.round(windowSeconds * this.source.sampleRate))
    );
    // A little source lookahead primes WSOLA on the first window. At very slow
    // speeds, requesting 250 ms of source ahead would process seconds of unused
    // output before Play. Keep blocks aligned with the offline tempo processor.
    const lookahead = this.source.sampleRate * Math.min(0.25, 0.075 + this.speed / 4);
    const desiredSourceEnd =
      this.sourceStart +
      Math.ceil(((this.outputCursor + frames) * this.speed + lookahead) / this.blockSize) *
        this.blockSize;
    let count = Math.max(0, desiredSourceEnd - this.sourceCursor);
    for (;;) {
      const channels = await this.inputFrames(count);
      const reply = await this.request(channels, frames);
      if (reply.channels) {
        const buffer = new AudioBuffer({
          numberOfChannels: reply.channels.length,
          length: frames,
          sampleRate: this.source.sampleRate
        });
        reply.channels.forEach((c, index) => buffer.getChannelData(index).set(c));
        this.outputCursor += frames;
        if (this.done) this.close();
        return { region: { buffer, offset: 0, duration: frames / this.source.sampleRate }, offset };
      }
      count = Math.ceil(lookahead / this.blockSize) * this.blockSize;
    }
  }
}
