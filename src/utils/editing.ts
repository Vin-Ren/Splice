import {
  MARKER_COLORS,
  clipDur,
  clipInterval,
  snapValue,
  type Clip,
  type Asset,
  type Marker,
  type MarkerColor
} from './helpers.js';
export const MIN_CLIP_DURATION = 0.1;
export const EDIT_EPS = 1e-9;
export { MARKER_COLORS } from './helpers.js';

export function timelineSnapTargets(
  clips: Clip[],
  markers: Marker[],
  playhead?: number,
  excludedIds: string[] = []
) {
  const excluded = new Set(excludedIds);
  const targets = [0, ...(playhead == null ? [] : [playhead]), ...markers.map((m) => m.time)];
  for (const clip of clips) {
    if (excluded.has(clip.id)) continue;
    const interval = clipInterval(clip);
    targets.push(interval.start, interval.end);
  }
  return targets;
}

// Snap either edge of a moving/new clip while keeping its start on the timeline.
export function snapPlacement(
  start: number,
  duration: number,
  targets: number[],
  zoom: number,
  bypass = false
) {
  start = Math.max(0, start);
  if (bypass) return { value: start, snap: null };
  const left = snapValue(start, targets, zoom, 10);
  const right = snapValue(
    start + duration,
    targets.filter((t) => t >= duration),
    zoom,
    10
  );
  if (
    left.snapped &&
    (!right.snapped || Math.abs(left.value - start) <= Math.abs(right.value - start - duration))
  )
    return { value: left.value, snap: left.value };
  if (right.snapped) return { value: right.value - duration, snap: right.value };
  return { value: start, snap: null };
}
// Prefer unused colors, then the least-used color in palette order.
export function nextMarkerColor(markers: Marker[]): MarkerColor {
  const counts = MARKER_COLORS.map((color) => markers.filter((m) => m.color === color).length);
  return MARKER_COLORS[counts.indexOf(Math.min(...counts))];
}

export function canSplit(c: Clip, time: number) {
  const offset = time - c.trackStart;
  return (
    Number.isFinite(time) &&
    offset >= MIN_CLIP_DURATION - EDIT_EPS &&
    offset <= clipDur(c) - MIN_CLIP_DURATION + EDIT_EPS
  );
}
export function resolveCut(
  c: Clip,
  time: number,
  playhead: number,
  zoom: number,
  bypass = false,
  markers: Marker[] = [],
  clips: Clip[] = []
): {
  value: number;
  snapped: boolean;
  valid: boolean;
  marker?: Marker | null;
  snapTarget?: 'playhead' | 'marker' | 'clip';
} {
  if (bypass) {
    return { value: time, snapped: false, valid: canSplit(c, time) };
  }
  const maxDiff = 10 / zoom;
  let bestTime = time;
  let hit = false;
  let bestDiff = maxDiff;
  let snappedMarker: Marker | null = null;
  let snapTarget: 'playhead' | 'marker' | 'clip' | undefined;

  // Check playhead
  if (canSplit(c, playhead)) {
    const d = Math.abs(time - playhead);
    if (d <= bestDiff) {
      bestDiff = d;
      bestTime = playhead;
      hit = true;
      snapTarget = 'playhead';
    }
  }

  // Check markers
  for (const m of markers) {
    if (canSplit(c, m.time)) {
      const d = Math.abs(time - m.time);
      if (d <= bestDiff) {
        bestDiff = d;
        bestTime = m.time;
        hit = true;
        snappedMarker = m;
        snapTarget = 'marker';
      }
    }
  }

  for (const target of timelineSnapTargets(clips, [], undefined, [c.id])) {
    const d = Math.abs(time - target);
    if (canSplit(c, target) && d <= maxDiff && (!hit || d < bestDiff)) {
      bestDiff = d;
      bestTime = target;
      hit = true;
      snappedMarker = null;
      snapTarget = 'clip';
    }
  }

  const value = hit ? bestTime : time;
  return {
    value,
    snapped: hit,
    valid: canSplit(c, value),
    marker: snappedMarker,
    snapTarget
  };
}
export function trimBounds(
  c: Clip,
  asset: Asset | null,
  clips: Clip[],
  edge: 'l' | 'r',
  audioOnly = false
) {
  const end = c.trackStart + clipDur(c);
  let lo = edge === 'l' ? 0 : c.trackStart + MIN_CLIP_DURATION;
  let hi = edge === 'l' ? end - MIN_CLIP_DURATION : Infinity;
  for (const other of clips) {
    if (other.id === c.id || other.trackId !== c.trackId) continue;
    const iv = clipInterval(other);
    if (edge === 'l' && iv.end <= c.trackStart + EDIT_EPS) lo = Math.max(lo, iv.end);
    if (edge === 'r' && iv.start >= end - EDIT_EPS) hi = Math.min(hi, iv.start);
  }
  if (asset?.kind !== 'image') {
    if (edge === 'l') lo = Math.max(lo, c.trackStart - c.in / c.speed);
    else
      hi = Math.min(
        hi,
        c.trackStart +
          ((audioOnly
            ? (asset?.audioDuration ?? asset?.duration ?? c.out)
            : (asset?.duration ?? c.out)) -
            c.in) /
            c.speed
      );
  }
  return { lo, hi };
}
export function resolveTrim(
  c: Clip,
  asset: Asset | null,
  clips: Clip[],
  edge: 'l' | 'r',
  time: number,
  targets: number[] = [],
  zoom = 1,
  bypass = true,
  audioOnly = false
) {
  const { lo, hi } = trimBounds(c, asset, clips, edge, audioOnly);
  if (!Number.isFinite(time) || lo > hi + EDIT_EPS) return null;
  let value = Math.max(lo, Math.min(hi, time));
  let snap: number | null = null;
  let distance = 10 / zoom;
  if (!bypass) {
    // Align either trim edge with cuts on every track, excluding the moving clip.
    const snapTargets = [0, ...targets];
    for (const other of clips) {
      if (other.id === c.id) continue;
      const interval = clipInterval(other);
      snapTargets.push(interval.start, interval.end);
    }
    for (const target of snapTargets) {
      const d = Math.abs(time - target);
      if (
        target >= lo - EDIT_EPS &&
        target <= hi + EDIT_EPS &&
        d <= distance &&
        (snap == null || d < distance)
      ) {
        value = target;
        snap = target;
        distance = d;
      }
    }
  }
  const end = c.trackStart + clipDur(c);
  const image = asset?.kind === 'image';
  const next =
    edge === 'r'
      ? { ...c, out: c.in + (value - c.trackStart) * c.speed }
      : {
          ...c,
          trackStart: value,
          in: image ? c.in : c.in + (value - c.trackStart) * c.speed,
          out: image ? c.in + (end - value) * c.speed : c.out
        };
  return { clip: next, value, snap };
}
export function fitZoom(width: number, duration: number) {
  return Math.min(320, Math.max(1, width - 28) / Math.max(duration, 0.5));
}

