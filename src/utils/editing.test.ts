import { describe, it, expect } from 'vitest';
import { canSplit, resolveCut, resolveTrim, fitZoom, rulerInterval } from './editing.js';
import type { Clip, Asset } from './helpers.js';
const c = {
  id: 'c',
  sourceId: 'a',
  trackId: 't',
  trackStart: 2,
  in: 2,
  out: 12,
  speed: 2,
  gain: 1
} as Clip;
const asset = { id: 'a', kind: 'video', duration: 20 } as Asset;
describe('editing rules', () => {
  it('enforces minimum split pieces with numerical tolerance', () => {
    expect(canSplit(c, 2.1)).toBe(true);
    expect(canSplit(c, 2.09)).toBe(false);
    expect(canSplit(c, 6.9)).toBe(true);
    expect(canSplit(c, 6.91)).toBe(false);
    expect(canSplit(c, NaN)).toBe(false);
  });
  it.each([2, 40, 320])('uses a screen-space snap radius at zoom %s', (zoom) => {
    expect(resolveCut(c, 4 + 5 / zoom, 4, zoom).snapped).toBe(true);
    expect(resolveCut(c, 4 + 11 / zoom, 4, zoom).snapped).toBe(false);
    expect(resolveCut(c, 4 + 5 / zoom, 4, zoom, true).snapped).toBe(false);
    expect(resolveCut(c, 4, 2, zoom).snapped).toBe(false);
  });
  it('converts left trim into source time and pins the right edge', () => {
    const r = resolveTrim(c, asset, [], 'l', 3)!;
    expect(r.clip.in).toBe(4);
    expect(r.clip.out).toBe(12);
    expect(r.clip.trackStart).toBe(3);
  });
  it('bounds video at its source and neighbors', () => {
    expect(resolveTrim(c, asset, [], 'l', -5)!.value).toBe(1);
    expect(resolveTrim(c, asset, [], 'r', 50)!.value).toBe(11);
    expect(resolveTrim(c, asset, [{ ...c, id: 'neighbor', trackStart: 8 }], 'r', 50)!.value).toBe(
      8
    );
  });
  it('filters impossible snap targets and chooses the first on a tie', () => {
    expect(resolveTrim(c, asset, [], 'r', 11, [12], 1, false)!.snap).toBe(null);
    expect(resolveTrim(c, asset, [], 'r', 5, [4.9, 5.1], 40, false)!.snap).toBe(4.9);
  });
  it('extends images without a media tail limit', () => {
    expect(resolveTrim(c, { ...asset, kind: 'image' }, [], 'r', 100)!.value).toBe(100);
    expect(resolveTrim(c, { ...asset, kind: 'image' }, [], 'l', 1)!.clip.in).toBe(c.in);
  });
  it('fits long and narrow timelines with padding', () => {
    for (const duration of [30, 1800, 36000])
      for (const width of [50, 292, 1200])
        expect(fitZoom(width, duration) * duration + 28).toBeLessThanOrEqual(width + 1e-8);
    expect(fitZoom(1000, 0)).toBe(320);
  });
});

it('keeps ruler spacing readable at extreme zoom levels', () => {
  for (const zoom of [0.00001, 0.001, 0.01, 1, 40, 320])
    expect(rulerInterval(zoom) * zoom).toBeGreaterThanOrEqual(84 - 1e-8);
});
