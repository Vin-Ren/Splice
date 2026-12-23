import { describe, expect, it } from 'vitest';
import { sampleWaveform, waveformPath, waveformWindow } from './waveform.js';

describe('timeline waveform', () => {
  it('keeps the true maximum when a display bar spans multiple peaks', () => {
    const peaks = new Uint8Array([255, 16, 0, 128, 64, 1]);
    expect([...sampleWaveform(peaks, 6, 0, 6, 2)]).toEqual([255, 128]);
    expect([...sampleWaveform(peaks, 6, 1, 5, 4)]).toEqual([16, 0, 128, 64]);
    expect([...sampleWaveform(peaks, 6, 5, 8, 3)]).toEqual([1, 0, 0]);
  });

  it('keeps pixel density on long zoomed clips while staying bounded by the visible window', () => {
    const fit = waveformWindow(400, 0, 0, 1000, 1);
    const zoomed = waveformWindow(32000, 0, 10000, 1000, 1);
    expect(fit.bars).toBe(400);
    expect(zoomed).toEqual({ left: 9936, width: 1128, bars: 1128 });
    expect(waveformPath(new Uint8Array(zoomed.bars), zoomed.width).split('M')).toHaveLength(1129);
    expect(waveformWindow(32000, 0, 10000, 1000, 2).bars).toBe(564);
    expect(waveformWindow(400, 0, 1000, 1000, 1).bars).toBe(0);
  });
});
