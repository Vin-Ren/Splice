import { describe, it, expect } from 'vitest';
import { planVideoClips } from './Exporter.js';
import type { ExportClip } from './Exporter.js';

// Build a video ExportClip with sensible defaults (only timing fields matter here).
function clip(over: Partial<ExportClip>): ExportClip {
  return {
    clipId: 'c',
    assetId: 'a',
    kind: 'video',
    trackKind: 'video',
    trackIndex: 0,
    trackStart: 0,
    in: 0,
    out: 1,
    speed: 1,
    gain: 1,
    muted: false,
    ...over
  };
}

// The active predicate the old per-frame compositeFrame used, reproduced as an oracle.
function oldActiveFrames(c: ExportClip, frameDur: number, totalFrames: number): number[] {
  const dur = (c.out - c.in) / c.speed;
  const frames: number[] = [];
  for (let f = 0; f < totalFrames; f++) {
    const t = f * frameDur;
    if (t >= c.trackStart && t < c.trackStart + dur) frames.push(f);
  }
  return frames;
}

describe('planVideoClips', () => {
  const cases: { name: string; clip: ExportClip; fps: number; totalFrames: number }[] = [
    { name: 'whole timeline', clip: clip({ in: 0, out: 10 }), fps: 30, totalFrames: 300 },
    {
      name: 'offset start',
      clip: clip({ trackStart: 2, in: 0, out: 3 }),
      fps: 30,
      totalFrames: 300
    },
    {
      name: 'trimmed in-point',
      clip: clip({ trackStart: 1, in: 1.5, out: 4 }),
      fps: 30,
      totalFrames: 300
    },
    {
      name: '2x speed',
      clip: clip({ trackStart: 0.5, in: 0, out: 8, speed: 2 }),
      fps: 30,
      totalFrames: 300
    },
    {
      name: '0.5x slow-mo',
      clip: clip({ trackStart: 0, in: 2, out: 4, speed: 0.5 }),
      fps: 24,
      totalFrames: 300
    },
    {
      name: 'fractional fps 23.976',
      clip: clip({ trackStart: 1.234, in: 0.1, out: 5 }),
      fps: 24000 / 1001,
      totalFrames: 200
    },
    { name: 'fps 25', clip: clip({ trackStart: 0.04, in: 0, out: 2 }), fps: 25, totalFrames: 100 },
    { name: 'fps 60', clip: clip({ trackStart: 0, in: 0, out: 1 }), fps: 60, totalFrames: 120 },
    {
      name: 'extends past end (clamped)',
      clip: clip({ trackStart: 8, in: 0, out: 10 }),
      fps: 30,
      totalFrames: 300
    },
    {
      name: 'sub-frame duration (likely none)',
      clip: clip({ trackStart: 0.51, in: 0, out: 0.01 }),
      fps: 30,
      totalFrames: 60
    }
  ];

  for (const { name, clip: c, fps, totalFrames } of cases) {
    it(`active frame range matches the old predicate — ${name}`, () => {
      const frameDur = 1 / fps;
      const [plan] = planVideoClips([c], frameDur, totalFrames);
      const got: number[] = [];
      for (let f = plan.startFrame; f < plan.endFrame; f++) got.push(f);
      expect(got).toEqual(oldActiveFrames(c, frameDur, totalFrames));
    });

    it(`source timestamps are correct, clamped, and monotonic — ${name}`, () => {
      const frameDur = 1 / fps;
      const [plan] = planVideoClips([c], frameDur, totalFrames);
      const times = [...plan.times];
      // One timestamp per active frame.
      expect(times.length).toBe(plan.endFrame - plan.startFrame);
      for (let k = 0; k < times.length; k++) {
        const f = plan.startFrame + k;
        const expected = Math.max(0, c.in + (f * frameDur - c.trackStart) * c.speed);
        expect(times[k]).toBeCloseTo(expected, 9);
        expect(times[k]).toBeGreaterThanOrEqual(0);
        if (k > 0) expect(times[k]).toBeGreaterThanOrEqual(times[k - 1]); // monotonic
      }
    });
  }

  it('plans multiple clips independently', () => {
    const a = clip({ clipId: 'a', trackStart: 0, in: 0, out: 2 });
    const b = clip({ clipId: 'b', trackStart: 2, in: 0, out: 2 });
    const plans = planVideoClips([a, b], 1 / 30, 300);
    expect(plans.map((p) => p.clip.clipId)).toEqual(['a', 'b']);
    expect(plans[0].startFrame).toBe(0);
    expect(plans[1].startFrame).toBe(60); // 2s @ 30fps
    for (const p of plans) expect(p.gen).toBeNull(); // lazily created during render
  });
});
