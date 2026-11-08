import { describe, expect, it } from 'vitest';
import { IDENTITY_TRANSFORM } from './mediaTransform.js';
import { accumulateRotation, solveResizeTransform } from './transformGesture.js';

function rotate(p: { x: number; y: number }, radians: number) {
  const c = Math.cos(radians),
    s = Math.sin(radians);
  return { x: c * p.x - s * p.y, y: s * p.x + c * p.y };
}

describe('rotated resize solver', () => {
  it.each([0, 30, 90, 179, -45])(
    'preserves the anchored opposite corner at %d degrees',
    (rotation) => {
      const initial = {
        ...IDENTITY_TRANSFORM,
        x: 0.4,
        y: 0.65,
        scaleX: 1.3,
        scaleY: 0.7,
        rotation
      };
      const c = { x: initial.x * 1200, y: initial.y * 800 };
      const h = { x: 100, y: -60 };
      const q = { x: -h.x, y: -h.y };
      const vector = { x: h.x - q.x, y: h.y - q.y };
      const angle = (rotation * Math.PI) / 180;
      const fixedOffset = rotate({ x: q.x * initial.scaleX, y: q.y * initial.scaleY }, angle);
      const fixed = { x: c.x + fixedOffset.x, y: c.y + fixedOffset.y };
      const grabOffset = { x: 9, y: -5 };
      const factor = 1.8;
      const pointerOffset = rotate(
        { x: vector.x * initial.scaleX * factor, y: vector.y * initial.scaleY * factor },
        angle
      );
      const next = solveResizeTransform({
        initial,
        pointer: {
          x: fixed.x + pointerOffset.x + grabOffset.x,
          y: fixed.y + pointerOffset.y + grabOffset.y
        },
        grabOffset,
        fixed,
        opposite: {
          x: q.x * initial.scaleX,
          y: q.y * initial.scaleY
        },
        vector: { x: vector.x * initial.scaleX, y: vector.y * initial.scaleY },
        axis: 'corner',
        projectWidth: 1200,
        projectHeight: 800
      });
      const nextOffset = rotate(
        { x: q.x * initial.scaleX * factor, y: q.y * initial.scaleY * factor },
        angle
      );
      expect(next.x * 1200 + nextOffset.x).toBeCloseTo(fixed.x, 7);
      expect(next.y * 800 + nextOffset.y).toBeCloseTo(fixed.y, 7);
      expect(next.scaleX).toBeCloseTo(initial.scaleX * factor, 7);
      expect(next.scaleY).toBeCloseTo(initial.scaleY * factor, 7);
    }
  );

  it('keeps the opposite corner fixed through uniform scaling at arbitrary rotation', () => {
    const initial = {
      ...IDENTITY_TRANSFORM,
      x: 0.43,
      y: 0.61,
      scaleX: 1.2,
      scaleY: 0.8,
      rotation: 37
    };
    const c = { x: initial.x * 1000, y: initial.y * 1000 };
    const h = { x: 120, y: -80 },
      q = { x: -h.x, y: -h.y },
      v = { x: h.x - q.x, y: h.y - q.y };
    const angle = (initial.rotation * Math.PI) / 180;
    const scaledQ = { x: q.x * initial.scaleX, y: q.y * initial.scaleY };
    const scaledVector = { x: v.x * initial.scaleX, y: v.y * initial.scaleY };
    const fixedRot = rotate(scaledQ, angle);
    const fixed = { x: c.x + fixedRot.x, y: c.y + fixedRot.y };
    const grabOffset = { x: 6, y: -4 };
    const k = 1.7;
    const moved = rotate({ x: scaledVector.x * k, y: scaledVector.y * k }, angle);
    const pointer = { x: fixed.x + moved.x + grabOffset.x, y: fixed.y + moved.y + grabOffset.y };
    const next = solveResizeTransform({
      initial,
      pointer,
      grabOffset,
      fixed,
      opposite: scaledQ,
      vector: scaledVector,
      axis: 'corner'
    });
    const nextOpposite = rotate({ x: scaledQ.x * k, y: scaledQ.y * k }, angle);
    expect(next.x * 1000 + nextOpposite.x).toBeCloseTo(fixed.x, 8);
    expect(next.y * 1000 + nextOpposite.y).toBeCloseTo(fixed.y, 8);
    expect(next.scaleX).toBeCloseTo(initial.scaleX * k, 8);
    expect(next.scaleY).toBeCloseTo(initial.scaleY * k, 8);
  });

  it('changes only the requested dimension for side handles', () => {
    const initial = { ...IDENTITY_TRANSFORM, x: 0.5, y: 0.5, scaleX: 1, scaleY: 1, rotation: 90 };
    const c = { x: 500, y: 500 },
      q = { x: -100, y: 0 },
      v = { x: 200, y: 0 };
    const angle = Math.PI / 2,
      fixedRot = rotate(q, angle);
    const fixed = { x: c.x + fixedRot.x, y: c.y + fixedRot.y };
    const grabOffset = { x: 0, y: 0 },
      k = 1.4,
      moved = rotate({ x: v.x * k, y: 0 }, angle);
    const next = solveResizeTransform({
      initial,
      pointer: { x: fixed.x + moved.x, y: fixed.y + moved.y },
      grabOffset,
      fixed,
      opposite: q,
      vector: v,
      axis: 'x'
    });
    const nextOpposite = rotate({ x: q.x * k, y: 0 }, angle);
    expect(next.x * 1000 + nextOpposite.x).toBeCloseTo(fixed.x, 8);
    expect(next.y * 1000 + nextOpposite.y).toBeCloseTo(fixed.y, 8);
    expect(next.scaleX).toBeCloseTo(k, 8);
    expect(next.scaleY).toBe(1);
  });

  it('resizes the vertical side at an angle while fixing its opposite endpoint', () => {
    const initial = {
      ...IDENTITY_TRANSFORM,
      x: 0.55,
      y: 0.4,
      scaleX: 1.4,
      scaleY: 0.8,
      rotation: -35
    };
    const center = { x: initial.x * 1000, y: initial.y * 800 };
    const q = { x: 0, y: -100 * initial.scaleY };
    const vector = { x: 0, y: 200 * initial.scaleY };
    const angle = (initial.rotation * Math.PI) / 180;
    const fixedOffset = rotate(q, angle);
    const fixed = { x: center.x + fixedOffset.x, y: center.y + fixedOffset.y };
    const grabOffset = { x: 3, y: 5 };
    const factor = 1.65;
    const pointerOffset = rotate({ x: 0, y: vector.y * factor }, angle);
    const next = solveResizeTransform({
      initial,
      pointer: {
        x: fixed.x + pointerOffset.x + grabOffset.x,
        y: fixed.y + pointerOffset.y + grabOffset.y
      },
      grabOffset,
      fixed,
      opposite: q,
      vector,
      axis: 'y',
      projectWidth: 1000,
      projectHeight: 800
    });
    const nextOffset = rotate({ x: 0, y: q.y * factor }, angle);
    expect(next.x * 1000 + nextOffset.x).toBeCloseTo(fixed.x, 8);
    expect(next.y * 800 + nextOffset.y).toBeCloseTo(fixed.y, 8);
    expect(next.scaleX).toBe(initial.scaleX);
    expect(next.scaleY).toBeCloseTo(initial.scaleY * factor, 8);
  });

  it('supports center-based scaling without moving the pivot', () => {
    const initial = {
      ...IDENTITY_TRANSFORM,
      x: 0.33,
      y: 0.72,
      scaleX: 1.2,
      scaleY: 0.75,
      rotation: 28
    };
    const center = { x: initial.x * 900, y: initial.y * 700 };
    const vector = { x: 120 * initial.scaleX, y: -80 * initial.scaleY };
    const factor = 1.4;
    const offset = rotate(
      { x: vector.x * factor, y: vector.y * factor },
      (initial.rotation * Math.PI) / 180
    );
    const next = solveResizeTransform({
      initial,
      pointer: { x: center.x + offset.x, y: center.y + offset.y },
      grabOffset: { x: 0, y: 0 },
      fixed: center,
      opposite: { x: 0, y: 0 },
      vector,
      axis: 'corner',
      projectWidth: 900,
      projectHeight: 700
    });
    expect(next.x).toBe(initial.x);
    expect(next.y).toBe(initial.y);
    expect(next.scaleX).toBeCloseTo(initial.scaleX * factor, 8);
    expect(next.scaleY).toBeCloseTo(initial.scaleY * factor, 8);
  });

  it('maps resized centers back through a non-square project surface', () => {
    const initial = { ...IDENTITY_TRANSFORM, x: 0.3, y: 0.7 };
    const opposite = { x: -100, y: 50 };
    const fixed = { x: 0.3 * 1200 - 100, y: 0.7 * 600 + 50 };
    const vector = { x: 200, y: -100 };
    const next = solveResizeTransform({
      initial,
      pointer: { x: fixed.x + vector.x * 2, y: fixed.y + vector.y * 2 },
      grabOffset: { x: 0, y: 0 },
      fixed,
      opposite,
      vector,
      axis: 'corner',
      projectWidth: 1200,
      projectHeight: 600
    });
    expect(next.scaleX).toBeCloseTo(2);
    expect(next.scaleY).toBeCloseTo(2);
    expect(next.x).toBeCloseTo(460 / 1200);
    expect(next.y).toBeCloseTo(370 / 600);
  });

  it('clamps corner scaling against absolute scale bounds for very large and tiny starts', () => {
    const opposite = { x: -100, y: -100 };
    const vector = { x: 200, y: 200 };
    const fixed = { x: 400, y: 400 };
    const solve = (scale: number, factor: number) =>
      solveResizeTransform({
        initial: { ...IDENTITY_TRANSFORM, x: 0.5, y: 0.5, scaleX: scale, scaleY: scale },
        pointer: { x: fixed.x + vector.x * factor, y: fixed.y + vector.y * factor },
        grabOffset: { x: 0, y: 0 },
        fixed,
        opposite,
        vector,
        axis: 'corner'
      });

    expect(solve(100, 0.001).scaleX).toBeCloseTo(0.1);
    expect(solve(100, 0.001).scaleY).toBeCloseTo(0.1);
    expect(solve(0.01, 1000).scaleX).toBeCloseTo(10);
    expect(solve(0.01, 1000).scaleY).toBeCloseTo(10);
  });

  it('returns the starting transform for degenerate resize geometry', () => {
    const initial = { ...IDENTITY_TRANSFORM, x: 0.3, y: 0.7, rotation: 25 };
    expect(
      solveResizeTransform({
        initial,
        pointer: { x: 20, y: 30 },
        grabOffset: { x: 0, y: 0 },
        fixed: { x: 10, y: 10 },
        opposite: { x: 0, y: 0 },
        vector: { x: 0, y: 0 },
        axis: 'corner'
      })
    ).toEqual(initial);
    expect(
      solveResizeTransform({
        initial,
        pointer: { x: Infinity, y: 30 },
        grabOffset: { x: 0, y: 0 },
        fixed: { x: 10, y: 10 },
        opposite: { x: -10, y: 0 },
        vector: { x: 20, y: 0 },
        axis: 'x'
      })
    ).toEqual(initial);
  });
});

describe('rotation tracking', () => {
  it('unwraps angle crossings and accumulates full turns', () => {
    const degrees = (v: number) => (v * Math.PI) / 180;
    expect(accumulateRotation(degrees(179), degrees(-179), 0)).toBeCloseTo(degrees(2), 10);
    let total = 0;
    let previous = 0;
    for (let i = 1; i <= 32; i++) {
      const current = (i / 32) * Math.PI * 2;
      total = accumulateRotation(previous, current, total);
      previous = current;
    }
    expect(total).toBeCloseTo(Math.PI * 2, 10);
  });
});
