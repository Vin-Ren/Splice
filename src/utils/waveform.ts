/** Keep a fixed number of pixels per bar, even on very wide timeline clips. */
export function waveformWindow(
  clipWidth: number,
  clipLeft: number,
  viewLeft: number,
  viewWidth: number,
  barWidth: number
) {
  const start = Math.max(0, Math.floor((viewLeft - clipLeft - 64) / barWidth) * barWidth);
  const end = Math.min(
    clipWidth,
    Math.ceil((viewLeft + viewWidth - clipLeft + 64) / barWidth) * barWidth
  );
  const width = Math.max(0, end - start);
  return { left: start, width, bars: Math.ceil(width / barWidth) };
}

export function sampleWaveform(
  peaks: Uint8Array,
  duration: number,
  sourceStart: number,
  sourceEnd: number,
  bars: number
) {
  const result = new Uint8Array(bars);
  if (duration <= 0) return result;
  const scale = peaks.length / duration;
  for (let i = 0; i < bars; i++) {
    const from = sourceStart + ((sourceEnd - sourceStart) * i) / bars;
    const to = sourceStart + ((sourceEnd - sourceStart) * (i + 1)) / bars;
    if (to <= 0 || from >= duration) continue;
    const first = Math.max(0, Math.floor(from * scale));
    const last = Math.min(peaks.length, Math.max(first + 1, Math.ceil(to * scale)));
    let peak = 0;
    for (let j = first; j < last; j++) peak = Math.max(peak, peaks[j]);
    result[i] = peak;
  }
  return result;
}

export function waveformPath(peaks: Uint8Array, width: number): string {
  const path: string[] = [];
  for (let i = 0; i < peaks.length; i++) {
    const x = (((i + 0.5) * width) / peaks.length).toFixed(2);
    const h = Math.max(0.5, (peaks[i] / 255) * 18.4);
    path.push(`M${x},${(20 - h).toFixed(1)}v${(2 * h).toFixed(1)}`);
  }
  return path.join(' ');
}
