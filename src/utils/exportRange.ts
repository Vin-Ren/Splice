interface TimedClip {
  trackStart: number;
  in: number;
  out: number;
  speed: number;
}

/** Trim source points and rebase timeline positions without changing the project. */
export function trimToExportRange<T extends TimedClip>(
  clips: T[],
  range: { start: number; end: number }
): T[] {
  if (
    !Number.isFinite(range.start) ||
    !Number.isFinite(range.end) ||
    range.start < 0 ||
    range.end <= range.start
  )
    throw new Error('Invalid export range');
  return clips.flatMap((clip) => {
    const from = Math.max(range.start, clip.trackStart);
    const to = Math.min(range.end, clip.trackStart + (clip.out - clip.in) / clip.speed);
    if (to <= from) return [];
    return [
      {
        ...clip,
        trackStart: from - range.start,
        in: clip.in + (from - clip.trackStart) * clip.speed,
        out: Math.min(clip.out, clip.in + (to - clip.trackStart) * clip.speed)
      }
    ];
  });
}
