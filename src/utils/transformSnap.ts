export type SnapGuide = 0 | 0.5 | 1;
export interface SnapResult {
  value: number;
  guide: SnapGuide | null;
}
export interface SnapAlignment {
  guide: SnapGuide;
  edge: 'min' | 'center' | 'max';
}
export interface BoundsSnapResult {
  value: number;
  alignment: SnapAlignment | null;
}

/** Snap an axis-aligned transformed bound or center to the project edge/center guides. */
export function snapBoundsNormalized(
  center: number,
  halfExtent: number,
  viewportPixels: number,
  previous: SnapAlignment | null
): BoundsSnapResult {
  const px = Math.max(1, viewportPixels);
  const aligns: SnapAlignment[] = [0, 0.5, 1].flatMap((guide) =>
    (['center', 'min', 'max'] as const).map((edge) => ({ guide: guide as SnapGuide, edge }))
  );
  const alignedCenter = (a: SnapAlignment) =>
    a.guide + (a.edge === 'min' ? halfExtent : a.edge === 'max' ? -halfExtent : 0);
  if (previous && Math.abs(center - alignedCenter(previous)) * px <= 9 + 1e-6)
    return { value: alignedCenter(previous), alignment: previous };
  let best: SnapAlignment | null = null;
  let distance = 6 / px;
  for (const alignment of aligns) {
    const d = Math.abs(center - alignedCenter(alignment));
    if (d <= distance || (d === distance && alignment.edge === 'center')) {
      best = alignment;
      distance = d;
    }
  }
  return best
    ? { value: alignedCenter(best), alignment: best }
    : { value: center, alignment: null };
}

/** Snap a normalized center to project edges/center with 6px engage, 9px release hysteresis. */
export function snapNormalized(
  value: number,
  viewportPixels: number,
  previous: SnapGuide | null
): SnapResult {
  const px = Math.max(1, viewportPixels);
  if (previous !== null && Math.abs(value - previous) * px <= 9 + 1e-6)
    return { value: previous, guide: previous };
  let best: SnapGuide | null = null;
  let distance = 6 / px;
  for (const candidate of [0, 0.5, 1] as const) {
    const d = Math.abs(value - candidate);
    if (d <= distance || (d === distance && candidate === previous)) {
      best = candidate;
      distance = d;
    }
  }
  return best === null ? { value, guide: null } : { value: best, guide: best };
}

import type { MediaTransform } from './mediaTransform.js';
import type { Point, ResizeAxis } from './transformGesture.js';

/** Snap a resize's changing bounds while keeping its opposite anchor and aspect ratio fixed. */
export function snapResizeTransform(args: {
  transform: MediaTransform;
  initial: MediaTransform;
  fixed: Point;
  opposite: Point;
  axis: ResizeAxis;
  fitWidth: number;
  fitHeight: number;
  width: number;
  height: number;
  previousX: SnapAlignment | null;
  previousY: SnapAlignment | null;
}): { transform: MediaTransform; snapX: SnapAlignment | null; snapY: SnapAlignment | null } {
  const { initial, fixed, opposite, axis, fitWidth, fitHeight, width, height } = args;
  const radians = (initial.rotation * Math.PI) / 180;
  const c = Math.cos(radians),
    s = Math.sin(radians);
  const at = (k: number): MediaTransform => {
    const kx = axis === 'y' ? 1 : k;
    const ky = axis === 'x' ? 1 : k;
    return {
      ...initial,
      x: (fixed.x - (opposite.x * kx * c - opposite.y * ky * s)) / width,
      y: (fixed.y - (opposite.x * kx * s + opposite.y * ky * c)) / height,
      scaleX: initial.scaleX * kx,
      scaleY: initial.scaleY * ky
    };
  };
  const bounds = (t: MediaTransform, dimension: 'x' | 'y', edge: SnapAlignment['edge']) => {
    const half =
      dimension === 'x'
        ? (Math.abs(c) * fitWidth * t.scaleX + Math.abs(s) * fitHeight * t.scaleY) / 2
        : (Math.abs(s) * fitWidth * t.scaleX + Math.abs(c) * fitHeight * t.scaleY) / 2;
    return (
      t[dimension] * (dimension === 'x' ? width : height) +
      (edge === 'min' ? -half : edge === 'max' ? half : 0)
    );
  };
  const zero = at(0),
    one = at(1);
  const currentK =
    axis === 'y' ? args.transform.scaleY / initial.scaleY : args.transform.scaleX / initial.scaleX;
  const minK = Math.max(
    axis === 'y' ? 0 : 0.01 / initial.scaleX,
    axis === 'x' ? 0 : 0.01 / initial.scaleY
  );
  const maxK = Math.min(
    axis === 'y' ? Infinity : 100 / initial.scaleX,
    axis === 'x' ? Infinity : 100 / initial.scaleY
  );
  let best: { k: number; distance: number; latched: boolean } | null = null;
  for (const dimension of ['x', 'y'] as const) {
    const size = dimension === 'x' ? width : height;
    const previous = dimension === 'x' ? args.previousX : args.previousY;
    for (const guide of [0, 0.5, 1] as const) {
      for (const edge of ['center', 'min', 'max'] as const) {
        const origin = bounds(zero, dimension, edge);
        const slope = bounds(one, dimension, edge) - origin;
        // Stationary edges already coincide with their anchors; they cannot drive a resize.
        if (Math.abs(slope) < 1e-6) continue;
        const k = (guide * size - origin) / slope;
        if (k < minK || k > maxK) continue;
        const distance = Math.abs((currentK - k) * slope);
        const latched = previous?.guide === guide && previous.edge === edge;
        if (distance > (latched ? 9 : 6) + 1e-6) continue;
        if (
          !best ||
          (latched && !best.latched) ||
          (latched === best.latched && distance < best.distance)
        )
          best = { k, distance, latched };
      }
    }
  }
  if (!best) return { transform: args.transform, snapX: null, snapY: null };
  const transform = at(best.k);
  const alignment = (dimension: 'x' | 'y'): SnapAlignment | null => {
    const size = dimension === 'x' ? width : height;
    for (const guide of [0, 0.5, 1] as const)
      for (const edge of ['center', 'min', 'max'] as const)
        if (
          Math.abs(bounds(one, dimension, edge) - bounds(zero, dimension, edge)) > 1e-6 &&
          Math.abs(bounds(transform, dimension, edge) - guide * size) < 1e-5
        )
          return { guide, edge };
    return null;
  };
  return { transform, snapX: alignment('x'), snapY: alignment('y') };
}