export function rulerInterval(zoom: number) {
  const target = 84 / zoom;
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600];
  for (const step of steps) if (step >= target) return step;
  const base = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 5, 10].map((n) => n * base).find((n) => n >= target) ?? base * 10;
}

/**
 * Finds a marker within `tolerance` seconds of `time`.
 * Useful for checking if the playhead is currently positioned on/near a marker.
 */
export function findMarkerNear(markers: Marker[], time: number, tolerance = 0.1): Marker | null {
  if (!markers || !markers.length || !Number.isFinite(time)) return null;
  let closest: Marker | null = null;
  let minDiff = tolerance;
  for (const m of markers) {
    const diff = Math.abs(m.time - time);
    if (diff <= minDiff) {
      minDiff = diff;
      closest = m;
    }
  }
  return closest;
}

/**
 * Finds the nearest marker positioned strictly after `time`.
 * Used for Shift+M ("Go to Next Marker").
 */
export function nextMarker(markers: Marker[], time: number, epsilon = EDIT_EPS): Marker | null {
  if (!markers || !markers.length || !Number.isFinite(time)) return null;
  let candidate: Marker | null = null;
  for (const m of markers) {
    if (m.time > time + epsilon) {
      if (!candidate || m.time < candidate.time) {
        candidate = m;
      }
    }
  }
  return candidate;
}

/**
 * Finds the nearest marker before `time`, skipping the current marker during
 * the first 100 ms of playback after a seek. Pass EDIT_EPS for precise lookups.
 * Used for Cmd/Ctrl+Shift+M ("Go to Previous Marker").
 */
export function prevMarker(markers: Marker[], time: number, epsilon = 0.1): Marker | null {
  if (!markers || !markers.length || !Number.isFinite(time)) return null;
  let candidate: Marker | null = null;
  for (const m of markers) {
    if (m.time < time - epsilon - EDIT_EPS) {
      if (!candidate || m.time > candidate.time) {
        candidate = m;
      }
    }
  }
  return candidate;
}

/**
 * Snaps a target time to the nearest marker within pixel threshold.
 */
export function snapToMarker(
  time: number,
  markers: Marker[],
  zoom: number,
  thresholdPx = 10,
  bypass = false
): { value: number; snapped: boolean; marker: Marker | null } {
  if (bypass || !markers || !markers.length || !Number.isFinite(time) || zoom <= 0) {
    return { value: time, snapped: false, marker: null };
  }
  const maxSec = thresholdPx / zoom;
  let closest: Marker | null = null;
  let minDiff = maxSec;
  for (const m of markers) {
    const diff = Math.abs(m.time - time);
    if (diff <= minDiff) {
      minDiff = diff;
      closest = m;
    }
  }
  if (closest) {
    return { value: closest.time, snapped: true, marker: closest };
  }
  return { value: time, snapped: false, marker: null };
}
