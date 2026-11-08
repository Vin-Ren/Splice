import { describe, it, expect } from 'vitest';
import {
  canSplit,
  resolveCut,
  resolveTrim,
  timelineSnapTargets,
  snapPlacement,
  fitZoom,
  rulerInterval,
  findMarkerNear,
  nextMarker,
  prevMarker,
  snapToMarker,
  MARKER_COLORS
} from './editing.js';
import { doc, docReducer, dispatch } from '../state/document.svelte.js';
import {
  getTimelineEnd,
  getLoopRange,
  getPlaybackBounds,
  getPreviousNavigationMarker,
  seek,
  loopBetweenMarkers,
  getLoopEndpoint,
  canSetLoopEndpoint,
  setLoopEndpoint,
  ui
} from '../state/ui.svelte.js';
import type { Clip, Asset, Marker, Doc } from './helpers.js';
const c = {
  id: 'c',
  sourceId: 'a',
  trackId: 't',
  trackStart: 2,
  in: 2,
  out: 12,
  speed: 2,
  gain: 1
} as Clip;
const asset = { id: 'a', kind: 'video', duration: 20 } as Asset;
describe('editing rules', () => {
  it('collects timeline targets across tracks while excluding all moving clips', () => {
    const other = { ...c, id: 'other', trackId: 'other', trackStart: 20 };
    expect(timelineSnapTargets([c, other], [{ id: 'm', time: 9 } as Marker], 15, [c.id])).toEqual([
      0, 15, 9, 20, 25
    ]);
    expect(timelineSnapTargets([c], [], undefined, [c.id])).toEqual([0]);
  });
  it.each([40, 160, 320])('snaps placement by the nearest valid edge at zoom %s', (zoom) => {
    expect(snapPlacement(5 + 6 / zoom, 2, [5], zoom)).toEqual({ value: 5, snap: 5 });
    expect(snapPlacement(5 + 6 / zoom, 2, [7], zoom)).toEqual({ value: 5, snap: 7 });
    expect(snapPlacement(5 + 11 / zoom, 2, [5], zoom).snap).toBeNull();
    expect(snapPlacement(5 + 6 / zoom, 2, [5], zoom, true).snap).toBeNull();
    expect(snapPlacement(0, 2, [1.9], zoom).value).toBeGreaterThanOrEqual(0);
  });
  it('snaps blade cuts to other tracks without snapping to its own edges', () => {
    const other = { ...c, id: 'other', trackId: 'other', trackStart: 4 };
    const result = resolveCut(c, 4.1, 0, 40, false, [], [c, other]);
    expect(result.value).toBe(4);
    expect(result.snapTarget).toBe('clip');
    expect(resolveCut(c, 4.1, 0, 40, true, [], [other]).snapped).toBe(false);
    expect(resolveCut(c, 2.1, 0, 40, false, [], [c]).snapped).toBe(false);
  });
  it('enforces minimum split pieces with numerical tolerance', () => {
    expect(canSplit(c, 2.1)).toBe(true);
    expect(canSplit(c, 2.09)).toBe(false);
    expect(canSplit(c, 6.9)).toBe(true);
    expect(canSplit(c, 6.91)).toBe(false);
    expect(canSplit(c, NaN)).toBe(false);
  });
  it.each([2, 40, 320])('uses a screen-space snap radius at zoom %s', (zoom) => {
    expect(resolveCut(c, 4 + 5 / zoom, 4, zoom).snapped).toBe(true);
    expect(resolveCut(c, 4 + 11 / zoom, 4, zoom).snapped).toBe(false);
    expect(resolveCut(c, 4 + 5 / zoom, 4, zoom, true).snapped).toBe(false);
    expect(resolveCut(c, 4, 2, zoom).snapped).toBe(false);
  });
  it('snaps blade cut to markers within screen threshold', () => {
    const markers: Marker[] = [
      { id: 'm1', time: 5, label: 'Chorus', color: 'cyan' },
      { id: 'm2', time: 6, label: 'Solo', color: 'yellow' }
    ];
    // Zoom 20 -> 10px is 0.5s
    // Cut near m1 (5.2s -> distance 0.2s = 4px <= 10px)
    const res1 = resolveCut(c, 5.2, 0, 20, false, markers);
    expect(res1.snapped).toBe(true);
    expect(res1.value).toBe(5);
    expect(res1.snapTarget).toBe('marker');
    expect(res1.marker?.label).toBe('Chorus');

    // Bypass with Alt
    const resBypass = resolveCut(c, 5.2, 0, 20, true, markers);
    expect(resBypass.snapped).toBe(false);
    expect(resBypass.value).toBe(5.2);

    // Closer to marker than playhead
    const markers2: Marker[] = [{ id: 'm3', time: 4.8, label: 'Beat', color: 'purple' }];
    const resCloser = resolveCut(c, 4.9, 4.6, 20, false, markers2);
    expect(resCloser.snapped).toBe(true);
    expect(resCloser.value).toBe(4.8);
    expect(resCloser.snapTarget).toBe('marker');

    // Closer to playhead than marker
    const resPlayhead = resolveCut(c, 4.65, 4.6, 20, false, markers2);
    expect(resPlayhead.snapped).toBe(true);
    expect(resPlayhead.value).toBe(4.6);
    expect(resPlayhead.snapTarget).toBe('playhead');
  });
  it('converts left trim into source time and pins the right edge', () => {
    const r = resolveTrim(c, asset, [], 'l', 3)!;
    expect(r.clip.in).toBe(4);
    expect(r.clip.out).toBe(12);
    expect(r.clip.trackStart).toBe(3);
  });
  it('bounds video at its source and neighbors', () => {
    expect(resolveTrim(c, asset, [], 'l', -5)!.value).toBe(1);
    expect(resolveTrim(c, asset, [], 'r', 50)!.value).toBe(11);
    expect(resolveTrim(c, asset, [{ ...c, id: 'neighbor', trackStart: 8 }], 'r', 50)!.value).toBe(
      8
    );
  });
  it('filters impossible snap targets and chooses the first on a tie', () => {
    expect(resolveTrim(c, asset, [], 'r', 11, [12], 1, false)!.snap).toBe(null);
    expect(resolveTrim(c, asset, [], 'r', 5, [4.9, 5.1], 40, false)!.snap).toBe(4.9);
  });
  it.each([40, 160, 320])(
    'snaps trims to clip starts and ends across tracks at zoom %s',
    (zoom) => {
      const other = { ...c, id: 'other', trackId: 'other-track', trackStart: 4, in: 0, out: 4 };
      for (const edge of ['l', 'r'] as const) {
        for (const target of [4, 6]) {
          const result = resolveTrim(
            c,
            asset,
            [c, other],
            edge,
            target + 6 / zoom,
            [],
            zoom,
            false
          )!;
          expect(result.value).toBe(target);
          expect(result.snap).toBe(target);
        }
      }
      expect(
        resolveTrim(c, asset, [c, other], 'r', 6 + 11 / zoom, [], zoom, false)!.snap
      ).toBeNull();
      expect(resolveTrim(c, asset, [c, other], 'r', 6 + 6 / zoom, [], zoom, true)!.snap).toBeNull();
      expect(resolveTrim(c, asset, [c], 'r', 7 - 6 / zoom, [], zoom, false)!.snap).toBeNull();
    }
  );
  it('keeps cross-track trim targets within source and same-track collision limits', () => {
    const other = { ...c, id: 'other', trackId: 'other-track', trackStart: 12 };
    expect(resolveTrim(c, asset, [other], 'r', 12, [], 40, false)!.snap).toBeNull();
    const neighbor = { ...c, id: 'neighbor', trackStart: 8 };
    expect(
      resolveTrim(c, asset, [neighbor, { ...other, trackStart: 8.1 }], 'r', 8.1, [], 40, false)!
        .value
    ).toBe(8);
  });
  it('extends images without a media tail limit', () => {
    expect(resolveTrim(c, { ...asset, kind: 'image' }, [], 'r', 100)!.value).toBe(100);
    expect(resolveTrim(c, { ...asset, kind: 'image' }, [], 'l', 1)!.clip.in).toBe(c.in);
  });
  it('fits long and narrow timelines with padding', () => {
    for (const duration of [30, 1800, 36000])
      for (const width of [50, 292, 1200])
        expect(fitZoom(width, duration) * duration + 28).toBeLessThanOrEqual(width + 1e-8);
    expect(fitZoom(1000, 0)).toBe(320);
  });
});

