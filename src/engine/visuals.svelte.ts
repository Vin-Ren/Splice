/**
 * Timeline content visualization — REAL waveforms + video thumbnails.
 *
 * Replaces the old hash-synthesized clip art with data derived from the actual media:
 *   • audio waveform peaks, computed once per asset from its decoded AudioBuffer;
 *   • a bounded filmstrip of video thumbnails, sampled on demand from its raw File as the visible timeline changes.
 *
 * Both are cached per assetId in reactive maps so every Clip bound to that asset paints
 * the moment the data lands (decode is async). Caches are released alongside the raw
 * Files / audio buffers (see document store) so nothing leaks across project switches.
 *
 * Cost control: thumbnail generation is bounded and adapts to the device — a low-power
 * machine gets a single repeated poster frame instead of a full strip (see `thumbnailCount`).
 */
import { Input, BlobSource, ALL_FORMATS, VideoSampleSink } from 'mediabunny';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { audioBufferSourceOffset } from './audioDecode.js';

// ── Waveform peaks ───────────────────────────────────────────────────────────────
// One normalized peak (0..1) per bucket, spanning the asset's whole duration. A clip
// slices the range it actually shows out of this array, so trimming reveals the matching
// part of the wave. Bucket COUNT scales with duration (≈ BUCKETS_PER_SEC) so a long clip
// keeps fine detail when zoomed in, with a floor for very short clips and a cap to bound
// memory (a peak is 4 bytes, so even the cap is ~1.6 MB/asset — computed in one pass either
// way, so density is effectively free on CPU).
const BUCKETS_PER_SEC = 500; // ≈ one peak every 2 ms — supports deep zoom-in on audio
const MIN_BUCKETS = 2048;
const MAX_BUCKETS = 600_000;
const wavePeaks = new SvelteMap<string, Uint8Array>();
const waveMaxima = new Map<string, number>();
const waveLru = new Map<string, number>();
let pinnedWaveforms = new Set<string>();
const MAX_WAVE_CACHE_BYTES = 16 * 1024 * 1024;
let waveCacheBytes = 0;
const waveTasks = new Map<string, AbortController>();
let waveWorker: Worker | undefined;
let nextWaveJob = 0;
const waveJobs = new Map<
  number,
  {
    resolve: (peaks: Float32Array) => void;
    reject: (error: Error) => void;
  }
>();

