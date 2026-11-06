import { describe, expect, it } from 'vitest';
import { ripplePlaceClips, clipDur, type Clip } from './helpers.js';

const clip = (id: string, trackStart: number, duration: number, trackId = 'v'): Clip => ({
  id,
  sourceId: id,
  trackStart,
  trackId,
  in: 0,
  out: duration,
  speed: 1,
  gain: 1
});
const positions = (clips: Clip[]) => Object.fromEntries(clips.map((c) => [c.id, c.trackStart]));

describe('ripple insertion', () => {
  const base = [
    clip('left', 0, 4),
    clip('right', 6, 2),
    clip('later', 10, 2),
    clip('other', 6, 4, 'a')
  ];
  it('keeps an oversized insertion in the gap and shifts the right side by the overflow', () => {
    const result = ripplePlaceClips(base, [clip('insert', 4, 3)]);
    expect(positions(result)).toEqual({ left: 0, right: 7, later: 11, other: 6, insert: 4 });
    expect(base[1].trackStart).toBe(6);
  });
  it.each([1, 2])('leaves following clips in place when %s seconds fit in the gap', (duration) => {
    const result = ripplePlaceClips(base, [clip('insert', 4, duration)]);
    expect(positions(result)).toEqual({ left: 0, right: 6, later: 10, other: 6, insert: 4 });
  });
  it('preserves unused space on the left of an insertion', () => {
    expect(positions(ripplePlaceClips(base, [clip('insert', 5, 3)]))).toEqual({
      left: 0,
      right: 8,
      later: 12,
      other: 6,
      insert: 5
    });
  });
  it('inserts before a clip when dropped on its exact leading edge', () => {
    expect(positions(ripplePlaceClips(base, [clip('insert', 6, 1)]))).toEqual({
      left: 0,
      right: 7,
      later: 11,
      other: 6,
      insert: 6
    });
  });
  it('protects a left-hand clip when the pointer is inside it', () => {
    expect(positions(ripplePlaceClips(base, [clip('insert', 3, 3)]))).toEqual({
      left: 0,
      right: 7,
      later: 11,
      other: 6,
      insert: 4
    });
  });
  it('moves existing clips without duplicating them or closing their old gap', () => {
    const existing = [...base, clip('moving', 20, 3)];
    const result = ripplePlaceClips(existing, [{ ...existing.at(-1)!, trackStart: 4 }]);
    expect(result).toHaveLength(existing.length);
    expect(positions(result)).toEqual({ left: 0, right: 7, later: 11, other: 6, moving: 4 });
  });
  it('calculates each drag frame from the original layout rather than accumulating shifts', () => {
    const proposed = clip('moving', 4, 3);
    ripplePlaceClips(base, [proposed]);
    expect(positions(ripplePlaceClips(base, [{ ...proposed, trackStart: 5 }])).right).toBe(8);
    expect(positions(ripplePlaceClips(base, [{ ...proposed, trackStart: 12 }])).right).toBe(6);
  });
  it('preserves a group’s relative positions and its gaps', () => {
    const result = ripplePlaceClips(base, [clip('x', 4, 1), clip('y', 6, 2)]);
    expect(positions(result)).toEqual({ left: 0, right: 8, later: 12, other: 6, x: 4, y: 6 });
  });
  it('uses timeline duration for sped-up clips', () => {
    const proposed = { ...clip('insert', 4, 6), speed: 2, pitchSemitones: 7 };
    const result = ripplePlaceClips(base, [proposed]);
    expect(positions(result).right).toBe(7);
    expect(clipDur(result.find((c) => c.id === 'insert')!)).toBe(3);
    expect(result.find((c) => c.id === 'insert')!.pitchSemitones).toBe(7);
  });
  it('moves between tracks without changing unrelated source-track clips', () => {
    const existing = [...base, clip('moving', 20, 3, 'a')];
    const result = ripplePlaceClips(existing, [
      { ...existing.at(-1)!, trackStart: 4, trackId: 'v' }
    ]);
    expect(positions(result)).toEqual({ left: 0, right: 7, later: 11, other: 6, moving: 4 });
  });
});