it('keeps ruler spacing readable at extreme zoom levels', () => {
  for (const zoom of [0.00001, 0.001, 0.01, 1, 40, 320])
    expect(rulerInterval(zoom) * zoom).toBeGreaterThanOrEqual(84 - 1e-8);
});

describe('marker editing utilities', () => {
  const sampleMarkers: Marker[] = [
    { id: 'm1', time: 1.0, label: 'Intro', color: 'cyan' },
    { id: 'm2', time: 4.5, label: 'Verse', color: 'yellow' },
    { id: 'm3', time: 8.0, label: 'Chorus', color: 'purple' }
  ];

  it('exposes defined marker color palette', () => {
    expect(MARKER_COLORS).toEqual(['cyan', 'yellow', 'green', 'purple', 'blue', 'orange']);
  });

  describe('findMarkerNear', () => {
    it('finds marker within tolerance', () => {
      expect(findMarkerNear(sampleMarkers, 1.05, 0.1)?.id).toBe('m1');
      expect(findMarkerNear(sampleMarkers, 4.48, 0.05)?.id).toBe('m2');
      expect(findMarkerNear(sampleMarkers, 4.4, 0.05)).toBeNull();
    });

    it('returns null on empty list or non-finite time', () => {
      expect(findMarkerNear([], 1.0)).toBeNull();
      expect(findMarkerNear(sampleMarkers, NaN)).toBeNull();
    });
  });

  describe('nextMarker', () => {
    it('finds next marker ahead of playhead', () => {
      expect(nextMarker(sampleMarkers, 0)?.id).toBe('m1');
      expect(nextMarker(sampleMarkers, 1.0)?.id).toBe('m2');
      expect(nextMarker(sampleMarkers, 5.0)?.id).toBe('m3');
      expect(nextMarker(sampleMarkers, 8.0)).toBeNull();
      expect(nextMarker(sampleMarkers, 10.0)).toBeNull();
    });

    it('handles unsorted input correctly', () => {
      const unsorted = [sampleMarkers[2], sampleMarkers[0], sampleMarkers[1]];
      expect(nextMarker(unsorted, 2.0)?.id).toBe('m2');
    });
  });

  describe('prevMarker', () => {
    it('skips the current marker within playback tolerance and supports precise lookups', () => {
      expect(prevMarker(sampleMarkers, 8.03)?.id).toBe('m2');
      expect(prevMarker(sampleMarkers, 8.1)?.id).toBe('m2');
      expect(prevMarker(sampleMarkers, 8.101)?.id).toBe('m3');
      expect(prevMarker(sampleMarkers, 1.03)).toBeNull();
      expect(prevMarker(sampleMarkers, 8.03, 1e-9)?.id).toBe('m3');
      expect(prevMarker([], 8.03)).toBeNull();
      expect(prevMarker(sampleMarkers, NaN)).toBeNull();
    });
    it('finds previous marker behind playhead', () => {
      expect(prevMarker(sampleMarkers, 10.0)?.id).toBe('m3');
      expect(prevMarker(sampleMarkers, 8.0)?.id).toBe('m2');
      expect(prevMarker(sampleMarkers, 4.0)?.id).toBe('m1');
      expect(prevMarker(sampleMarkers, 1.0)).toBeNull();
      expect(prevMarker(sampleMarkers, 0.5)).toBeNull();
    });
  });

  describe('snapToMarker', () => {
    it('snaps within pixel threshold and respects zoom', () => {
      // at zoom = 20, 10px threshold = 0.5 seconds
      const res1 = snapToMarker(4.3, sampleMarkers, 20, 10);
      expect(res1.snapped).toBe(true);
      expect(res1.value).toBe(4.5);
      expect(res1.marker?.id).toBe('m2');

      // at zoom = 20, distance 0.7s > 0.5s threshold
      const res2 = snapToMarker(3.8, sampleMarkers, 20, 10);
      expect(res2.snapped).toBe(false);
      expect(res2.value).toBe(3.8);

      // bypass disables snapping
      const resBypass = snapToMarker(4.3, sampleMarkers, 20, 10, true);
      expect(resBypass.snapped).toBe(false);
      expect(resBypass.value).toBe(4.3);
    });
  });
});

