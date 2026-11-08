// Project files are untrusted JSON. Validate before installing them as reactive
// state: malformed values can otherwise crash rendering or reach media allocators.
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const nonnegative = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;
const kind = (v: unknown) => ['video', 'audio', 'image'].includes(v as string);
const validTransform = (v: unknown) => {
  if (!record(v)) return false;
  return (
    [v.x, v.y, v.scaleX, v.scaleY, v.rotation].every(
      (n) => typeof n === 'number' && Number.isFinite(n)
    ) &&
    Math.abs(v.x as number) <= 10000 &&
    Math.abs(v.y as number) <= 10000 &&
    Math.abs(v.rotation as number) <= 1e6 &&
    (v.scaleX as number) >= 0.01 &&
    (v.scaleX as number) <= 100 &&
    (v.scaleY as number) >= 0.01 &&
    (v.scaleY as number) <= 100 &&
    typeof v.flipX === 'boolean' &&
    typeof v.flipY === 'boolean'
  );
};

export function validProjectData(value: unknown): boolean {
  if (!record(value) || !Array.isArray(value.tracks) || !Array.isArray(value.clips)) return false;
  if (
    !value.tracks.every(
      (t) =>
        record(t) &&
        id(t.id) &&
        typeof t.name === 'string' &&
        (t.kind === 'audio' || t.kind === 'video') &&
        typeof t.muted === 'boolean'
    )
  )
    return false;
  const clipIds = new Set<string>();
  for (const c of value.clips) {
    if (
      !record(c) ||
      !id(c.id) ||
      clipIds.has(c.id) ||
      !id(c.sourceId) ||
      !id(c.trackId) ||
      !nonnegative(c.in) ||
      !nonnegative(c.out) ||
      c.out <= c.in ||
      !nonnegative(c.trackStart) ||
      !nonnegative(c.speed) ||
      c.speed === 0 ||
      !nonnegative(c.gain) ||
      (c.transform !== undefined && !validTransform(c.transform)) ||
      [c.leftGain, c.rightGain].some((v) => v !== undefined && (!nonnegative(v) || v > 2)) ||
      (c.audioDisabled !== undefined && typeof c.audioDisabled !== 'boolean') ||
      !Number.isFinite(c.trackStart + (c.out - c.in) / c.speed)
    )
      return false;
    clipIds.add(c.id);
  }
  if (value.assets != null) {
    if (!Array.isArray(value.assets)) return false;
    const assetIds = new Set<string>();
    for (const a of value.assets) {
      if (
        !record(a) ||
        !id(a.id) ||
        assetIds.has(a.id) ||
        typeof a.name !== 'string' ||
        !kind(a.kind) ||
        !nonnegative(a.duration) ||
        (a.audioDuration !== undefined && !nonnegative(a.audioDuration)) ||
        !nonnegative(a.width) ||
        !nonnegative(a.height)
      )
        return false;
      assetIds.add(a.id);
    }
  }
  if (value.markers != null) {
    if (!Array.isArray(value.markers)) return false;
    const markerIds = new Set<string>();
    for (const m of value.markers) {
      if (
        !record(m) ||
        !id(m.id) ||
        markerIds.has(m.id) ||
        !nonnegative(m.time) ||
        (m.label !== undefined && typeof m.label !== 'string') ||
        (m.color !== undefined && typeof m.color !== 'string')
      )
        return false;
      markerIds.add(m.id);
    }
  }
  if (value.settings != null) {
    const s = value.settings;
    if (!record(s)) return false;
    if (
      s.resolution !== undefined &&
      !['source', '480p', '720p', '1080p', '1440p', '2160p', 'custom'].includes(
        s.resolution as string
      )
    )
      return false;
    if (
      s.aspectRatio !== undefined &&
      !['source', '16:9', '9:16', '1:1', '4:3', '3:2', 'custom'].includes(s.aspectRatio as string)
    )
      return false;
    if (
      s.quality !== undefined &&
      !['source', 'high', 'medium', 'low'].includes(s.quality as string)
    )
      return false;
    if (s.format !== undefined && !['auto', 'mp4', 'webm'].includes(s.format as string))
      return false;
    if (s.fastConcat !== undefined && typeof s.fastConcat !== 'boolean') return false;
    if (s.fps !== undefined && (!nonnegative(s.fps) || s.fps === 0 || s.fps > 240)) return false;
    if (s.duration !== undefined && !nonnegative(s.duration)) return false;
    for (const dimension of [s.customWidth, s.customHeight]) {
      if (
        dimension !== undefined &&
        (!nonnegative(dimension) ||
          dimension < 2 ||
          dimension > 16384 ||
          !Number.isInteger(dimension))
      )
        return false;
    }
    if (s.baseAssetId != null && !id(s.baseAssetId)) return false;
  }
  return true;
}
