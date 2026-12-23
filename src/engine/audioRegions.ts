import { audioAbortError, waitForAudio } from './audioAsync.js';
import { audioBufferSourceOffset } from './audioDecode.js';

export interface AudioRegion {
  buffer: AudioBuffer;
  offset: number;
  /** Seconds in this buffer, which always plays at rate 1. */
  duration: number;
}

let worker: Worker | null = null;
let nextJob = 0;
const jobs = new Map<
  number,
  { resolve: (channels: Float32Array[]) => void; reject: (error: Error) => void }
>();

function processTempo(
  channels: Float32Array[],
  sampleRate: number,
  speed: number,
  signal: AbortSignal,
  pitchSemitones: number
) {
  if (signal.aborted) return Promise.reject(audioAbortError());
  if (!worker) {
    const current = new Worker(new URL('./audioTempo.worker.ts', import.meta.url), {
      type: 'module'
    });
    worker = current;
    current.onmessage = ({ data }) => {
      if (worker !== current) return;
      const job = jobs.get(data.id);
      if (!job) return;
      jobs.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.channels);
    };
    current.onerror = () => {
      if (worker !== current) return;
      for (const job of jobs.values()) job.reject(new Error('Audio tempo worker failed'));
      jobs.clear();
      worker?.terminate();
      worker = null;
    };
  }
  const id = nextJob++;
  return new Promise<Float32Array[]>((resolve, reject) => {
    const abort = () => {
      jobs.delete(id);
      // An extreme slow-down can spend seconds inside one synchronous WSOLA
      // processing step. With no remaining callers, terminate immediately so
      // the next play/export request can start on a fresh worker.
      if (!jobs.size) {
        worker?.terminate();
        worker = null;
      } else worker?.postMessage({ cancel: id });
      reject(audioAbortError());
    };
    const cleanup = () => signal.removeEventListener('abort', abort);
    jobs.set(id, {
      resolve: (output) => {
        cleanup();
        resolve(output);
      },
      reject: (error) => {
        cleanup();
        reject(error);
      }
    });
    signal.addEventListener('abort', abort, { once: true });
    try {
      worker!.postMessage(
        { id, channels, sampleRate, speed, pitchSemitones },
        channels.map((c) => c.buffer)
      );
    } catch (error) {
      jobs.delete(id);
      cleanup();
      reject(error);
    }
  });
}

// Share prepared regions between playback and export, with a bounded LRU cache.
let sourceIds = new WeakMap<AudioBuffer, number>();
let nextSource = 0;
const cache = new Map<string, { source: AudioBuffer; region: AudioRegion; bytes: number }>();
interface PendingRegion {
  source: AudioBuffer;
  controller: AbortController;
  promise: Promise<AudioRegion>;
  consumers: number;
}
const pending = new Map<string, PendingRegion>();
let cachedBytes = 0;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;

export function releaseAudioRegions(source?: AudioBuffer) {
  for (const [key, task] of pending) {
    if (!source || task.source === source) {
      pending.delete(key);
      task.controller.abort();
    }
  }
  for (const [key, entry] of cache) {
    if (!source || entry.source === source) {
      cachedBytes -= entry.bytes;
      cache.delete(key);
    }
  }
  if (source) sourceIds.delete(source);
  else sourceIds = new WeakMap();
}

/** Trim before stretching: no audio outside the selected source range enters WSOLA. */
export async function prepareAudioRegion(
  source: AudioBuffer,
  inPoint: number,
  outPoint: number,
  speed: number,
  signal?: AbortSignal,
  pitchSemitones = 0,
  sourceOffset = audioBufferSourceOffset(source)
): Promise<AudioRegion | null> {
  if (signal?.aborted) throw audioAbortError();
  if (!Number.isFinite(speed) || speed <= 0) throw new Error('Invalid audio speed');
  if (!Number.isFinite(pitchSemitones) || Math.abs(pitchSemitones) > 12)
    throw new Error('Pitch must be between -12 and +12 semitones');
  if (!Number.isFinite(inPoint) || !Number.isFinite(outPoint) || inPoint < 0)
    throw new Error('Invalid audio trim range');
  const start = Math.max(0, Math.round((inPoint - sourceOffset) * source.sampleRate));
  const end = Math.min(source.length, Math.round((outPoint - sourceOffset) * source.sampleRate));
  if (end <= start) return null;
  if (
    (speed !== 1 || pitchSemitones !== 0) &&
    Math.round((end - start) / speed) * Math.min(2, source.numberOfChannels) * 4 > 256 * 1024 * 1024
  )
    throw new Error(
      'Audio at this speed is too large to prepare. Split the clip or increase its speed.'
    );
  if (speed === 1 && pitchSemitones === 0)
    return {
      buffer: source,
      offset: start / source.sampleRate,
      duration: (end - start) / source.sampleRate
    };
  if (!sourceIds.has(source)) sourceIds.set(source, nextSource++);
  const sourceId = sourceIds.get(source)!;
  const key = `${sourceId}:${start}:${end}:${speed}:${pitchSemitones}`;
  const existing = cache.get(key);
  if (existing) {
    cache.delete(key);
    cache.set(key, existing);
    return existing.region;
  }
  let task = pending.get(key);
  if (task?.controller.signal.aborted) task = undefined;

  if (!task) {
    const controller = new AbortController();
    const promise = (async () => {
      let channels: Float32Array[];
      if (source.numberOfChannels > 2) {
        // Match Web Audio's normal speaker downmix into the stereo master bus.
        const context = new OfflineAudioContext(2, end - start, source.sampleRate);
        const node = context.createBufferSource();
        node.buffer = source;
        node.connect(context.destination);
        node.start(0, start / source.sampleRate, (end - start) / source.sampleRate);
        const stereo = await waitForAudio(context.startRendering(), controller.signal);
        channels = [stereo.getChannelData(0).slice(), stereo.getChannelData(1).slice()];
      } else {
        channels = Array.from({ length: source.numberOfChannels }, (_, c) =>
          source.getChannelData(c).slice(start, end)
        );
      }
      const processed = await processTempo(
        channels,
        source.sampleRate,
        speed,
        controller.signal,
        pitchSemitones
      );
      if (controller.signal.aborted) throw audioAbortError();
      const buffer = new AudioBuffer({
        numberOfChannels: processed.length,
        length: processed[0].length,
        sampleRate: source.sampleRate
      });
      processed.forEach((channel, c) => buffer.getChannelData(c).set(channel));
      const region = { buffer, offset: 0, duration: buffer.duration };
      const bytes = buffer.length * buffer.numberOfChannels * 4;
      if (bytes <= MAX_CACHE_BYTES && sourceIds.get(source) === sourceId) {
        const previous = cache.get(key);
        if (previous) cachedBytes -= previous.bytes;
        cache.set(key, { source, region, bytes });
        cachedBytes += bytes;
        while (cachedBytes > MAX_CACHE_BYTES) {
          const oldest = cache.entries().next().value!;
          cache.delete(oldest[0]);
          cachedBytes -= oldest[1].bytes;
        }
      }
      return region;
    })();
    task = { source, controller, promise, consumers: 0 };
    pending.set(key, task);
    const current = task;
    const cleanup = () => {
      if (pending.get(key) === current) pending.delete(key);
    };
    void promise.then(cleanup, cleanup);
  }
  const current = task;
  current.consumers++;
  try {
    return await waitForAudio(current.promise, signal);
  } finally {
    current.consumers--;
    if (current.consumers === 0 && pending.get(key) === current) {
      pending.delete(key);
      current.controller.abort();
    }
  }
}
