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
