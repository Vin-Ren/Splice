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
});
