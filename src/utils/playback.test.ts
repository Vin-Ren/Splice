import { describe, it, expect } from 'vitest';
import { wheelVolume } from './playback.js';

describe('adaptive volume wheel', () => {
  it('uses large notches for coarse changes and small gestures for fine changes', () => {
    expect(wheelVolume(100, -100)).toBe(106);
    expect(wheelVolume(100, -1)).toBe(101);
    expect(wheelVolume(100, -100, 0, true)).toBe(101);
  });
  it('uses finer steps at quiet levels and still leaves mute', () => {
    expect(10 - wheelVolume(10, 100)).toBeLessThan(100 - wheelVolume(100, 100));
    expect(wheelVolume(0, -100)).toBe(1);
  });
  it('normalizes wheel modes and caps large trackpad deltas', () => {
    expect(wheelVolume(100, -3, 1)).toBe(wheelVolume(100, -100));
    expect(wheelVolume(100, -1, 2)).toBe(wheelVolume(100, -100));
    expect(wheelVolume(100, -10000)).toBe(wheelVolume(100, -100));
  });
  it('clamps and ignores empty or invalid deltas', () => {
    expect(wheelVolume(199, -100)).toBe(200);
    expect(wheelVolume(1, 100)).toBe(0);
    expect(wheelVolume(100, 0)).toBe(100);
    expect(wheelVolume(100, NaN)).toBe(100);
  });
});