describe('document marker actions', () => {
  const initialDoc: Doc = {
    clips: [],
    tracks: [{ id: 't1', name: 'Track 1', kind: 'video', muted: false }],
    selectedClipId: null,
    selectedClipIds: [],
    markers: []
  };

  it('adds markers, sorts chronologically, and defaults color', () => {
    let d = docReducer(initialDoc, {
      type: 'ADD_MARKER',
      id: 'm-mid',
      time: 5,
      label: 'Middle'
    });
    expect(d.markers).toHaveLength(1);
    expect(d.markers[0]).toEqual({
      id: 'm-mid',
      time: 5,
      label: 'Middle',
      color: 'cyan'
    });

    // Add earlier marker
    d = docReducer(d, {
      type: 'ADD_MARKER',
      id: 'm-early',
      time: 1,
      label: 'Early',
      color: 'yellow'
    });
    expect(d.markers.map((m) => m.id)).toEqual(['m-early', 'm-mid']);

    // Clamps negative time to 0
    d = docReducer(d, {
      type: 'ADD_MARKER',
      id: 'm-zero',
      time: -3,
      label: 'Zero'
    });
    expect(d.markers[0].time).toBe(0);
    expect(d.markers[0].id).toBe('m-zero');
  });

  it('automatically distributes colors and reuses deleted colors without changing explicit choices', () => {
    let d = initialDoc;
    for (let i = 0; i < MARKER_COLORS.length + 1; i++)
      d = docReducer(d, { type: 'ADD_MARKER', id: `auto-${i}`, time: i });
    expect(d.markers.map((m) => m.color)).toEqual([...MARKER_COLORS, 'cyan']);
    d = docReducer(d, { type: 'DELETE_MARKER', id: 'auto-1' });
    d = docReducer(d, { type: 'ADD_MARKER', id: 'replacement', time: 8 });
    expect(d.markers.find((m) => m.id === 'replacement')?.color).toBe('yellow');
    d = docReducer(d, { type: 'ADD_MARKER', id: 'explicit', time: 9, color: 'purple' });
    expect(d.markers.find((m) => m.id === 'explicit')?.color).toBe('purple');
  });

  it('migrates legacy red markers to blue without losing timing or labels', () => {
    const legacy = { id: 'legacy', time: 4, label: 'Note', color: 'red' };
    const reset = docReducer(initialDoc, {
      type: 'RESET',
      doc: { ...initialDoc, markers: [legacy] } as unknown as Doc
    });
    expect(reset.markers[0]).toEqual({ ...legacy, color: 'blue' });
  });

  it('updates marker label, color, and position with chronological sorting', () => {
    let d = docReducer(initialDoc, {
      type: 'ADD_MARKER',
      id: 'm1',
      time: 2,
      label: 'Old'
    });
    d = docReducer(d, {
      type: 'ADD_MARKER',
      id: 'm2',
      time: 6,
      label: 'Second'
    });

    d = docReducer(d, {
      type: 'UPDATE_MARKER',
      id: 'm1',
      label: 'New Label',
      color: 'purple',
      time: 10
    });

    expect(d.markers[1].id).toBe('m1');
    expect(d.markers[1].label).toBe('New Label');
    expect(d.markers[1].color).toBe('purple');
    expect(d.markers[1].time).toBe(10);
    expect(d.markers[0].id).toBe('m2');
  });

  it('moves marker position interactively', () => {
    let d = docReducer(initialDoc, {
      type: 'ADD_MARKER',
      id: 'm1',
      time: 3
    });
    d = docReducer(d, {
      type: 'MOVE_MARKER',
      id: 'm1',
      time: 7.5
    });
    expect(d.markers[0].time).toBe(7.5);

    // Negative moves clamped to 0
    d = docReducer(d, {
      type: 'MOVE_MARKER',
      id: 'm1',
      time: -4
    });
    expect(d.markers[0].time).toBe(0);
  });

  it('deletes marker by id and clears all markers', () => {
    let d = docReducer(initialDoc, { type: 'ADD_MARKER', id: 'm1', time: 1 });
    d = docReducer(d, { type: 'ADD_MARKER', id: 'm2', time: 2 });
    expect(d.markers).toHaveLength(2);

    d = docReducer(d, { type: 'DELETE_MARKER', id: 'm1' });
    expect(d.markers).toHaveLength(1);
    expect(d.markers[0].id).toBe('m2');

    d = docReducer(d, { type: 'CLEAR_MARKERS' });
    expect(d.markers).toEqual([]);
  });

  it('preserves or initializes markers on RESET', () => {
    const d1 = docReducer(initialDoc, {
      type: 'RESET',
      doc: {
        ...initialDoc,
        markers: [{ id: 'm1', time: 3, label: 'Saved', color: 'green' }]
      }
    });
    expect(d1.markers).toHaveLength(1);
    expect(d1.markers[0].label).toBe('Saved');

    // RESET without markers field defaults to empty array
    const legacyDoc: Partial<Doc> = { ...initialDoc };
    delete legacyDoc.markers;
    const d2 = docReducer(initialDoc, { type: 'RESET', doc: legacyDoc as Doc });
    expect(d2.markers).toEqual([]);
  });

  it('extends getTimelineEnd when markers exist beyond clip content', () => {
    dispatch({ type: 'RESET', doc: initialDoc });
    const before = getTimelineEnd();
    dispatch({ type: 'ADD_MARKER', id: 'm-far', time: 75, label: 'End Marker' });
    expect(getTimelineEnd()).toBeGreaterThanOrEqual(75);
    dispatch({ type: 'DELETE_MARKER', id: 'm-far' });
    expect(getTimelineEnd()).toBe(before);
  });

  it('resolves reversed loop endpoints and safely ignores collapsed or deleted ranges', () => {
    dispatch({ type: 'RESET', doc: initialDoc });
    dispatch({ type: 'ADD_MARKER', id: 'a', time: 2 });
    dispatch({ type: 'ADD_MARKER', id: 'b', time: 8 });
    loopBetweenMarkers(doc.markers[1], doc.markers[0]);
    expect(ui.playhead).toBe(2);
    expect(ui.loop).toBe(true);
    expect(getLoopRange()).toEqual({ start: 2, end: 8 });
    expect(getPlaybackBounds()).toEqual({ start: 2, end: 8 });
    dispatch({ type: 'MOVE_MARKER', id: 'a', time: 10 });
    expect(getLoopRange()).toEqual({ start: 8, end: 10 });
    dispatch({ type: 'MOVE_MARKER', id: 'a', time: 8 });
    expect(getLoopRange()).toBeNull();
    expect(getPlaybackBounds()).toEqual({ start: 0, end: getTimelineEnd() });
    dispatch({ type: 'DELETE_MARKER', id: 'b' });
    expect(getLoopRange()).toBeNull();
    dispatch({ type: 'UNDO' });
    dispatch({ type: 'MOVE_MARKER', id: 'a', time: 2 });
    expect(getLoopRange()).toEqual({ start: 2, end: 8 });
    ui.loopMarkerIds = null;
    ui.loop = false;
  });

  it('builds a nonadjacent loop in either order and preserves transport state', () => {
    dispatch({ type: 'RESET', doc: initialDoc });
    for (const time of [2, 4, 6, 12]) dispatch({ type: 'ADD_MARKER', id: `loop-${time}`, time });
    const [a, b, , d] = doc.markers;
    ui.loopMarkerIds = null;
    ui.pendingLoopEndpoint = null;
    ui.loop = false;
    ui.playing = false;
    seek(0);
    setLoopEndpoint(d, 'end');
    expect(getLoopEndpoint('end')?.id).toBe(d.id);
    expect(getLoopRange()).toBeNull();
    expect(canSetLoopEndpoint(d, 'start')).toBe(false);
    setLoopEndpoint(a, 'start');
    expect(getLoopRange()).toEqual({ start: 2, end: 12 });
    expect(ui.playing).toBe(false);
    expect(ui.playhead).toBe(2);
    expect(ui.pendingLoopEndpoint).toBeNull();
    ui.playing = true;
    setLoopEndpoint(b, 'start');
    expect(getLoopRange()).toEqual({ start: 4, end: 12 });
    expect(ui.playing).toBe(true);
    expect(ui.playhead).toBe(4);
    ui.loop = false;
    expect(getLoopEndpoint('end')?.id).toBe(d.id);
    dispatch({ type: 'MOVE_MARKER', id: d.id, time: 20 });
    expect(getLoopRange()).toEqual({ start: 4, end: 20 });
    ui.loopMarkerIds = null;
    ui.playing = false;
    setLoopEndpoint(a, 'start');
    dispatch({ type: 'DELETE_MARKER', id: a.id });
    expect(getLoopEndpoint('start')).toBeUndefined();
    setLoopEndpoint(d, 'end');
    expect(getLoopRange()).toBeNull();
    expect(ui.pendingLoopEndpoint).toEqual({ id: d.id, edge: 'end' });
    ui.pendingLoopEndpoint = null;
    ui.loop = false;
  });

  it('skips the last marker jump as playback advances, including faster rates', () => {
    dispatch({ type: 'RESET', doc: initialDoc });
    for (const time of [0, 5, 10, 20]) dispatch({ type: 'ADD_MARKER', id: `nav-${time}`, time });
    ui.playing = true;
    seek(10);
    ui.playhead = 11.2;
    expect(getPreviousNavigationMarker()?.time).toBe(5);
    seek(5);
    ui.playhead = 6.2;
    expect(getPreviousNavigationMarker()?.time).toBe(0);
    ui.playbackRate = 4;
    seek(10);
    ui.playhead = 14;
    expect(getPreviousNavigationMarker()?.time).toBe(5);
    seek(15);
    expect(ui.markerNavigationAnchorId).toBeNull();
    expect(getPreviousNavigationMarker()?.time).toBe(10);
    ui.playing = false;
    ui.playbackRate = 1;
    ui.markerNavigationAnchorId = null;
  });

  it('groups marker dragging into one undo step and restores canceled drags', () => {
    dispatch({
      type: 'RESET',
      doc: {
        ...initialDoc,
        markers: [{ id: 'm-drag', time: 1, label: 'Drag', color: 'cyan' }]
      }
    });

    dispatch({ type: 'BEGIN_MARKER_DRAG' });
    dispatch({ type: 'MOVE_MARKER', id: 'm-drag', time: 2 });
    dispatch({ type: 'MOVE_MARKER', id: 'm-drag', time: 3 });
    dispatch({ type: 'COMMIT_MARKER_DRAG' });
    expect(doc.markers[0].time).toBe(3);

    dispatch({ type: 'UNDO' });
    expect(doc.markers[0].time).toBe(1);
    dispatch({ type: 'REDO' });
    expect(doc.markers[0].time).toBe(3);

    dispatch({ type: 'BEGIN_MARKER_DRAG' });
    dispatch({ type: 'MOVE_MARKER', id: 'm-drag', time: 6 });
    dispatch({ type: 'CANCEL_MARKER_DRAG' });
    expect(doc.markers[0].time).toBe(3);
  });
});

