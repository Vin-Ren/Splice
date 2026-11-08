import { describe, expect, it } from 'vitest';
import { DEFAULT_EXPORT_SETTINGS } from './helpers.js';
import {
  evenDimension,
  evenFloorDimension,
  formatAspectRatio,
  resolveProjectDimensions
} from './projectDimensions.js';

describe('project canvas dimensions', () => {
  const source = { width: 180, height: 320 };

  it('uses source dimensions when both resolution and aspect ratio follow source', () => {
    expect(
      resolveProjectDimensions(
        { ...DEFAULT_EXPORT_SETTINGS, resolution: 'source', aspectRatio: 'source' },
        source
      )
    ).toEqual(source);
  });

  it('rounds odd source dimensions down to the even export canvas size', () => {
    expect(
      resolveProjectDimensions(
        { ...DEFAULT_EXPORT_SETTINGS, resolution: 'source', aspectRatio: 'source' },
        { width: 721, height: 1281 }
      )
    ).toEqual({ width: 720, height: 1280 });
    expect(evenFloorDimension(1)).toBe(2);
    expect(evenFloorDimension(Infinity)).toBe(2);
  });

  it('rounds custom aspect-derived dimensions to the nearest even pixel', () => {
    expect(evenDimension(607.5)).toBe(608);
    expect(evenDimension(NaN)).toBe(2);
    expect(
      resolveProjectDimensions(
        { ...DEFAULT_EXPORT_SETTINGS, resolution: '720p', aspectRatio: '9:16' },
        source
      )
    ).toEqual({ width: 406, height: 720 });
  });

  it('shows common ratios despite even-pixel rounding and handles invalid dimensions', () => {
    expect(formatAspectRatio({ width: 406, height: 720 })).toBe('9:16');
    expect(formatAspectRatio({ width: 1000, height: 600 })).toBe('5:3');
    expect(formatAspectRatio({ width: 0, height: 720 })).toBe('—');
  });

  it('combines a height preset with the selected aspect ratio', () => {
    expect(
      resolveProjectDimensions(
        { ...DEFAULT_EXPORT_SETTINGS, resolution: '1080p', aspectRatio: '16:9' },
        source
      )
    ).toEqual({ width: 1920, height: 1080 });
    expect(
      resolveProjectDimensions(
        { ...DEFAULT_EXPORT_SETTINGS, resolution: '1080p', aspectRatio: '9:16' },
        source
      )
    ).toEqual({ width: 608, height: 1080 });
  });

  it('preserves old explicit custom dimensions and computes custom-size locked ratios', () => {
    expect(
      resolveProjectDimensions(
        {
          ...DEFAULT_EXPORT_SETTINGS,
          resolution: 'custom',
          aspectRatio: 'custom',
          customWidth: 1280,
          customHeight: 720
        },
        source
      )
    ).toEqual({ width: 1280, height: 720 });
    expect(
      resolveProjectDimensions(
        {
          ...DEFAULT_EXPORT_SETTINGS,
          resolution: 'custom',
          aspectRatio: '9:16',
          customHeight: 1080
        },
        source
      )
    ).toEqual({ width: 608, height: 1080 });
  });

  it('falls back to a 16:9 canvas when no media source is available', () => {
    expect(
      resolveProjectDimensions(
        { ...DEFAULT_EXPORT_SETTINGS, resolution: 'source', aspectRatio: 'source' },
        null
      )
    ).toEqual({ width: 1280, height: 720 });
  });
});
