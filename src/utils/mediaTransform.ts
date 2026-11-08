import type { Clip } from './helpers.js';

/** Media position is normalized to the project frame; scale is relative to contain fit. */
export interface MediaTransform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
}

export const IDENTITY_TRANSFORM: Readonly<MediaTransform> = Object.freeze({
  x: 0.5,
  y: 0.5,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  flipX: false,
  flipY: false
});

/** Canonical document rotation; gestures may stay unwrapped until they commit. */
export function normalizeRotation(rotation: number): number {
  return ((((rotation + 180) % 360) + 360) % 360) - 180;
}

export function canonicalMediaTransform(transform?: MediaTransform): MediaTransform {
  const value = { ...IDENTITY_TRANSFORM, ...transform };
  return { ...value, rotation: normalizeRotation(value.rotation) };
}

export function mediaTransform(clip: Pick<Clip, 'transform'>): MediaTransform {
  return canonicalMediaTransform(clip.transform);
}

export function isIdentityTransform(transform?: MediaTransform): boolean {
  return (
    !transform ||
    (transform.x === 0.5 &&
      transform.y === 0.5 &&
      transform.scaleX === 1 &&
      transform.scaleY === 1 &&
      transform.rotation === 0 &&
      !transform.flipX &&
      !transform.flipY)
  );
}

/** Test a project-space point against the inverse of the contain-fit media matrix. */
export function hitTestTransformedMedia(
  point: { x: number; y: number },
  source: { width: number; height: number },
  project: { width: number; height: number },
  transform?: MediaTransform
): boolean {
  if (!(source.width > 0 && source.height > 0 && project.width > 0 && project.height > 0))
    return false;
  const t = { ...IDENTITY_TRANSFORM, ...transform };
  const fit = Math.min(project.width / source.width, project.height / source.height);
  const scaleX = fit * t.scaleX * (t.flipX ? -1 : 1);
  const scaleY = fit * t.scaleY * (t.flipY ? -1 : 1);
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX === 0 || scaleY === 0)
    return false;
  const dx = point.x - t.x * project.width;
  const dy = point.y - t.y * project.height;
  const radians = (t.rotation * Math.PI) / 180;
  const localX = (dx * Math.cos(radians) + dy * Math.sin(radians)) / scaleX;
  const localY = (-dx * Math.sin(radians) + dy * Math.cos(radians)) / scaleY;
  return Math.abs(localX) <= source.width / 2 && Math.abs(localY) <= source.height / 2;
}

/** Upgrade a legacy clip on load without changing its rendered geometry. */
export function withIdentityTransform<T>(clip: T): T & { transform: MediaTransform } {
  const value = clip as T & { transform?: MediaTransform };
  return { ...value, transform: canonicalMediaTransform(value.transform) };
}

/** Draw a source around its center using the same contain-relative contract in preview/export. */
export function drawTransformedMedia(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: { width: number; height: number },
  width: number,
  height: number,
  transform?: MediaTransform,
  draw?: () => void
) {
  if (!(source.width > 0 && source.height > 0 && width > 0 && height > 0)) return;
  const t = { ...IDENTITY_TRANSFORM, ...transform };
  const fit = Math.min(width / source.width, height / source.height);
  ctx.save();
  try {
    ctx.translate(t.x * width, t.y * height);
    ctx.rotate((t.rotation * Math.PI) / 180);
    ctx.scale(fit * t.scaleX * (t.flipX ? -1 : 1), fit * t.scaleY * (t.flipY ? -1 : 1));
    if (draw) draw();
    else ctx.drawImage(source as CanvasImageSource, -source.width / 2, -source.height / 2);
  } finally {
    ctx.restore();
  }
}

export function validMediaTransform(value: unknown): value is MediaTransform {
  if (!value || typeof value !== 'object') return false;
  const t = value as MediaTransform;
  return (
    [t.x, t.y, t.scaleX, t.scaleY, t.rotation].every(Number.isFinite) &&
    Math.abs(t.x) <= 10000 &&
    Math.abs(t.y) <= 10000 &&
    Math.abs(t.rotation) <= 1e6 &&
    t.scaleX >= 0.01 &&
    t.scaleX <= 100 &&
    t.scaleY >= 0.01 &&
    t.scaleY <= 100 &&
    typeof t.flipX === 'boolean' &&
    typeof t.flipY === 'boolean'
  );
}
