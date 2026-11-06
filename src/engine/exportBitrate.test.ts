import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveVideoBitrate,
  presetVideoBitrate,
  resolveAudioBitrate,
  type SourceRates
} from './exportBitrate.js';
import * as bitrateModule from './exportBitrate.js';
import { analyzeFastConcat } from './FastConcat.js';
import { estimateExport } from './exportEstimate.js';
import { DEFAULT_EXPORT_SETTINGS } from '../utils/helpers.js';
import { validProjectData } from '../utils/projectValidation.js';
import type { ExportClip } from './Exporter.js';

vi.mock('./FastConcat.js', () => ({ analyzeFastConcat: vi.fn(async () => ({ eligible: false })) }));

function clip(over: Partial<ExportClip> = {}): ExportClip {
  return {
    clipId: 'c',
    assetId: 'a',
    kind: 'video',
    trackKind: 'video',
    trackIndex: 0,
    trackStart: 0,
    in: 0,
    out: 10,
    speed: 1,
    gain: 1,
    muted: false,
    ...over
  };
}
const rates = new Map<string, SourceRates>([
  ['a', { video: 400_000, audio: null }],
  ['b', { video: 2_000_000, audio: 128_000 }]
]);
const resolve = (clips: ExportClip[], duration = 60, sourceRates = rates) =>
  resolveVideoBitrate(1920, 1080, 30, 'source', clips, duration, sourceRates);

describe('source export bitrate', () => {
  it('defaults new projects to source and accepts it in saved project files', () => {
    expect(DEFAULT_EXPORT_SETTINGS.quality).toBe('source');
    for (const quality of ['source', 'high', 'medium', 'low']) {
      expect(validProjectData({ clips: [], tracks: [], settings: { quality } })).toBe(true);
    }
    expect(validProjectData({ clips: [], tracks: [], settings: { quality: 'unknown' } })).toBe(
      false
    );
  });
  it('preserves a low source bitrate rather than applying the preset 1 Mbps floor', () => {
    expect(resolve([clip()])).toEqual({ bitrate: 400_000, fallback: false });
  });
  it('weights trimmed, sped-up clips by the part within the export window', () => {
    // a contributes 5s; b contributes 15s (cropped at the sequence end).
    expect(
      resolve(
        [clip({ in: 5, out: 15, speed: 2 }), clip({ assetId: 'b', trackStart: 5, out: 30 })],
        20
      ).bitrate
    ).toBe(1_600_000);
    expect(resolve([clip(), clip({ assetId: 'b', trackStart: 60 })], 10).bitrate).toBe(400_000);
  });
  it('uses Medium for missing video metadata and image-only timelines', () => {
    const medium = presetVideoBitrate(1920, 1080, 30, 'medium');
    expect(resolve([clip({ assetId: 'missing' })])).toEqual({ bitrate: medium, fallback: true });
    expect(resolve([clip({ kind: 'image' })])).toEqual({ bitrate: medium, fallback: true });
    expect(resolve([clip(), clip({ assetId: 'missing' })]).bitrate).toBe((400_000 + medium) / 2);
  });
  it('budgets still images in a mixed image/video timeline', () => {
    const medium = presetVideoBitrate(1920, 1080, 30, 'medium');
    expect(
      resolve([clip(), clip({ kind: 'image', assetId: 'image', trackStart: 10 })], 20)
    ).toEqual({ bitrate: (400_000 + medium) / 2, fallback: true });
  });
  it('handles slow motion, negative timeline starts and invalid zero speed', () => {
    expect(
      resolve(
        [
          clip({ trackStart: -5, out: 10, speed: 0.5 }),
          clip({ assetId: 'b', trackStart: 15, out: 5 })
        ],
        20
      ).bitrate
    ).toBe(800_000);
    expect(resolve([clip({ speed: 0 })]).fallback).toBe(true);
  });
  it('ignores separate audio sources for the video bitrate', () => {
    expect(
      resolve([clip(), clip({ assetId: 'b', kind: 'audio', trackKind: 'audio' })]).bitrate
    ).toBe(400_000);
  });
});

describe('source audio bitrate', () => {
  it('matches source audio bitrate when available for source quality', () => {
    expect(resolveAudioBitrate('source', [clip({ assetId: 'b' })], 10, rates)).toEqual({
      bitrate: 128_000,
      isSource: true
    });
  });
  it('falls back to 160 kbps when source audio bitrate is absent or unreadable', () => {
    expect(resolveAudioBitrate('source', [clip({ assetId: 'a' })], 10, rates)).toEqual({
      bitrate: 160_000,
      isSource: false
    });
  });
  it('uses preset rates for explicit qualities', () => {
    expect(resolveAudioBitrate('high', [clip({ assetId: 'b' })], 10, rates)).toEqual({
      bitrate: 256_000,
      isSource: false
    });
    expect(resolveAudioBitrate('low', [clip({ assetId: 'b' })], 10, rates)).toEqual({
      bitrate: 96_000,
      isSource: false
    });
    expect(resolveAudioBitrate('medium', [clip({ assetId: 'b' })], 10, rates)).toEqual({
      bitrate: 160_000,
      isSource: false
    });
  });
});

