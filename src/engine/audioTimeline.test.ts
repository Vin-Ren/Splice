import { describe, expect, it } from 'vitest';
import { audibleClips, type AudioTiming } from './audioTimeline.js';

const clip = (overrides: Partial<AudioTiming> = {}): AudioTiming => ({
  trackStart: 0,
  in: 0,
  out: 4,
  speed: 2,
  gain: 1,
  muted: false,
  ...overrides
});

describe('audible timeline windows', () => {
  it('excludes clips ending at the playhead or beginning at the export end', () => {
    const ended = clip();
    const later = clip({ trackStart: 4 });
    const current = clip({ trackStart: 1 });
    expect(audibleClips([ended, later, current], 2, 4)).toEqual([current]);
  });
  it('includes partially visible clips and excludes clips wholly before zero', () => {
    const visible = clip({ trackStart: -1 });
    expect(audibleClips([visible, clip({ trackStart: -2 })], 0, 1)).toEqual([visible]);
  });
  it('ignores muted, zero-gain and empty clips', () => {
    expect(
      audibleClips([
        clip({ muted: true, speed: NaN }),
        clip({ gain: 0 }),
        clip({ out: 0 }),
        clip({ out: -1 })
      ])
    ).toEqual([]);
  });
  it.each([
    { speed: NaN },
    { speed: 0 },
    { speed: Infinity },
    { trackStart: NaN },
    { in: -1 },
    { in: Infinity },
    { out: NaN },
    { gain: -1 },
    { gain: Infinity }
  ])('reports invalid audio metadata: %j', (overrides) => {
    expect(() => audibleClips([clip(overrides)])).toThrow('invalid audio');
  });
});
