import type { MediaTransform } from './mediaTransform.js';

export type ResizeAxis = 'corner' | 'x' | 'y';
export interface Point {
  x: number;
  y: number;
}

/** Add a wrapped pointer angle delta to an unwrapped rotation accumulator. */
export function accumulateRotation(previous: number, current: number, accumulated: number): number {
  let delta = current - previous;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  return accumulated + delta;
}

function rotate(point: Point, radians: number): Point {
  const c = Math.cos(radians),
    s = Math.sin(radians);
  return { x: c * point.x - s * point.y, y: s * point.x + c * point.y };
}

/** Resize around the opposite point, preserving the grabbed-handle offset and center pivot. */
export function solveResizeTransform(args: {
  initial: MediaTransform;
  pointer: Point;
  grabOffset: Point;
  fixed: Point;
  opposite: Point;
  vector: Point;
  axis: ResizeAxis;
  projectWidth?: number;
  projectHeight?: number;
}): MediaTransform {
  const {
    initial,
    pointer,
    grabOffset,
    fixed,
    opposite,
    vector,
    axis,
    projectWidth = 1000,
    projectHeight = 1000
  } = args;
  if (
    ![projectWidth, projectHeight, initial.scaleX, initial.scaleY, initial.rotation].every(
      Number.isFinite
    ) ||
    projectWidth <= 0 ||
    projectHeight <= 0 ||
    initial.scaleX <= 0 ||
    initial.scaleY <= 0 ||
    ![pointer, grabOffset, fixed, opposite, vector].every((point) =>
      [point.x, point.y].every(Number.isFinite)
    )
  )
    return { ...initial };
  const angle = (-initial.rotation * Math.PI) / 180;
  const handle = { x: pointer.x - grabOffset.x, y: pointer.y - grabOffset.y };
  const d = rotate({ x: handle.x - fixed.x, y: handle.y - fixed.y }, angle);
  const denom = vector.x ** 2 + vector.y ** 2;
  if (
    !Number.isFinite(denom) ||
    denom <= Number.EPSILON ||
    (axis === 'x' && Math.abs(vector.x) <= Number.EPSILON) ||
    (axis === 'y' && Math.abs(vector.y) <= Number.EPSILON)
  )
    return { ...initial };
  const rawCorner = (d.x * vector.x + d.y * vector.y) / denom;
  const minCorner = Math.max(0.01 / initial.scaleX, 0.01 / initial.scaleY);
  const maxCorner = Math.min(100 / initial.scaleX, 100 / initial.scaleY);
  const corner = Math.max(minCorner, Math.min(maxCorner, rawCorner));
  const kx = Math.max(
    0.01 / initial.scaleX,
    Math.min(100 / initial.scaleX, axis === 'corner' ? corner : axis === 'x' ? d.x / vector.x : 1)
  );
  const ky = Math.max(
    0.01 / initial.scaleY,
    Math.min(100 / initial.scaleY, axis === 'corner' ? corner : axis === 'y' ? d.y / vector.y : 1)
  );
  const shift = rotate(
    { x: -opposite.x * kx, y: -opposite.y * ky },
    (initial.rotation * Math.PI) / 180
  );
  return {
    ...initial,
    x: (fixed.x + shift.x) / projectWidth,
    y: (fixed.y + shift.y) / projectHeight,
    scaleX: initial.scaleX * kx,
    scaleY: initial.scaleY * ky
  };
}
