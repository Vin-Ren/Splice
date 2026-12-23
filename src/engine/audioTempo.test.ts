import { describe, expect, it } from 'vitest';
import { stretchAudio } from './audioTempo.js';

function tone(hz: number, sampleRate: number, duration = 2) {
  return Float32Array.from({ length: Math.round(sampleRate * duration) }, (_, i) =>
    Math.sin((2 * Math.PI * hz * i) / sampleRate)
  );
}

function pitch(samples: Float32Array, sampleRate: number) {
  const start = Math.floor(samples.length * 0.2);
  const end = Math.floor(samples.length * 0.8);
  let crossings = 0;
  for (let i = start; i < end; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) crossings++;
  }
  return (crossings * sampleRate) / (end - start);
}

describe('pitch-preserving audio tempo', () => {
  for (const speed of [0.5, 1, 1.313333, 2, 4]) {
    for (const pitchSemitones of [-12, 7, 12]) {
      it(`applies deliberate ${pitchSemitones} semitone pitch at ${speed}× without changing duration`, () => {
        const [output] = stretchAudio([tone(440, 48000)], 48000, speed, pitchSemitones);
        expect(output).toHaveLength(Math.round(96000 / speed));
        expect(Math.abs(pitch(output, 48000) - 440 * 2 ** (pitchSemitones / 12))).toBeLessThan(8);
      });
    }
  }
  it.each([NaN, Infinity, -13, 13])('rejects invalid pitch %s', (pitchSemitones) => {
    expect(() => stretchAudio([new Float32Array(480)], 48000, 2, pitchSemitones)).toThrow(
      'Pitch must'
    );
  });
  for (const sampleRate of [44100, 48000]) {
    for (const speed of [0.1, 0.5, 1, 1.313333, 2, 4]) {
      it(`preserves duration, pitch and stereo at ${speed}× / ${sampleRate}Hz`, () => {
        const input = [tone(440, sampleRate), tone(660, sampleRate)];
        const snapshot = input[0].slice();
        const output = stretchAudio(input, sampleRate, speed);
        expect(output).toHaveLength(2);
        expect(output[0]).toHaveLength(Math.round(input[0].length / speed));
        expect(output[1]).toHaveLength(output[0].length);
        expect(Math.abs(pitch(output[0], sampleRate) - 440)).toBeLessThan(8);
        expect(Math.abs(pitch(output[1], sampleRate) - 660)).toBeLessThan(8);
        expect(input[0]).toEqual(snapshot);
        // The old scheduler lost the latter half at 2× and 75% at 4×.
        const tail = output[0].subarray(Math.floor(output[0].length * 0.8));
        const rms = Math.sqrt(tail.reduce((sum, value) => sum + value * value, 0) / tail.length);
        expect(rms).toBeGreaterThan(0.3);
      }, 30000);
    }
  }

  for (const sampleRate of [44100, 48000]) {
    for (const speed of [0.1, 0.2]) {
      it(`does not chop a smooth sound into repeated pulses at ${speed}× / ${sampleRate}Hz`, () => {
        // A constant sine hides WSOLA's repeated dry grains. This voiced pulse has
        // one smooth envelope, which must remain connected when stretched.
        const source = Float32Array.from({ length: sampleRate * 2 }, (_, i) => {
          const t = i / sampleRate;
          const envelope = Math.exp(-0.5 * ((t - 0.7) / 0.025) ** 2);
          return 0.5 * envelope * Math.sin(2 * Math.PI * 220 * t);
        });
        const [output] = stretchAudio([source], sampleRate, speed);
        expect(output).toHaveLength(Math.round(source.length / speed));
        const block = Math.round(sampleRate * 0.01);
        const levels: number[] = [];
        for (let start = 0; start + block <= output.length; start += block) {
          let energy = 0;
          for (let i = start; i < start + block; i++) energy += output[i] ** 2;
          levels.push(Math.sqrt(energy / block));
        }
        const peak = Math.max(...levels);
        expect(peak).toBeGreaterThan(0.2);
        const audible = levels.map((level) => level > peak * 0.15);
        const first = audible.indexOf(true);
        const last = audible.lastIndexOf(true);
        let gap = 0;
        let longestGap = 0;
        for (let i = first; i <= last; i++) {
          gap = audible[i] ? 0 : gap + 1;
          longestGap = Math.max(longestGap, gap);
        }
        expect((longestGap * block) / sampleRate).toBeLessThanOrEqual(0.011);
      }, 30000);
    }
  }

  it('preserves mono channel count', () => {
    const output = stretchAudio([tone(440, 48000)], 48000, 2);
    expect(output).toHaveLength(1);
    expect(Math.abs(pitch(output[0], 48000) - 440)).toBeLessThan(4);
  });

  it.each([1.1, 1.5, 2, 4])('preserves low bass pitch at %s×', (speed) => {
    const [output] = stretchAudio([tone(60, 48000)], 48000, speed);
    expect(Math.abs(pitch(output, 48000) - 60)).toBeLessThan(3);
  });

  it.each([1.5, 2, 3, 4])('retains short voiced sounds at %s×', (speed) => {
    const sampleRate = 48000;
    const period = 0.17;
    const source = Float32Array.from({ length: sampleRate * 4 }, (_, i) => {
      const t = i / sampleRate;
      const envelope = Math.exp(-0.5 * (((t % period) - 0.08) / 0.018) ** 2);
      return (
        0.6 * envelope * (Math.sin(2 * Math.PI * 180 * t) + 0.3 * Math.sin(2 * Math.PI * 420 * t))
      );
    });
    const [output] = stretchAudio([source], sampleRate, speed);
    expect(output).toHaveLength(Math.round(source.length / speed));
    const block = Math.round((period * sampleRate) / speed);
    for (let start = 0; start + block <= output.length; start += block) {
      const peak = output
        .subarray(start, start + block)
        .reduce((max, value) => Math.max(max, Math.abs(value)), 0);
      expect(peak).toBeGreaterThan(0.3);
    }
  });

  it('flushes very short regions instead of returning silence', () => {
    const output = stretchAudio([tone(440, 48000, 0.02)], 48000, 2);
    expect(output[0]).toHaveLength(480);
    expect(output[0].some((v) => Math.abs(v) > 0.1)).toBe(true);
  });

  it.each([3000, 384000])('handles valid unusual sample rate %s', (sampleRate) => {
    const [output] = stretchAudio([tone(220, sampleRate, 0.1)], sampleRate, 2);
    expect(output).toHaveLength(Math.round(sampleRate * 0.05));
    expect(output.every(Number.isFinite)).toBe(true);
  });

  it('does not turn silence into noise', () => {
    const [output] = stretchAudio([new Float32Array(48000)], 48000, 1.313333);
    expect(output.every((v) => v === 0)).toBe(true);
  });

  it.each([0, -1, NaN, Infinity])('rejects invalid speed %s', (speed) => {
    expect(() => stretchAudio([tone(440, 48000)], 48000, speed)).toThrow('Invalid audio speed');
  });

  it.each([0, NaN, Infinity, 1000000])('rejects invalid sample rate %s', (sampleRate) => {
    expect(() => stretchAudio([new Float32Array(16)], sampleRate, 2)).toThrow('sample rate');
  });

  it('rejects excessive output allocation before creating it', () => {
    expect(() => stretchAudio([new Float32Array(48000)], 48000, 1e-10)).toThrow('too large');
  });

  it('handles the combined slowest clip/shuttle rate and one-sample regions', () => {
    const slow = stretchAudio([tone(440, 8000, 0.1)], 8000, 0.1 * 0.25);
    expect(slow[0]).toHaveLength(32000);
    expect(slow[0].every(Number.isFinite)).toBe(true);
    const tiny = stretchAudio([new Float32Array([1])], 48000, 16);
    expect(tiny[0]).toHaveLength(1);
    expect(tiny[0][0]).toBeGreaterThan(0);
  });
});