describe('export size estimate', () => {
  afterEach(() => vi.restoreAllMocks());

  it('returns no remux estimate when packet metadata is unavailable', async () => {
    vi.mocked(analyzeFastConcat).mockResolvedValueOnce({ eligible: true } as Awaited<
      ReturnType<typeof analyzeFastConcat>
    >);
    const result = await estimateExport(
      { ...DEFAULT_EXPORT_SETTINGS, quality: 'high' },
      { width: 1920, height: 1080 },
      [clip({ assetId: 'b' })],
      10,
      new Map()
    );
    expect(result).toBeNull();
  });

  it('includes whole output duration and overhead; responds to quality, fps and resolution', async () => {
    const settings = { ...DEFAULT_EXPORT_SETTINGS, fastConcat: false, quality: 'medium' as const };
    const size = { width: 1920, height: 1080 };
    const estimate = await estimateExport(settings, size, [clip({ kind: 'image' })], 60, new Map());
    expect(estimate?.bytes).toBe(((4_976_640 * 60) / 8) * 1.01);
    const high = await estimateExport(
      { ...settings, quality: 'high' },
      size,
      [clip()],
      60,
      new Map()
    );
    expect(high!.bytes).toBeGreaterThan(estimate!.bytes);
    const smaller = await estimateExport(
      settings,
      { width: 1280, height: 720 },
      [clip()],
      60,
      new Map()
    );
    expect(smaller!.bytes).toBeLessThan(estimate!.bytes);
    const faster = await estimateExport({ ...settings, fps: 60 }, size, [clip()], 60, new Map());
    expect(faster!.bytes).toBeGreaterThan(estimate!.bytes);
  });
  it('includes audio with unreadable bitrate and reports uncertain audio presence', async () => {
    const settings = { ...DEFAULT_EXPORT_SETTINGS, fastConcat: false };
    const dimensions = { width: 1280, height: 720 };
    const probe = vi.spyOn(bitrateModule, 'loadSourceRates');
    probe.mockResolvedValue(new Map([['a', { video: 400_000, audio: null, hasAudio: false }]]));
    const silent = await estimateExport(settings, dimensions, [clip()], 10, new Map());
    probe.mockResolvedValue(new Map([['a', { video: 400_000, audio: null, hasAudio: true }]]));
    const audio = await estimateExport(settings, dimensions, [clip()], 10, new Map());
    expect(audio!.bytes - silent!.bytes).toBeCloseTo(((160_000 * 10) / 8) * 1.01);
    probe.mockResolvedValue(new Map([['a', { video: 400_000, audio: null, hasAudio: null }]]));
    const unknown = await estimateExport(settings, dimensions, [clip()], 10, new Map());
    expect(unknown!.bytes).toBe(audio!.bytes);
    expect(unknown!.note).toContain('Audio presence is unknown');
  });
  it.each([NaN, Infinity, -1, 0])(
    'does not display a bogus estimate for duration %s',
    async (total) => {
      expect(
        await estimateExport(
          DEFAULT_EXPORT_SETTINGS,
          { width: 1280, height: 720 },
          [clip()],
          total,
          new Map()
        )
      ).toBeNull();
    }
  );
  it('uses even encoder dimensions and rounds sub-frame exports to one frame', async () => {
    vi.spyOn(bitrateModule, 'loadSourceRates').mockResolvedValue(new Map());
    const settings = { ...DEFAULT_EXPORT_SETTINGS, fastConcat: false, quality: 'high' as const };
    const estimate = await estimateExport(
      settings,
      { width: 1921, height: 1081 },
      [clip({ kind: 'image' })],
      0.001,
      new Map()
    );
    expect(estimate!.bytes).toBe((presetVideoBitrate(1920, 1080, 30, 'high') / 30 / 8) * 1.01);
  });
  it('does not substitute a re-encode size when an eligible remux has unknown bitrate', async () => {
    vi.mocked(analyzeFastConcat).mockResolvedValueOnce({ eligible: true });
    expect(
      await estimateExport(
        DEFAULT_EXPORT_SETTINGS,
        { width: 1280, height: 720 },
        [clip()],
        10,
        new Map()
      )
    ).toBeNull();
  });
  it('falls back to a re-encode estimate if remux analysis throws', async () => {
    vi.mocked(analyzeFastConcat).mockRejectedValueOnce(new Error('bad source'));
    const estimate = await estimateExport(
      DEFAULT_EXPORT_SETTINGS,
      { width: 1280, height: 720 },
      [clip()],
      10,
      new Map()
    );
    expect(estimate?.note).toContain('Re-encode estimate');
    expect(Number.isFinite(estimate?.bytes)).toBe(true);
  });
  it('includes one mixed audio stream only when audible', async () => {
    const settings = { ...DEFAULT_EXPORT_SETTINGS, fastConcat: false };
    const size = { width: 1280, height: 720 };
    const audible = await estimateExport(
      settings,
      size,
      [clip({ kind: 'audio', trackKind: 'audio' })],
      10,
      new Map()
    );
    const muted = await estimateExport(
      settings,
      size,
      [clip({ kind: 'audio', trackKind: 'audio', muted: true })],
      10,
      new Map()
    );
    expect(audible!.bytes - muted!.bytes).toBeCloseTo(((160_000 * 10) / 8) * 1.01);
    expect(await estimateExport(settings, size, [], 10, new Map())).toBeNull();
  });
});
