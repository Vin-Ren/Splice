import type { DemuxedSource } from './Demuxer.js';

export interface DecodedFrame {
  frame: VideoFrame;
  timestamp: number; // microseconds (VideoFrame.timestamp)
}

interface DecoderEntry {
  source: DemuxedSource;
  decoder: VideoDecoder;
  /** Pending decoded frames, sorted by timestamp ascending */
  queue: DecodedFrame[];
  /** Keyframe-only mode during scrub */
  keyframeOnly: boolean;
  /** Index of the next sample to submit for decoding */
  nextSampleIdx: number;
  /** Whether a decode flush is in flight */
  flushing: boolean;
}

export class Decoder {
  private pool = new Map<string, DecoderEntry>();
  /** Max decoded frames to buffer per source before backpressure */
  private readonly maxQueue = 4;

  register(source: DemuxedSource) {
    if (this.pool.has(source.assetId)) return;
    if (!source.videoTrackId) return;

    console.log(`[Decoder] register ${source.assetId} codec=${source.videoCodec} ${source.width}×${source.height} samples=${source.videoSamples.length} descBytes=${source.videoDescription?.byteLength ?? 0}`);

    const entry: DecoderEntry = {
      source,
      decoder: null as unknown as VideoDecoder,
      queue: [],
      keyframeOnly: false,
      nextSampleIdx: 0,
      flushing: false,
    };

    entry.decoder = new VideoDecoder({
      output: (frame: VideoFrame) => {
        entry.queue.push({ frame, timestamp: frame.timestamp });
        entry.queue.sort((a, b) => a.timestamp - b.timestamp);
        while (entry.queue.length > this.maxQueue * 2) {
          entry.queue.shift()!.frame.close();
        }
      },
      error: (e: DOMException) => {
        console.error(`[Decoder] ERROR ${source.assetId}:`, e.message, e);
      },
    });

    const config: VideoDecoderConfig = {
      codec: source.videoCodec,
      codedWidth: source.width,
      codedHeight: source.height,
    };
    if (source.videoDescription) {
      config.description = source.videoDescription;
    }
    console.log(`[Decoder] configure ${source.assetId}`, JSON.stringify(config).slice(0, 200));

    try {
      entry.decoder.configure(config);
      console.log(`[Decoder] configure OK state=${entry.decoder.state}`);
    } catch (err) {
      console.error(`[Decoder] configure THREW`, err);
    }

    this.pool.set(source.assetId, entry);
  }

  /**
   * Enable/disable keyframe-only mode. Used during scrub (§5.4).
   */
  setScrubMode(assetId: string, scrub: boolean) {
    const e = this.pool.get(assetId);
    if (e) e.keyframeOnly = scrub;
  }

  /**
   * Seek to a timeline time (seconds). Flushes the decoder and queues the
   * nearest keyframe for the given source clip.
   * @param srcTimeMs  Source-space time in seconds (= clip.in + offset * speed)
   */
  seekTo(assetId: string, srcTimeSec: number) {
    const e = this.pool.get(assetId);
    if (!e) return;

    const samples = e.source.videoSamples;
    const targetUs = srcTimeSec * 1e6;
    let keyIdx = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const cts = (s.cts / s.timescale) * 1e6;
      if (s.is_sync && cts <= targetUs) keyIdx = i;
      if (cts > targetUs) break;
    }
    e.nextSampleIdx = keyIdx;

    if (e.decoder.state !== 'closed') {
      e.decoder.reset();
      const config: VideoDecoderConfig = {
        codec: e.source.videoCodec,
        codedWidth: e.source.width,
        codedHeight: e.source.height,
      };
      if (e.source.videoDescription) config.description = e.source.videoDescription;
      e.decoder.configure(config);
    }
    for (const df of e.queue) df.frame.close();
    e.queue = [];
    e.flushing = false;
  }

  /**
   * Returns the best available frame for srcTimeSec, feeds more samples
   * into the decoder, and closes stale frames.
   * Caller must call frame.close() when done with it.
   */
  getFrame(assetId: string, srcTimeSec: number): VideoFrame | null {
    const e = this.pool.get(assetId);
    if (!e || e.decoder.state === 'closed') return null;

    this.feedSamples(e);

    if (!e.queue.length) return null;

    const targetUs = srcTimeSec * 1e6;

    // Find the best frame: latest frame with timestamp <= targetUs
    let best: DecodedFrame | null = null;
    for (const df of e.queue) {
      if (df.timestamp <= targetUs) best = df;
    }
    if (!best && e.queue.length) best = e.queue[0]; // fallback: earliest available

    if (!best) return null;

    // Close frames older than best and remove from queue
    e.queue = e.queue.filter((df) => {
      if (df !== best && df.timestamp < best!.timestamp) {
        df.frame.close();
        return false;
      }
      return true;
    });

    return best.frame;
  }

  private feedSamples(e: DecoderEntry) {
    if (e.decoder.state === 'closed') {
      console.warn(`[Decoder] feedSamples skipped — decoder closed for ${e.source.assetId}`);
      return;
    }
    const samples = e.source.videoSamples;

    while (
      e.queue.length < this.maxQueue &&
      e.nextSampleIdx < samples.length &&
      e.decoder.decodeQueueSize < this.maxQueue
    ) {
      const s = samples[e.nextSampleIdx];
      if (e.keyframeOnly && !s.is_sync) {
        e.nextSampleIdx++;
        continue;
      }
      const chunk = new EncodedVideoChunk({
        type: s.is_sync ? 'key' : 'delta',
        timestamp: Math.round((s.cts / s.timescale) * 1e6),
        duration: Math.round((s.duration / s.timescale) * 1e6),
        data: s.data!,
      });
      e.decoder.decode(chunk);
      e.nextSampleIdx++;
    }
  }

  destroy(assetId: string) {
    const e = this.pool.get(assetId);
    if (!e) return;
    for (const df of e.queue) df.frame.close();
    if (e.decoder.state !== 'closed') e.decoder.close();
    this.pool.delete(assetId);
  }

  destroyAll() {
    for (const assetId of this.pool.keys()) this.destroy(assetId);
  }
}