function waveformChunk(
  channels: Float32Array[],
  firstBucket: number,
  buckets: number,
  step: number,
  offset: number,
  signal: AbortSignal
): Promise<Float32Array> {
  if (signal.aborted) return Promise.reject(new Error('Waveform canceled'));
  if (!waveWorker) {
    waveWorker = new Worker(new URL('./waveform.worker.ts', import.meta.url), { type: 'module' });
    waveWorker.onmessage = ({ data }) => waveJobs.get(data.id)?.resolve(data.peaks);
    waveWorker.onerror = () => {
      for (const job of waveJobs.values()) job.reject(new Error('Waveform worker failed'));
      waveWorker?.terminate();
      waveWorker = undefined;
    };
  }
  const id = nextWaveJob++;
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      waveJobs.delete(id);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      cleanup();
      reject(new Error('Waveform canceled'));
    };
    waveJobs.set(id, {
      resolve: (peaks) => {
        cleanup();
        resolve(peaks);
      },
      reject: (error) => {
        cleanup();
        reject(error);
      }
    });
    signal.addEventListener('abort', abort, { once: true });
    try {
      waveWorker!.postMessage(
        { id, channels, firstBucket, buckets, step, offset },
        channels.map((channel) => channel.buffer)
      );
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export function getWaveform(assetId: string): Uint8Array | undefined {
  const peaks = wavePeaks.get(assetId);
  if (peaks) {
    waveLru.delete(assetId);
    waveLru.set(assetId, peaks.byteLength);
  }
  return peaks;
}

type WaveformReader = (
  assetId: string,
  start: number,
  end: number,
  signal: AbortSignal
) => Promise<AudioBuffer | undefined>;
let waveformReader: WaveformReader | undefined;

export function setWaveformReader(reader?: WaveformReader) {
  waveformReader = reader;
}

/** Resolve original samples for a visible range when overview peaks are too coarse. */
export async function readWaveformDetail(
  assetId: string,
  start: number,
  end: number,
  bars: number,
  duration: number,
  signal: AbortSignal
): Promise<Uint8Array | undefined> {
  const overview = wavePeaks.get(assetId);
  const max = waveMaxima.get(assetId);
  const from = Math.max(0, start);
  const to = Math.min(duration, end);
  if (!waveformReader || !overview || max === undefined || to <= from || to - from > 30) return;
  if (max === 0) return new Uint8Array(bars);
  const buffer = await waveformReader(assetId, from, to, signal);
  if (!buffer || signal.aborted || wavePeaks.get(assetId) !== overview) return;
  const offset = audioBufferSourceOffset(buffer);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
    buffer.getChannelData(c)
  );
  const result = new Uint8Array(bars);
  for (let i = 0; i < bars; i++) {
    const a = start + ((end - start) * i) / bars;
    const b = start + ((end - start) * (i + 1)) / bars;
    if (b <= offset || a >= offset + buffer.duration) continue;
    const first = Math.max(0, Math.floor((a - offset) * buffer.sampleRate));
    const last = Math.min(
      buffer.length,
      Math.max(first + 1, Math.ceil((b - offset) * buffer.sampleRate))
    );
    let peak = 0;
    for (const channel of channels)
      for (let j = first; j < last; j++) peak = Math.max(peak, Math.abs(channel[j]));
    result[i] = Math.round(Math.min(1, peak / max) * 255);
  }
  return result;
}

/** Keep waveforms for current timeline clips available for immediate redraw. */
export function setPinnedWaveformAssets(assetIds: Iterable<string>) {
  pinnedWaveforms = new Set(assetIds);
}

function releaseWaveform(assetId: string) {
  const bytes = waveLru.get(assetId);
  if (bytes !== undefined) {
    waveCacheBytes -= bytes;
    waveLru.delete(assetId);
  }
  wavePeaks.delete(assetId);
  waveMaxima.delete(assetId);
}

function storeWaveform(assetId: string, peaks: Uint8Array, max: number) {
  releaseWaveform(assetId);
  waveMaxima.set(assetId, max);
  wavePeaks.set(assetId, peaks);
  waveLru.set(assetId, peaks.byteLength);
  waveCacheBytes += peaks.byteLength;
  while (waveCacheBytes > MAX_WAVE_CACHE_BYTES) {
    const oldest = [...waveLru.keys()].find((id) => !pinnedWaveforms.has(id));
    if (!oldest) break;
    releaseWaveform(oldest);
  }
}

/** Compute peaks off-thread, copying at most ~1 MiB per channel at a time. */
export async function computeWaveform(assetId: string, buf: AudioBuffer): Promise<void> {
  waveTasks.get(assetId)?.abort();
  const controller = new AbortController();
  waveTasks.set(assetId, controller);
  const len = buf.length;
  try {
    if (!len) return;
    const target = Math.round(buf.duration * BUCKETS_PER_SEC);
    const buckets = Math.min(len, Math.max(MIN_BUCKETS, Math.min(MAX_BUCKETS, target)));
    const peaks = new Float32Array(buckets);
    const step = len / buckets;
    const chunkBuckets = Math.max(1, Math.min(4096, Math.floor(262144 / step)));
    let max = 0;
    for (let first = 0; first < buckets; first += chunkBuckets) {
      if (controller.signal.aborted) return;
      const count = Math.min(chunkBuckets, buckets - first);
      const offset = Math.floor(first * step);
      const end = Math.min(len, Math.floor((first + count) * step));
      const channels = Array.from({ length: buf.numberOfChannels }, (_, c) =>
        buf.getChannelData(c).slice(offset, end)
      );
      const chunk = await waveformChunk(channels, first, count, step, offset, controller.signal);
      peaks.set(chunk, first);
      for (const peak of chunk) max = Math.max(max, peak);
    }
    if (controller.signal.aborted) return;
    if (max > 0) for (let i = 0; i < buckets; i++) peaks[i] /= max;
    const compact = new Uint8Array(buckets);
    for (let i = 0; i < buckets; i++) compact[i] = Math.round(Math.min(1, peaks[i]) * 255);
    storeWaveform(assetId, compact, max);
  } catch (error) {
    if (!controller.signal.aborted) console.warn('[visuals] waveform failed', assetId, error);
  } finally {
    if (waveTasks.get(assetId) === controller) {
      waveTasks.delete(assetId);
      if (!waveTasks.size) {
        waveWorker?.terminate();
        waveWorker = undefined;
      }
    }
  }
}

