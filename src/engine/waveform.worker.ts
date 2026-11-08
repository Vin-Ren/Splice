// Each message contains a bounded PCM chunk. The playback AudioBuffer stays intact.
self.onmessage = ({
  data
}: MessageEvent<{
  id: number;
  channels: Float32Array[];
  firstBucket: number;
  buckets: number;
  step: number;
  offset: number;
}>) => {
  const { id, channels, firstBucket, buckets, step, offset } = data;
  const peaks = new Float32Array(buckets);
  for (let i = 0; i < buckets; i++) {
    const start = Math.floor((firstBucket + i) * step) - offset;
    const end = Math.min(channels[0].length, Math.floor((firstBucket + i + 1) * step) - offset);
    let peak = 0;
    for (const channel of channels) {
      for (let j = start; j < end; j++) peak = Math.max(peak, Math.abs(channel[j]));
    }
    peaks[i] = peak;
  }
  self.postMessage({ id, peaks }, { transfer: [peaks.buffer] });
};

export {};
