import { describe, expect, it } from 'vitest';
import {
  drawTransformedMedia,
  hitTestTransformedMedia,
  IDENTITY_TRANSFORM,
  isIdentityTransform,
  normalizeRotation,
  canonicalMediaTransform,
  validMediaTransform,
  withIdentityTransform
} from './mediaTransform.js';
import { snapBoundsNormalized, snapNormalized } from './transformSnap.js';

describe('media transform contract', () => {
  it('uses identity values for legacy clips', () => {
    expect(IDENTITY_TRANSFORM).toEqual({
      x: 0.5,
      y: 0.5,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      flipX: false,
      flipY: false
    });
    expect(withIdentityTransform({ id: 'legacy' })).toEqual({
      id: 'legacy',
      transform: IDENTITY_TRANSFORM
    });
    expect(isIdentityTransform()).toBe(true);
    expect(isIdentityTransform(IDENTITY_TRANSFORM)).toBe(true);
    expect(isIdentityTransform({ ...IDENTITY_TRANSFORM, rotation: 2 })).toBe(false);
  });
  it('rejects singular and non-finite scales', () => {
    expect(validMediaTransform({ ...IDENTITY_TRANSFORM, scaleX: 0 })).toBe(false);
    expect(validMediaTransform({ ...IDENTITY_TRANSFORM, rotation: Infinity })).toBe(false);
    expect(validMediaTransform(IDENTITY_TRANSFORM)).toBe(true);
  });
  it('accepts inclusive transform bounds and rejects values just outside them', () => {
    expect(
      validMediaTransform({
        ...IDENTITY_TRANSFORM,
        x: 10000,
        y: -10000,
        scaleX: 0.01,
        scaleY: 100,
        rotation: 1e6
      })
    ).toBe(true);
    expect(validMediaTransform({ ...IDENTITY_TRANSFORM, x: 10000.01 })).toBe(false);
    expect(validMediaTransform({ ...IDENTITY_TRANSFORM, scaleY: 100.01 })).toBe(false);
    expect(validMediaTransform({ ...IDENTITY_TRANSFORM, flipX: 0 as unknown as boolean })).toBe(
      false
    );
  });
  it('canonicalizes committed rotations and bounds persisted rotation values', () => {
    expect(normalizeRotation(540)).toBe(-180);
    expect(normalizeRotation(-181)).toBe(179);
    expect(canonicalMediaTransform({ ...IDENTITY_TRANSFORM, rotation: 721 }).rotation).toBe(1);
    expect(validMediaTransform({ ...IDENTITY_TRANSFORM, rotation: 1e7 })).toBe(false);
  });
  it('fits, centers and applies rotation and independent scale in project coordinates', () => {
    const calls: unknown[][] = [];
    const ctx = Object.fromEntries(
      ['save', 'restore', 'translate', 'rotate', 'scale', 'drawImage'].map((name) => [
        name,
        (...args: unknown[]) => calls.push([name, ...args])
      ])
    ) as unknown as CanvasRenderingContext2D;
    drawTransformedMedia(ctx, { width: 400, height: 200 }, 1000, 500, {
      ...IDENTITY_TRANSFORM,
      x: 0.25,
      y: 0.75,
      scaleX: 2,
      scaleY: 0.5,
      rotation: 90,
      flipX: false,
      flipY: false
    });
    expect(calls).toEqual([
      ['save'],
      ['translate', 250, 375],
      ['rotate', Math.PI / 2],
      ['scale', 5, 1.25],
      ['drawImage', { width: 400, height: 200 }, -200, -100],
      ['restore']
    ]);
  });
  it('restores the drawing context when source drawing throws', () => {
    let restores = 0;
    const ctx = {
      save() {},
      restore() {
        restores++;
      },
      translate() {},
      rotate() {},
      scale() {}
    } as unknown as CanvasRenderingContext2D;
    expect(() =>
      drawTransformedMedia(ctx, { width: 10, height: 10 }, 100, 100, undefined, () => {
        throw new Error('decode failed');
      })
    ).toThrow('decode failed');
    expect(restores).toBe(1);
  });
  it('hit-tests the inverse rotated, scaled and flipped source bounds', () => {
    const source = { width: 400, height: 200 };
    const project = { width: 1000, height: 500 };
    const transform = {
      ...IDENTITY_TRANSFORM,
      x: 0.25,
      y: 0.75,
      scaleX: 2,
      scaleY: 0.5,
      rotation: 90,
      flipX: true
    };
    expect(hitTestTransformedMedia({ x: 250, y: 375 }, source, project, transform)).toBe(true);
    expect(hitTestTransformedMedia({ x: 250, y: 650 }, source, project, transform)).toBe(true);
    expect(hitTestTransformedMedia({ x: 500, y: 375 }, source, project, transform)).toBe(false);
    expect(hitTestTransformedMedia({ x: 0, y: 0 }, source, project, transform)).toBe(false);
  });
});

describe('transform snapping', () => {
  it('engages within six screen pixels and releases beyond nine', () => {
    expect(snapNormalized(0.504, 1000, null)).toEqual({ value: 0.5, guide: 0.5 });
    expect(snapNormalized(0.006, 1000, null)).toEqual({ value: 0, guide: 0 });
    expect(snapNormalized(0.509, 1000, 0.5)).toEqual({ value: 0.5, guide: 0.5 });
    expect(snapNormalized(0.511, 1000, 0.5).guide).toBeNull();
  });
  it('leaves values unchanged when no guide qualifies', () => {
    expect(snapNormalized(0.33, 1000, null)).toEqual({ value: 0.33, guide: null });
  });
  it('snaps transformed edges while retaining the selected guide', () => {
    const first = snapBoundsNormalized(0.084, 0.08, 1000, null);
    expect(first).toEqual({ value: 0.08, alignment: { guide: 0, edge: 'min' } });
    expect(snapBoundsNormalized(0.089, 0.08, 1000, first.alignment)).toEqual(first);
    expect(snapBoundsNormalized(0.086, 0.08, 1000, null)).toEqual(first);
  });
});