describe('new track moves and audio separation', () => {
  const video: Asset = {
    id: 'a-separate',
    name: 'voice.webm',
    kind: 'video',
    duration: 10,
    width: 320,
    height: 240
  };
  const original: Clip = {
    id: 'v-separate',
    sourceId: video.id,
    trackId: 'video-separate',
    trackStart: 3,
    in: 1,
    out: 7,
    speed: 1.5,
    gain: 0.6,
    pitchSemitones: 2
  };
  const before: Doc = {
    tracks: [{ id: original.trackId, kind: 'video', name: 'Video', muted: false }],
    clips: [original],
    selectedClipId: original.id,
    selectedClipIds: [original.id],
    markers: []
  };
  it('separates audio without changing timing or doubling sound; one undo restores it', () => {
    dispatch({ type: 'RESET', doc: before });
    dispatch({ type: 'SEPARATE_AUDIO', clipId: original.id, asset: video });
    expect(doc.tracks).toHaveLength(2);
    expect(doc.clips[0].audioDisabled).toBe(true);
    const audio = doc.clips[1];
    expect(audio).toMatchObject({
      ...original,
      id: audio.id,
      trackId: doc.tracks[1].id,
      audioDisabled: false
    });
    expect(doc.tracks[1].kind).toBe('audio');
    const again = docReducer(
      { ...before, clips: [{ ...original, audioDisabled: true }] },
      { type: 'SEPARATE_AUDIO', clipId: original.id, asset: video }
    );
    expect(again.clips).toHaveLength(1);
    dispatch({ type: 'UNDO' });
    expect(doc.clips).toEqual(before.clips);
    expect(doc.tracks).toEqual(before.tracks);
    dispatch({ type: 'REDO' });
    expect(doc.clips).toHaveLength(2);
  });
  it('rejects offline sources and clips already on audio tracks', () => {
    expect(
      docReducer(before, {
        type: 'SEPARATE_AUDIO',
        clipId: original.id,
        asset: { ...video, missing: true }
      })
    ).toBe(before);
    const audioDoc: Doc = { ...before, tracks: [{ ...before.tracks[0], kind: 'audio' }] };
    expect(
      docReducer(audioDoc, { type: 'SEPARATE_AUDIO', clipId: original.id, asset: video })
    ).toBe(audioDoc);
  });
  it('creates a track from the pre-drag layout and undoes the full gesture', () => {
    const neighbor = { ...original, id: 'neighbor', trackStart: 10 };
    const base = { ...before, clips: [original, neighbor] };
    dispatch({ type: 'RESET', doc: base });
    dispatch({ type: 'BEGIN' });
    dispatch({ type: 'MOVE', clipId: original.id, newStart: 10, baseClips: base.clips });
    dispatch({ type: 'CREATE_TRACK_AND_MOVE', clipId: original.id, t: 5, baseClips: base.clips });
    expect(doc.tracks).toHaveLength(2);
    expect(doc.clips[0]).toMatchObject({ ...original, trackStart: 5, trackId: doc.tracks[1].id });
    expect(doc.clips[1]).toEqual(neighbor);
    dispatch({ type: 'UNDO' });
    expect(doc.clips).toEqual(base.clips);
    expect(doc.tracks).toEqual(base.tracks);
  });
});

