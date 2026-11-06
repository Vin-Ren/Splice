import { describe, it, expect } from 'vitest';
import { filmstripCells } from './filmstrip.js';
describe('viewport filmstrip', () => {
  it('keeps tiles the same size while zoom samples smaller source intervals', () => {
    const wide = filmstripCells(0, 20, 1, 40, 0, 0, 1000);
    const close = filmstripCells(0, 20, 1, 160, 0, 0, 1000);
    expect(close[0].width).toBe(wide[0].width);
    expect(close[1].time - close[0].time).toBeLessThan(wide[1].time - wide[0].time);
  });
  it('reuses source-anchored sampling levels for nearby zoom values', () => {
    const a = filmstripCells(0, 20, 1, 160, 0, 0, 1000);
    const b = filmstripCells(0, 20, 1, 170, 0, 0, 1000);
    expect(a[0].time).toBe(b[0].time);
    expect(
      a.every(
        (cell) => Math.abs((cell.time - 0.25) / 0.5 - Math.round((cell.time - 0.25) / 0.5)) < 1e-9
      )
    ).toBe(true);
  });
  it('samples the visible, trimmed source at clip speed', () => {
    const cells = filmstripCells(5, 30, 2, 200, 100, 1100, 800);
    expect(cells[0].time).toBeGreaterThan(13);
    expect(cells.every((c) => c.time >= 5 && c.time < 30)).toBe(true);
    expect(cells.length).toBeLessThan(15);
  });
  it('does no work for offscreen clips and bounds very wide viewports', () => {
    expect(filmstripCells(0, 2, 1, 50, 5000, 0, 1000)).toEqual([]);
    expect(filmstripCells(0, 2, 1, 50, 0, 5000, 1000)).toEqual([]);
    expect(filmstripCells(0, 36000, 1, 320, 0, 1000, 16000, 0.5).length).toBeLessThanOrEqual(96);
  });
});
