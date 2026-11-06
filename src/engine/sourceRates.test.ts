import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readSourceRates } from './exportBitrate.js';
const mocks = vi.hoisted(() => ({
  video: vi.fn(),
  audio: vi.fn(),
  dispose: vi.fn(),
  construct: vi.fn()
}));
vi.mock('mediabunny', () => ({
  Input: class {
    constructor() {
      mocks.construct();
    }
    getPrimaryVideoTrack = mocks.video;
    getPrimaryAudioTrack = mocks.audio;
    dispose = mocks.dispose;
  },
  BlobSource: class {},
  ALL_FORMATS: []
}));
function file(): File {
  return {} as File;
}
const track = (metadata: number | null, measured = 350_000) => ({
  getAverageBitrate: vi.fn().mockResolvedValue(metadata),
  computePacketStats: vi.fn().mockResolvedValue({ averageBitrate: measured })
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.video.mockResolvedValue(null);
  mocks.audio.mockResolvedValue(null);
});
describe('source bitrate probing', () => {
  it('uses valid metadata and shares concurrent probes for the same file', async () => {
    const video = track(400_000);
    mocks.video.mockResolvedValue(video);
    const source = file();
    const [a, b] = await Promise.all([readSourceRates(source), readSourceRates(source)]);
    expect(a).toEqual({ video: 400_000, audio: null, hasAudio: false });
    expect(b).toEqual(a);
    expect(mocks.video).toHaveBeenCalledTimes(1);
    expect(video.computePacketStats).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
  it.each([null, 0, -1, NaN, Infinity])(
    'measures packets when metadata is %s',
    async (metadata) => {
      mocks.video.mockResolvedValue(track(metadata));
      expect((await readSourceRates(file())).video).toBe(350_000);
    }
  );
  it('measures packets even when reading metadata throws', async () => {
    const video = track(null);
    video.getAverageBitrate.mockRejectedValue(new Error('bad metadata'));
    mocks.video.mockResolvedValue(video);
    expect((await readSourceRates(file())).video).toBe(350_000);
  });
  it('preserves video bitrate if audio track lookup fails', async () => {
    mocks.video.mockResolvedValue(track(400_000));
    mocks.audio.mockRejectedValue(new Error('bad audio metadata'));
    expect(await readSourceRates(file())).toEqual({ video: 400_000, audio: null, hasAudio: null });
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });
  it('distinguishes present audio with unreadable bitrate from absent audio', async () => {
    const audio = track(null);
    audio.computePacketStats.mockRejectedValue(new Error('unreadable packets'));
    mocks.audio.mockResolvedValue(audio);
    expect(await readSourceRates(file())).toEqual({ video: null, audio: null, hasAudio: true });
  });
  it('handles initialization failures and does not reuse results for relinked files', async () => {
    mocks.construct.mockImplementationOnce(() => {
      throw new Error('unreadable source');
    });
    expect(await readSourceRates(file())).toEqual({ video: null, audio: null, hasAudio: null });
    mocks.video.mockResolvedValue(track(900_000));
    expect((await readSourceRates(file())).video).toBe(900_000);
  });
});