describe('audio track reuse and source bounds', () => {
  const video: Asset = {
    id: 'av',
    name: 'source.webm',
    kind: 'video',
    duration: 20,
    audioDuration: 12,
    width: 320,
    height: 180
  };
  const clip: Clip = {
    id: 'v',
    sourceId: 'av',
    trackId: 'v1',
    trackStart: 5,
    in: 2,
    out: 10,
    speed: 2,
    gain: 1,
    leftGain: 0.5,
    rightGain: 1.5
  };
  const base: Doc = {
    tracks: [
      { id: 'v1', name: 'Video', kind: 'video', muted: false },
      { id: 'a1', name: 'Near', kind: 'audio', muted: false },
      { id: 'a2', name: 'Far', kind: 'audio', muted: false }
    ],
    clips: [clip],
    selectedClipId: clip.id,
    selectedClipIds: [clip.id],
    markers: []
  };
  it('reuses the nearest free track and preserves both channel levels', () => {
    const result = docReducer(base, { type: 'SEPARATE_AUDIO', clipId: clip.id, asset: video });
    expect(result.tracks).toHaveLength(3);
    expect(result.clips[1]).toMatchObject({
      trackId: 'a1',
      trackStart: 5,
      in: 2,
      out: 10,
      speed: 2,
      leftGain: 0.5,
      rightGain: 1.5
    });
  });
  it('skips overlaps, permits touching boundaries, and preserves mute state', () => {
    const occupied = { ...clip, id: 'other', trackId: 'a1', trackStart: 8 };
    const result = docReducer(
      { ...base, clips: [clip, occupied] },
      { type: 'SEPARATE_AUDIO', clipId: clip.id, asset: video }
    );
    expect(result.clips[2].trackId).toBe('a2');
    expect(result.clips[1]).toEqual(occupied);
    const touching = docReducer(
      { ...base, clips: [clip, { ...occupied, trackStart: 9 }] },
      { type: 'SEPARATE_AUDIO', clipId: clip.id, asset: video }
    );
    expect(touching.clips[2].trackId).toBe('a1');
    const muted = {
      ...base,
      tracks: base.tracks.map((t) => ({ ...t, muted: t.kind === 'video' }))
    };
    const added = docReducer(muted, { type: 'SEPARATE_AUDIO', clipId: clip.id, asset: video });
    expect(added.tracks).toHaveLength(4);
    expect(added.tracks[3].muted).toBe(true);
  });
  it('recovers audio past the original cut, bounded by the actual stream and speed', () => {
    const result = resolveTrim(clip, video, [clip], 'r', 100, [], 1, true, true);
    expect(result?.clip.out).toBe(12);
    expect(result?.value).toBe(10);
    expect(resolveTrim(clip, video, [clip], 'r', 100)?.clip.out).toBe(20);
  });
  it('undoes and redoes channel adjustments and preserves them through a cut', () => {
    dispatch({ type: 'RESET', doc: base });
    dispatch({ type: 'BEGIN' });
    dispatch({ type: 'CHANNEL_GAIN', channel: 'leftGain', v: 0 });
    dispatch({ type: 'CHANNEL_GAIN', channel: 'leftGain', v: 0.25 });
    expect(doc.clips[0].leftGain).toBe(0.25);
    dispatch({ type: 'UNDO' });
    expect(doc.clips[0].leftGain).toBe(0.5);
    dispatch({ type: 'REDO' });
    expect(doc.clips[0].leftGain).toBe(0.25);
    dispatch({ type: 'SPLIT', clipId: clip.id, t: 7 });
    expect(doc.clips.map((c) => c.leftGain)).toEqual([0.25, 0.25]);
  });
});
