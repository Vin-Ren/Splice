import { describe, it, expect } from 'vitest';
import { trimToExportRange } from './exportRange.js';
const clip = { trackStart: 2, in: 3, out: 19, speed: 2, gain: 0.5, pitchSemitones: -3 };
describe('selected-range export', () => {
  it('trims both source boundaries at clip speed and rebases to zero', () => {
    expect(trimToExportRange([clip], { start: 4, end: 7 })).toEqual([
      { ...clip, trackStart: 0, in: 7, out: 13 }
    ]);
    expect(clip).toEqual({
      trackStart: 2,
      in: 3,
      out: 19,
      speed: 2,
      gain: 0.5,
      pitchSemitones: -3
    });
  });
  it('preserves leading gaps and removes clips touching only a boundary', () => {
    const clips = [
      { ...clip, trackStart: 0, in: 0, out: 2, speed: 1 },
      { ...clip, trackStart: 5 },
      { ...clip, trackStart: 8 }
    ];
    expect(trimToExportRange(clips, { start: 2, end: 8 })).toEqual([
      { ...clip, trackStart: 3, out: 9 }
    ]);
  });
  it('handles slowed clips, overlapping tracks and image durations', () => {
    const slow = { ...clip, trackStart: 0, in: 1, out: 4, speed: 0.5 };
    const image = { ...clip, kind: 'image', trackStart: 3, in: 0, out: 10, speed: 1 };
    const result = trimToExportRange([slow, image], { start: 2, end: 5 });
    expect(result[0]).toMatchObject({ trackStart: 0, in: 2, out: 3.5, speed: 0.5 });
    expect(result[1]).toMatchObject({ trackStart: 1, in: 0, out: 2, kind: 'image' });
  });
  it('preserves the selected duration when there is trailing empty space', () => {
    expect(
      trimToExportRange([{ ...clip, trackStart: 0, in: 0, out: 1, speed: 1 }], { start: 0, end: 3 })
    ).toEqual([{ ...clip, trackStart: 0, in: 0, out: 1, speed: 1 }]);
    expect(trimToExportRange([clip], { start: 20, end: 30 })).toEqual([]);
  });
  it.each([
    { start: -1, end: 2 },
    { start: 2, end: 2 },
    { start: 3, end: 2 },
    { start: NaN, end: 2 },
    { start: 0, end: Infinity }
  ])('rejects invalid ranges %s', (range) => {
    expect(() => trimToExportRange([clip], range)).toThrow('Invalid export range');
  });
});
