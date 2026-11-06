/** Coarse wheel notches at normal/loud levels; gentle gestures and quiet levels stay precise. */
export function wheelVolume(current: number, deltaY: number, deltaMode = 0, fine = false) {
  if (!Number.isFinite(deltaY) || deltaY === 0) return current;
  const units = Math.abs(deltaY) / (deltaMode === 1 ? 3 : deltaMode === 2 ? 1 : 100);
  const intensity = Math.max(0.15, Math.min(1, units));
  const step = fine ? 1 : Math.max(1, Math.round((1 + 7 * Math.sqrt(current / 200)) * intensity));
  return Math.max(0, Math.min(200, current - Math.sign(deltaY) * step));
}
