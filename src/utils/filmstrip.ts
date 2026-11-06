/** Fixed-size cells covering only the viewport plus one tile of overscan. */
export function filmstripCells(
  clipIn: number,
  clipOut: number,
  speed: number,
  zoom: number,
  clipLeft: number,
  viewLeft: number,
  viewWidth: number,
  aspect = 16 / 9
) {
  const width = Math.max(48, Math.min(180, Math.round(58 * aspect)), Math.ceil(viewWidth / 88));
  const clipWidth = ((clipOut - clipIn) / speed) * zoom;
  const from = Math.max(0, viewLeft - clipLeft - width);
  const to = Math.min(clipWidth, viewLeft + viewWidth - clipLeft + width);
  if (to <= from || zoom <= 0 || speed <= 0) return [];
  const first = Math.floor(from / width);
  const last = Math.min(first + 96, Math.ceil(to / width));
  // Source-anchored levels reuse samples across small zoom changes and zoom-out.
  const interval = 2 ** Math.floor(Math.log2((width / zoom) * speed));
  return Array.from({ length: last - first }, (_, i) => {
    const center = clipIn + (((first + i + 0.5) * width) / zoom) * speed;
    return {
      left: (first + i) * width,
      width,
      time: Math.max(
        clipIn,
        Math.min(clipOut - 0.001, (Math.floor(center / interval) + 0.5) * interval)
      )
    };
  });
}
