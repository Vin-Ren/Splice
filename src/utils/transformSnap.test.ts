import { describe, expect, it } from 'vitest';
import { IDENTITY_TRANSFORM } from './mediaTransform.js';
import { snapResizeTransform } from './transformSnap.js';

const initial = { ...IDENTITY_TRANSFORM };
const base = {
  initial,
  fixed: { x: 300, y: 400 },
  opposite: { x: -200, y: -100 },
  axis: 'corner' as const,
  fitWidth: 400,
  fitHeight: 200,
  width: 1000,
  height: 1000,
  previousX: null,
  previousY: null
};
const resized = (k: number) => ({
  ...initial,
  x: (300 + 200 * k) / 1000,
  y: (400 + 100 * k) / 1000,
  scaleX: k,
  scaleY: k
});

describe('resize snapping', () => {
  it('snaps a corner to the canvas edge without changing its opposite anchor or aspect ratio', () => {
    const result = snapResizeTransform({ ...base, transform: resized(1.74) });
    expect(result.transform.scaleX).toBeCloseTo(1.75);
    expect(result.transform.scaleY).toBeCloseTo(1.75);
    expect(result.transform.x * 1000 - 200 * result.transform.scaleX).toBeCloseTo(300);
    expect(result.transform.y * 1000 - 100 * result.transform.scaleY).toBeCloseTo(400);
    expect(result.snapX).toEqual({ guide: 1, edge: 'max' });
  });
  it('snaps the moving edge to the center guide', () => {
    const result = snapResizeTransform({ ...base, transform: resized(0.49) });
    expect(result.transform.scaleX).toBeCloseTo(0.5);
    expect(result.snapX).toEqual({ guide: 0.5, edge: 'max' });
  });
  it('retains a snapped edge through 9 pixels, then releases it', () => {
    const previousX = { guide: 1 as const, edge: 'max' as const };
    expect(
      snapResizeTransform({ ...base, previousX, transform: resized(1.73) }).transform.scaleX
    ).toBeCloseTo(1.75);
    expect(
      snapResizeTransform({ ...base, previousX, transform: resized(1.72) }).transform.scaleX
    ).toBeCloseTo(1.72);
  });
  it('keeps independent height unchanged while snapping width', () => {
    const result = snapResizeTransform({
      ...base,
      axis: 'x',
      opposite: { x: -200, y: 0 },
      fixed: { x: 300, y: 500 },
      transform: { ...resized(1.74), scaleY: 1, y: 0.5 }
    });
    expect(result.transform.scaleX).toBeCloseTo(1.75);
    expect(result.transform.scaleY).toBe(1);
    expect(result.transform.y).toBe(0.5);
  });
  it('supports a center anchor for Alt resizing', () => {
    const result = snapResizeTransform({
      ...base,
      opposite: { x: 0, y: 0 },
      fixed: { x: 500, y: 500 },
      transform: { ...initial, scaleX: 2.49, scaleY: 2.49 }
    });
    expect(result.transform.scaleX).toBeCloseTo(2.5);
    expect(result.transform.x).toBe(0.5);
    expect(result.transform.y).toBe(0.5);
  });
  it('snaps rotated bounds without moving the opposite anchor', () => {
    const rotation = (37 * Math.PI) / 180;
    const c = Math.cos(rotation),
      s = Math.sin(rotation);
    const fixed = { x: 300, y: 250 };
    const k = (1000 - fixed.x) / (400 * c);
    const raw = k - 4 / (400 * c);
    const result = snapResizeTransform({
      ...base,
      initial: { ...initial, rotation: 37 },
      fixed,
      transform: {
        ...initial,
        rotation: 37,
        x: (fixed.x + (200 * c - 100 * s) * raw) / 1000,
        y: (fixed.y + (200 * s + 100 * c) * raw) / 1000,
        scaleX: raw,
        scaleY: raw
      }
    });
    const t = result.transform;
    expect(t.x * 1000 - (200 * c - 100 * s) * t.scaleX).toBeCloseTo(fixed.x);
    expect(t.y * 1000 - (200 * s + 100 * c) * t.scaleX).toBeCloseTo(fixed.y);
    expect(result.snapX).toEqual({ guide: 1, edge: 'max' });
  });
});