// ── Video thumbnails ─────────────────────────────────────────────────────────────
export interface Thumb {
  url: string;
  t: number;
} // object URL + source-time (seconds)
const thumbs = new SvelteMap<string, Thumb[]>();
// Reactive so clips can show a "decoding frames…" indicator while a strip is being built.
const generating = new SvelteSet<string>();

export function getThumbnails(assetId: string): Thumb[] | undefined {
  return thumbs.get(assetId);
}

/** True while this asset's thumbnail strip is still decoding (drives the clip indicator). */
export function isGenerating(assetId: string): boolean {
  return generating.has(assetId);
}

// Fixed visual size; zoom changes sampling density rather than stretching frames.
const THUMB_H = 60;
const MAX_PER_ASSET = 96;
const MAX_TOTAL = 512;
const MAX_TOTAL_THUMBNAIL_BYTES = 24 * 1024 * 1024;
const MAX_DECODERS = 2;
interface ThumbnailState {
  id: string;
  file: File;
  duration: number;
  cache: Map<number, Thumb>;
  pending: Set<number>;
  overview: Set<number>;
  windows: Map<string, number[]>;
  wanted: Set<number>;
  inFlight: Set<number>;
  unavailable: Set<number>;
  canceled: boolean;
  failed: boolean;
  queued: boolean;
  running: boolean;
  input?: Input;
  waiters: (() => void)[];
}
const states = new Map<string, ThumbnailState>();
const lru = new Map<string, { state: ThumbnailState; time: number; bytes: number }>();
let thumbnailBytes = 0;
const queue: ThumbnailState[] = [];
const urlReferences = new Map<string, number>();
const retiredUrls = new Set<string>();
const aliveUrls = new Set<string>();
function revokeUrl(url: string) {
  URL.revokeObjectURL(url);
  retiredUrls.delete(url);
  aliveUrls.delete(url);
}
export function thumbnailUrlAlive(url: string) {
  return aliveUrls.has(url);
}
/** Keep currently painted images alive if their cache entries are evicted. */
export function retainThumbnails(urls: string[]) {
  const unique = [...new Set(urls)].filter((url) => aliveUrls.has(url));
  for (const url of unique) urlReferences.set(url, (urlReferences.get(url) ?? 0) + 1);
  return () => {
    for (const url of unique) {
      const count = (urlReferences.get(url) ?? 1) - 1;
      if (count) urlReferences.set(url, count);
      else {
        urlReferences.delete(url);
        if (retiredUrls.has(url)) revokeUrl(url);
      }
    }
  };
}
let activeDecoders = 0;

