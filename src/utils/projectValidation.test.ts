import { describe, expect, it } from 'vitest';
import { validProjectData } from './projectValidation.js';

const project = () => ({
  tracks: [{ id: 'v', kind: 'video', name: 'Video', muted: false }],
  clips: [
    { id: 'c', sourceId: 'a', trackId: 'v', trackStart: 0, in: 0, out: 5, speed: 1, gain: 1 }
  ],
  assets: [
    { id: 'a', kind: 'image', name: '<img onerror=alert(1)>', duration: 5, width: 32, height: 32 }
  ],
  settings: { resolution: 'source', fps: 30, duration: 0 }
});

describe('project file validation', () => {
  it('accepts existing projects without pitch or optional settings and preserves plain-text names', () => {
    expect(validProjectData(project())).toBe(true);
    expect(validProjectData({ tracks: [], clips: [] })).toBe(true);
  });
  it.each(['in', 'out', 'trackStart', 'speed', 'gain'] as const)(
    'rejects non-finite %s',
    (field) => {
      const p = project();
      p.clips[0][field] = Infinity;
      expect(validProjectData(p)).toBe(false);
    }
  );
  it.each([0, -1])('rejects invalid speed %s', (speed) => {
    const p = project();
    p.clips[0].speed = speed;
    expect(validProjectData(p)).toBe(false);
  });
  it('rejects reversed trims and duplicate keyed clip/asset IDs', () => {
    const p = project();
    p.clips[0].in = 6;
    expect(validProjectData(p)).toBe(false);
    p.clips[0].in = 0;
    p.clips.push({ ...p.clips[0] });
    expect(validProjectData(p)).toBe(false);
    p.clips.pop();
    p.assets.push({ ...p.assets[0] });
    expect(validProjectData(p)).toBe(false);
  });
  it.each([
    null,
    { tracks: [null], clips: [] },
    { tracks: [], clips: [null] },
    { ...project(), settings: { fps: 0 } },
    { ...project(), settings: { fps: '30' } },
    { ...project(), settings: { duration: Infinity } },
    { ...project(), settings: { format: {} } },
    { ...project(), settings: { resolution: 'unknown' } },
    { ...project(), settings: { customWidth: 1 } },
    { ...project(), settings: { customHeight: 1e12 } },
    { ...project(), assets: [null] },
    { ...project(), tracks: [{ id: 'v', name: 5, kind: 'video', muted: false }] }
  ])('rejects malformed structures and render settings %#', (value) => {
    expect(validProjectData(value)).toBe(false);
  });

  describe('marker validation', () => {
    it('accepts projects with valid markers or omitted markers', () => {
      const p: Record<string, unknown> = project();
      p.markers = [
        { id: 'm1', time: 0, label: 'Start', color: 'cyan' },
        { id: 'm2', time: 3.5, label: 'Drop', color: 'yellow' },
        { id: 'm3', time: 10 }
      ];
      expect(validProjectData(p)).toBe(true);
      p.markers = [];
      expect(validProjectData(p)).toBe(true);
      delete p.markers;
      expect(validProjectData(p)).toBe(true);
    });

    it('rejects duplicate marker IDs', () => {
      const p: Record<string, unknown> = project();
      p.markers = [
        { id: 'm1', time: 1 },
        { id: 'm1', time: 2 }
      ];
      expect(validProjectData(p)).toBe(false);
    });

    it.each([
      'not-an-array',
      {},
      123,
      [null],
      [{ id: '', time: 1 }],
      [{ id: 123, time: 1 }],
      [{ id: 'm1', time: -1 }],
      [{ id: 'm1', time: Infinity }],
      [{ id: 'm1', time: NaN }],
      [{ id: 'm1', time: '1' }],
      [{ id: 'm1', time: 1, label: 123 }],
      [{ id: 'm1', time: 1, color: {} }]
    ])('rejects invalid markers %#', (invalidMarkers) => {
      const p: Record<string, unknown> = project();
      p.markers = invalidMarkers;
      expect(validProjectData(p)).toBe(false);
    });
  });
});

describe('project transform validation', () => {
  it('accepts legacy clips with no transform so schema migration can supply identity', () => {
    expect(validProjectData(project())).toBe(true);
  });

  it('accepts valid persisted transforms and rejects malformed values', () => {
    const p = project() as unknown as {
      clips: Array<{
        transform?: {
          x: number;
          y: number;
          scaleX: number;
          scaleY: number;
          rotation: number;
          flipX: boolean;
          flipY: boolean;
        };
      }>;
    };
    p.clips[0].transform = {
      x: 0.25,
      y: 0.6,
      scaleX: 1.4,
      scaleY: 0.8,
      rotation: -32,
      flipX: false,
      flipY: false
    };
    expect(validProjectData(p)).toBe(true);
    p.clips[0].transform.scaleX = 0;
    expect(validProjectData(p)).toBe(false);
    p.clips[0].transform.scaleX = 1.4;
    p.clips[0].transform.x = Infinity;
    expect(validProjectData(p)).toBe(false);
  });
});
