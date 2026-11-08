import { describe, it, expect, vi } from 'vitest';
import {
  prepareExport,
  matchesExportSnapshot,
  exactPackets,
  type ExportSnapshot
} from './exportPlan.js';
import type { InputTrack } from 'mediabunny';
vi.mock('./exportCapabilities.js', () => ({ probeVideo: vi.fn(async () => true) }));
vi.mock('mediabunny', async (importOriginal) => {
  const original = await importOriginal<typeof import('mediabunny')>();
  return {
    ...original,
    EncodedPacketSink: class {
      constructor(private track: { packets: object[] }) {}
      async *packets() {
        yield* this.track.packets;
      }
    }
  };
});
function snapshot(): ExportSnapshot {
  return {
    clips: [
      {
        clipId: 'c',
        assetId: 'a',
        kind: 'image',
        trackKind: 'video',
        trackIndex: 0,
        trackStart: 0,
        in: 0,
        out: 2,
        speed: 1,
        gain: 1,
        muted: false
      }
    ],
    files: new Map([['a', new File(['image'], 'image.png')]]),
    settings: {
      fps: 30,
      quality: 'low',
      resolution: 'source',
      format: 'mp4',
      fastConcat: true
    } as ExportSnapshot['settings'],
    width: 320,
    height: 180,
    totalDuration: 2,
    filename: 'test',
    range: null
  };
}
describe('immutable export plans', () => {
  it('keeps sequential defaults and bounds explicit trial concurrency to two or four', async () => {
    expect((await prepareExport(snapshot())).budgets.decodeConcurrency).toBe(1);
    for (const decodeConcurrency of [2, 4] as const)
      expect(
        (await prepareExport(snapshot(), undefined, { decodeConcurrency })).budgets
          .decodeConcurrency
      ).toBe(decodeConcurrency);
    await expect(
      prepareExport(snapshot(), undefined, { decodeConcurrency: 3 as 1 })
    ).rejects.toMatchObject({ code: 'invalid-plan' });
  });
  it('captures settings and file identity; edits and replacement invalidate it', async () => {
    const source = snapshot(),
      plan = await prepareExport(source);
    expect(matchesExportSnapshot(plan, source)).toBe(true);
    source.settings.fps = 60;
    expect(plan.snapshot.settings.fps).toBe(30);
    expect(matchesExportSnapshot(plan, source)).toBe(false);
    source.settings.fps = 30;
    source.files.set('a', new File(['image'], 'image.png'));
    expect(matchesExportSnapshot(plan, source)).toBe(false);
    expect(Object.isFrozen(plan.snapshot.clips[0])).toBe(true);
    expect(Object.isFrozen(plan)).toBe(true);
  });
  it('copies and freezes nested transforms in the captured export snapshot', async () => {
    const source = snapshot();
    source.clips[0].transform = {
      x: 0.4,
      y: 0.6,
      scaleX: 1.5,
      scaleY: 1,
      rotation: 12,
      flipX: false,
      flipY: false
    };
    const plan = await prepareExport(source);
    expect(Object.isFrozen(plan.snapshot.clips[0].transform)).toBe(true);
    expect(matchesExportSnapshot(plan, source)).toBe(true);
    source.clips[0].transform.x = 0.7;
    expect(plan.snapshot.clips[0].transform?.x).toBe(0.4);
    expect(matchesExportSnapshot(plan, source)).toBe(false);
  });
  it('explicit MP4 candidates never include WebM and images require compositing', async () => {
    const plan = await prepareExport(snapshot());
    expect(plan.candidates.every((c) => c.container === 'mp4')).toBe(true);
    expect(plan.video).toBe('composite');
    expect(plan.audio).toBe('omit');
  });
  it('rejects canceled preparation and missing files', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(prepareExport(snapshot(), controller.signal)).rejects.toMatchObject({
      code: 'canceled'
    });
    const missing = snapshot();
    missing.files.clear();
    await expect(prepareExport(missing)).rejects.toMatchObject({ code: 'invalid-plan' });
  });
});
describe('exact packet eligibility', () => {
  function track(packets: object[], codec = 'vp8') {
    return {
      packets,
      getTimeResolution: async () => 1000,
      getCodec: async () => codec,
      computeDuration: async () => 3
    } as unknown as InputTrack;
  }
  const key = (timestamp: number, type = 'key') => ({ timestamp, duration: 1, type });
  it('rejects reordered/B-frame packets and cuts inside packets', async () => {
    expect(await exactPackets(track([key(0), key(2), key(1)]), 0, 3, true)).toBe(false);
    expect(await exactPackets(track([key(0), key(1), key(2)]), 0.5, 2, false)).toBe(false);
  });
  it('requires dependency-safe ends and rejects uncertain AVC trims', async () => {
    expect(await exactPackets(track([key(0), key(1), key(2)]), 0, 2, true)).toBe(true);
    expect(await exactPackets(track([key(0), key(1), key(2, 'delta')]), 0, 2, true)).toBe(false);
    expect(await exactPackets(track([key(0), key(1), key(2)], 'avc'), 0, 2, true)).toBe(false);
  });
});
