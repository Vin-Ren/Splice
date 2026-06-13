/**
 * Timeline content visualization — REAL waveforms + video thumbnails.
 *
 * Replaces the old hash-synthesized clip art with data derived from the actual media:
 *   • audio waveform peaks, computed once per asset from its decoded AudioBuffer;
 *   • a bounded filmstrip of video thumbnails, decoded once per asset from its raw File.
 *
 * Both are cached per assetId in reactive maps so every Clip bound to that asset paints
 * the moment the data lands (decode is async). Caches are released alongside the raw
 * Files / audio buffers (see document store) so nothing leaks across project switches.
 *
 * Cost control: thumbnail generation is bounded and adapts to the device — a low-power
 * machine gets a single poster frame instead of a full strip (see `thumbnailCount`).
 */
import { Input, BlobSource, ALL_FORMATS, VideoSampleSink } from 'mediabunny';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';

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
const wavePeaks = new SvelteMap<string, Float32Array>();

export function getWaveform(assetId: string): Float32Array | undefined {
  return wavePeaks.get(assetId);
}

/** Downsample a decoded AudioBuffer to per-bucket peak amplitudes (max-abs across channels),
 *  normalized so even quiet clips render visibly. One linear pass; runs once per asset. */
export function computeWaveform(assetId: string, buf: AudioBuffer): void {
  const len = buf.length;
  if (len === 0) return;
  const target = Math.round(buf.duration * BUCKETS_PER_SEC);
  const buckets = Math.min(len, Math.max(MIN_BUCKETS, Math.min(MAX_BUCKETS, target)));
  const peaks = new Float32Array(buckets);
  const chans: Float32Array[] = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));

  const step = len / buckets;
  let max = 0;
  for (let i = 0; i < buckets; i++) {
    const start = Math.floor(i * step);
    const end = Math.min(len, Math.floor((i + 1) * step));
    let peak = 0;
    for (const d of chans) {
      for (let j = start; j < end; j++) {
        const v = d[j] < 0 ? -d[j] : d[j];
        if (v > peak) peak = v;
      }
    }
    peaks[i] = peak;
    if (peak > max) max = peak;
  }
  if (max > 0) for (let i = 0; i < buckets; i++) peaks[i] /= max;
  wavePeaks.set(assetId, peaks);
  console.log(
    `[visuals] waveform ready · asset ${assetId} · ${buckets} buckets · ${buf.duration.toFixed(1)}s · peak ${max.toFixed(3)}`
  );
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

// Filmstrip thumbnail height (px). Clips are short; small thumbs keep memory + decode low.
const THUMB_H = 44;

/** Coarse low-power heuristic: few cores or little RAM → poster frame only. */
export function isLowPower(): boolean {
  const cores = navigator.hardwareConcurrency ?? 8;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return cores <= 4 || mem <= 4;
}

/** How many thumbnails to decode for a clip of the given source duration. Low-power
 *  devices get exactly one (a stretched poster frame); otherwise ~1 per 2.5 s, capped. */
export function thumbnailCount(durationSec: number): number {
  if (isLowPower()) return 1;
  return Math.max(3, Math.min(12, Math.round(durationSec / 2.5)));
}

function revoke(list: Thumb[] | undefined): void {
  if (!list) return;
  for (const t of list) {
    try {
      URL.revokeObjectURL(t.url);
    } catch {
      /* already gone */
    }
  }
}

/**
 * Decode `count` evenly-spaced frames from a video File and cache them as thumbnails.
 * Runs off the preview pipeline (its own mediabunny Input on the retained File) and
 * yields between frames so it never blocks the UI. Idempotent per asset.
 */
export async function generateThumbnails(
  assetId: string,
  file: File,
  durationSec: number,
  count: number
): Promise<void> {
  if (generating.has(assetId) || count < 1) return;
  generating.add(assetId);
  revoke(thumbs.get(assetId)); // drop a stale strip (e.g. on relink of the same slot)
  thumbs.delete(assetId);
  const poster = isLowPower();
  const t0 = performance.now();
  console.log(
    `[visuals] thumbnails start · asset ${assetId} · ${count} frame(s)${poster ? ' (low-power: poster only)' : ''} · ${durationSec.toFixed(1)}s`
  );
  try {
    const vt = await new Input({
      source: new BlobSource(file),
      formats: ALL_FORMATS
    }).getPrimaryVideoTrack();
    if (!vt || !(await vt.canDecode())) {
      console.warn(`[visuals] thumbnails skipped · asset ${assetId} · no decodable video track`);
      return;
    }
    const sink = new VideoSampleSink(vt);

    // Sample frame centers (skip the very first/last frame, which are often black/fade).
    const dur = Math.max(0.001, durationSec);
    const times = Array.from({ length: count }, (_, i) =>
      Math.max(0, Math.min(dur - 0.001, ((i + 0.5) / count) * dur))
    );

    const out: Thumb[] = [];
    let i = 0,
      decoded = 0;
    for await (const sample of sink.samplesAtTimestamps(times)) {
      if (sample) {
        const tw = Math.max(2, Math.round(THUMB_H * (sample.displayWidth / sample.displayHeight)));
        const canvas = new OffscreenCanvas(tw, THUMB_H);
        const c2d = canvas.getContext('2d')!;
        sample.draw(c2d, 0, 0, tw, THUMB_H);
        sample.close();
        // Some browsers reject webp from OffscreenCanvas — fall back to PNG so a single
        // unsupported format can't silently abort the whole strip.
        const blob = await canvas
          .convertToBlob({ type: 'image/webp', quality: 0.6 })
          .catch(() => canvas.convertToBlob());
        out.push({ url: URL.createObjectURL(blob), t: times[i] });
        // Publish incrementally so the strip fills in as frames decode. No revoke here —
        // every URL in `out` is still live; the stale set was already released above.
        thumbs.set(assetId, [...out]);
        console.log(
          `[visuals] thumbnail ${++decoded}/${count} · asset ${assetId} · t=${times[i].toFixed(2)}s`
        );
      }
      i++;
      await new Promise<void>((r) => setTimeout(r, 0)); // yield to the UI between frames
    }
    console.log(
      `[visuals] thumbnails done · asset ${assetId} · ${out.length}/${count} frame(s) · ${(performance.now() - t0) | 0} ms`
    );
  } catch (err) {
    console.warn('[visuals] thumbnail generation failed for', assetId, err);
  } finally {
    generating.delete(assetId);
  }
}

// ── Cleanup ──────────────────────────────────────────────────────────────────────
/** Drop cached waveform + thumbnails for the given assets (or all). Mirrors the raw
 *  File / audio-buffer release so visuals don't outlive their media. */
export function releaseVisuals(ids?: Iterable<string>): void {
  if (ids) {
    for (const id of ids) {
      wavePeaks.delete(id);
      revoke(thumbs.get(id));
      thumbs.delete(id);
    }
  } else {
    wavePeaks.clear();
    for (const list of thumbs.values()) revoke(list);
    thumbs.clear();
  }
}