/** Preserve the existing poster-only policy on low-power devices. */
export function isLowPower(): boolean {
  const cores = navigator.hardwareConcurrency ?? 8;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return cores <= 4 || mem <= 4;
}
export function thumbnailCount(durationSec: number): number {
  return isLowPower() ? 1 : Math.max(3, Math.min(12, Math.round(durationSec / 2.5)));
}
function publish(state: ThumbnailState) {
  if (!state.canceled)
    thumbs.set(
      state.id,
      [...state.cache.values()].sort((a, b) => a.t - b.t)
    );
}
function removeFrame(state: ThumbnailState, time: number) {
  const key = `${state.id}:${time}`;
  const entry = lru.get(key);
  if (entry) thumbnailBytes -= entry.bytes;
  const frame = state.cache.get(time);
  if (frame) {
    if (urlReferences.has(frame.url)) retiredUrls.add(frame.url);
    else revokeUrl(frame.url);
  }
  state.cache.delete(time);
  lru.delete(key);
}
function saveFrame(state: ThumbnailState, frame: Thumb, bytes: number) {
  if (state.cache.has(frame.t)) removeFrame(state, frame.t);
  state.cache.set(frame.t, frame);
  lru.set(`${state.id}:${frame.t}`, { state, time: frame.t, bytes });
  thumbnailBytes += bytes;
  while (state.cache.size > MAX_PER_ASSET) removeFrame(state, state.cache.keys().next().value!);
  while (lru.size > MAX_TOTAL || thumbnailBytes > MAX_TOTAL_THUMBNAIL_BYTES) {
    const oldest = lru.values().next().value!;
    removeFrame(oldest.state, oldest.time);
    publish(oldest.state);
  }
}
function dropState(state: ThumbnailState) {
  state.canceled = true;
  state.pending.clear();
  state.input?.dispose();
  for (const time of state.cache.keys()) removeFrame(state, time);
  state.waiters.splice(0).forEach((resolve) => resolve());
}
function getState(id: string, file: File, duration: number) {
  let state = states.get(id);
  if (state && state.file !== file) {
    dropState(state);
    states.delete(id);
    thumbs.delete(id);
    state = undefined;
  }
  if (!state) {
    state = {
      id,
      file,
      duration,
      cache: new Map(),
      pending: new Set(),
      overview: new Set(),
      windows: new Map(),
      wanted: new Set(),
      inFlight: new Set(),
      unavailable: new Set(),
      canceled: false,
      failed: false,
      queued: false,
      running: false,
      waiters: []
    };
    states.set(id, state);
  }
  return state;
}
function markUnavailable(state: ThumbnailState, time: number) {
  state.overview.delete(time);
  state.unavailable.add(time);
  while (state.unavailable.size > MAX_PER_ASSET * 4)
    state.unavailable.delete(state.unavailable.values().next().value!);
}
function normalizeTime(state: ThumbnailState, time: number) {
  return Math.round(Math.max(0, Math.min(state.duration - 0.001, time)) * 1000) / 1000;
}
function refreshPending(state: ThumbnailState) {
  const all = [...state.overview, ...[...state.windows.values()].flat()];
  state.wanted = new Set([...new Set(all)].slice(-MAX_PER_ASSET));
  state.pending = new Set(
    [...state.wanted].filter(
      (time) => !state.cache.has(time) && !state.unavailable.has(time) && !state.inFlight.has(time)
    )
  );
}
function requestWindow(state: ThumbnailState, consumer: string, times: number[]) {
  if (state.failed || state.canceled) return;
  state.windows.set(
    consumer,
    times.map((time) => normalizeTime(state, time))
  );
  refreshPending(state);
  enqueue(state);
}
export function cancelThumbnailWindow(assetId: string, consumer: string) {
  const state = states.get(assetId);
  if (!state) return;
  state.windows.delete(consumer);
  refreshPending(state);
}
function enqueue(state: ThumbnailState) {
  if (state.running || state.queued || state.canceled || !state.pending.size) return;
  state.queued = true;
  generating.add(state.id);
  queue.push(state);
  pump();
}
function pump() {
  while (activeDecoders < MAX_DECODERS && queue.length) {
    const state = queue.shift()!;
    state.queued = false;
    if (state.canceled) continue;
    state.running = true;
    activeDecoders++;
    void decodeBatch(state).finally(() => {
      state.running = false;
      activeDecoders--;
      if (!state.canceled && state.pending.size && !state.failed) enqueue(state);
      else {
        if (states.get(state.id) === state) generating.delete(state.id);
        state.waiters.splice(0).forEach((resolve) => resolve());
      }
      pump();
    });
  }
}
async function decodeBatch(state: ThumbnailState) {
  let input: Input | undefined;
  const times = [...state.pending].slice(-8).sort((a, b) => a - b);
  if (!times.length) return;
  times.forEach((time) => {
    state.pending.delete(time);
    state.inFlight.add(time);
  });
  try {
    input = new Input({ source: new BlobSource(state.file), formats: ALL_FORMATS });
    state.input = input;
    const track = await input.getPrimaryVideoTrack();
    if (state.canceled) return;
    if (!track || !(await track.canDecode())) {
      state.failed = true;
      state.pending.clear();
      return;
    }
    let index = 0;
    for await (const sample of new VideoSampleSink(track).samplesAtTimestamps(times)) {
      const time = times[index++];
      if (state.canceled) {
        sample?.close();
        break;
      }
      if (!state.wanted.has(time)) {
        sample?.close();
        continue;
      }
      if (!sample) {
        state.overview.delete(time);
        markUnavailable(state, time);
        continue;
      }
      const width = Math.max(2, Math.round((THUMB_H * sample.displayWidth) / sample.displayHeight));
      const canvas = new OffscreenCanvas(Math.min(240, width), THUMB_H);
      try {
        sample.draw(canvas.getContext('2d')!, (canvas.width - width) / 2, 0, width, THUMB_H);
      } finally {
        sample.close();
      }
      const blob = await canvas
        .convertToBlob({ type: 'image/webp', quality: 0.65 })
        .catch(() => canvas.convertToBlob());
      if (state.canceled || !state.wanted.has(time)) continue;
      const url = URL.createObjectURL(blob);
      const image = new Image();
      image.src = url;
      try {
        await image.decode();
      } catch {
        URL.revokeObjectURL(url);
        markUnavailable(state, time);
        continue;
      }
      if (state.canceled || !state.wanted.has(time)) {
        URL.revokeObjectURL(url);
        continue;
      }
      aliveUrls.add(url);
      saveFrame(state, { t: time, url }, blob.size);
      state.overview.delete(time);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  } catch (error) {
    if (!state.canceled) {
      state.failed = true;
      state.pending.clear();
      console.warn('[visuals] thumbnail decoding failed', state.id, error);
    }
  } finally {
    input?.dispose();
    if (state.input === input) state.input = undefined;
    times.forEach((time) => state.inFlight.delete(time));
    refreshPending(state);
    publish(state);
  }
}

/** Import-time overview. Subsequent requests extend the same bounded cache. */
export async function generateThumbnails(
  assetId: string,
  file: File,
  duration: number,
  count: number
): Promise<void> {
  if (count < 1 || duration <= 0) return;
  const state = getState(assetId, file, duration);
  const times = Array.from({ length: count }, (_, i) => ((i + 0.5) / count) * duration);
  times.forEach((time) => state.overview.add(normalizeTime(state, time)));
  refreshPending(state);
  enqueue(state);
  if (state.running || state.queued)
    await new Promise<void>((resolve) => state.waiters.push(resolve));
}

/** Debounced by visible clips. Never sample the entire zoomed timeline. */
export function requestThumbnails(
  assetId: string,
  file: File,
  duration: number,
  times: number[],
  consumer = 'preview'
) {
  if (isLowPower() || duration <= 0 || !times.length) return;
  requestWindow(getState(assetId, file, duration), consumer, times);
}

export function releaseVisuals(ids?: Iterable<string>): void {
  if (!ids) pinnedWaveforms.clear();
  const targets = ids
    ? [...ids]
    : [...new Set([...states.keys(), ...wavePeaks.keys(), ...waveTasks.keys()])];
  for (const id of targets) {
    waveTasks.get(id)?.abort();
    const state = states.get(id);
    if (state) dropState(state);
    states.delete(id);
    generating.delete(id);
    releaseWaveform(id);
    pinnedWaveforms.delete(id);
    thumbs.delete(id);
  }
}
