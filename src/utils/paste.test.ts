import { describe, it, expect } from 'vitest';
import { computePaste, clipDur } from './helpers.js';
import type { Clip, Doc, PasteEntry } from './helpers.js';

function makeTrack(id: string, kind: 'video' | 'audio' = 'video') {
  return { id, name: id, kind, muted: false };
}

function makeClip(over: Partial<Clip>): Clip {
  return {
    id: 'c1',
    sourceId: 's1',
    in: 0,
    out: 5,
    speed: 1,
    gain: 1,
    trackStart: 0,
    trackId: 't1',
    ...over
  };
}

function entry(clip: Clip, trackKind: 'video' | 'audio' = 'video'): PasteEntry {
  return { clip, trackKind };
}

const emptyDoc = (clips: Clip[] = [], trackIds = ['t1']): Doc => ({
  clips,
  tracks: trackIds.map((id) => makeTrack(id)),
  selectedClipId: null,
  selectedClipIds: [],
  markers: []
});

describe('computePaste', () => {
  it('returns [] when entries is empty', () => {
    expect(computePaste([], 0, emptyDoc())).toEqual([]);
  });

  it('single clip pastes at playhead', () => {
    const clip = makeClip({ trackStart: 0, in: 0, out: 3, trackId: 't1' });
    const result = computePaste([entry(clip)], 5, emptyDoc());
    expect(result).toHaveLength(1);
    expect(result[0].trackStart).toBe(5);
    expect(clipDur(result[0])).toBeCloseTo(3);
    expect(result[0].id).not.toBe(clip.id); // new id
  });

  it('preserves relative spacing between multiple clips', () => {
    const c1 = makeClip({ id: 'c1', trackStart: 0, in: 0, out: 2, trackId: 't1' });
    const c2 = makeClip({ id: 'c2', trackStart: 4, in: 0, out: 3, trackId: 't1' });
    const result = computePaste([entry(c1), entry(c2)], 10, emptyDoc());
    expect(result).toHaveLength(2);
    expect(result[0].trackStart).toBe(10);
    expect(result[1].trackStart).toBe(14); // offset preserved: 4 − 0 = 4
  });

  it('falls back to first compatible track when original track is gone', () => {
    const clip = makeClip({ trackStart: 0, trackId: 'old-track', in: 0, out: 2 });
    const doc = emptyDoc([], ['t-fallback']);
    // original trackId 'old-track' doesn't exist; trackKind 'video' → 't-fallback'
    const result = computePaste([entry(clip, 'video')], 0, doc);
    expect(result).toHaveLength(1);
    expect(result[0].trackId).toBe('t-fallback');
  });

  it('returns [] when no compatible track exists', () => {
    const clip = makeClip({ trackStart: 0, trackId: 'gone', in: 0, out: 2 });
    const doc: Doc = {
      clips: [],
      tracks: [makeTrack('audio-only', 'audio')],
      selectedClipId: null,
      selectedClipIds: [],
      markers: []
    };
    const result = computePaste([entry(clip, 'video')], 0, doc);
    expect(result).toEqual([]);
  });

  it('clamps to avoid overlap with existing clips', () => {
    const existing = makeClip({ id: 'existing', trackStart: 2, in: 0, out: 3, trackId: 't1' });
    const clip = makeClip({ trackStart: 0, in: 0, out: 2, trackId: 't1' });
    const doc = emptyDoc([existing]);
    // Paste at 3 would overlap existing (3→5 vs existing 2→5); should be pushed after
    const result = computePaste([entry(clip)], 3, doc);
    expect(result).toHaveLength(1);
    expect(result[0].trackStart).toBeGreaterThanOrEqual(5); // after the existing clip
  });

  it('new ids are unique across multiple pasted clips', () => {
    const c1 = makeClip({ id: 'c1', trackStart: 0, in: 0, out: 1, trackId: 't1' });
    const c2 = makeClip({ id: 'c2', trackStart: 2, in: 0, out: 1, trackId: 't1' });
    const result = computePaste([entry(c1), entry(c2)], 0, emptyDoc());
    const ids = result.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('c1');
    expect(ids).not.toContain('c2');
  });

  it('preserves in/out/speed/gain/pitch from source clip', () => {
    const clip = makeClip({
      in: 1.5,
      out: 4.5,
      speed: 1.5,
      gain: 0.8,
      pitchSemitones: 7,
      trackStart: 0
    });
    const result = computePaste([entry(clip)], 0, emptyDoc());
    expect(result[0].in).toBe(1.5);
    expect(result[0].out).toBe(4.5);
    expect(result[0].speed).toBe(1.5);
    expect(result[0].gain).toBe(0.8);
    expect(result[0].pitchSemitones).toBe(7);
  });
});
