import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeExport } from './exportPipeline.js';
import { ExportError } from './exportErrors.js';
import type { ExportPlan } from './exportPlan.js';
import type { ExportDestination } from './exportDestinations.js';
import { BufferTarget } from 'mediabunny';
const { native, software } = vi.hoisted(() => ({ native: vi.fn(), software: vi.fn() }));
vi.mock('./nativeExport.js', () => ({ executeNative: native }));
vi.mock('./exportWorker.js', () => ({ executeInWorker: async () => false }));
vi.mock('./exportAudio.js', () => ({ exportAudioWindows: async function* () {} }));
vi.mock('./exportAac.js', () => ({ ensureAac: async () => {} }));
vi.mock('./Exporter.js', () => ({ ensureAac: async () => {}, executeSoftwareMp4: software }));
function fixtures() {
  const plan = {
    snapshot: {
      clips: [],
      settings: { fps: 30 },
      width: 320,
      height: 180,
      totalDuration: 1,
      filename: 'export'
    },
    video: 'composite',
    audio: 'omit',
    container: 'mp4',
    candidates: [
      { codec: 'avc', container: 'mp4', hardware: true },
      { codec: 'avc', container: 'mp4', hardware: false }
    ]
  } as unknown as ExportPlan;
  const destination = {
    disk: true,
    sizeBytes: 1,
    capacity: 100,
    open: vi.fn(async () => new BufferTarget()),
    accountPayload: vi.fn(),
    writeChunk: vi.fn(),
    abort: vi.fn(async () => {}),
    commit: vi.fn(async () => ({ kind: 'saved' as const, filename: 'export.mp4', sizeBytes: 1 }))
  } satisfies ExportDestination;
  const options = {
    signal: new AbortController().signal,
    audioBuffers: new Map(),
    onProgress: vi.fn(),
    worker: false
  };
  return { plan, destination, options };
}
beforeEach(() => {
  native.mockReset();
  software.mockReset();
});
describe('export attempt ownership', () => {
  it.each([false, true])(
    'logs stage timings and destination commit for software=%s',
    async (isSoftware) => {
      const { plan, destination, options } = fixtures();
      const selectedPlan = {
        ...plan,
        candidates: [{ ...plan.candidates[0], software: isSoftware }]
      };
      const logs: string[] = [];
      if (isSoftware) {
        software.mockImplementationOnce(async (opts) => {
          opts.onTiming('Source frame decode wait (summed)', 24.25);
          opts.onTiming('Canvas composition (draw calls)', 4.125);
          opts.onTiming('Canvas pixel readback', 2.5);
          opts.onTiming('Software video encoding', 8.75);
        });
      } else {
        native.mockImplementationOnce(async (_plan, _candidate, _target, _disk, execution) => {
          execution.onTiming('Source frame decode wait (summed)', 24.25);
          execution.onTiming('Canvas composition (draw calls)', 4.125);
        });
      }
      await executeExport(selectedPlan, destination, {
        ...options,
        onLog: (line) => logs.push(line)
      });
      expect(logs).toContain('Source frame decode wait (summed): 24.3 ms');
      expect(logs).toContain('Canvas composition (draw calls): 4.1 ms');
      expect(logs.some((line) => line.includes('Concurrent stages may overlap'))).toBe(true);
      expect(logs.some((line) => line.startsWith('Render attempt wall time'))).toBe(true);
      expect(logs.some((line) => line.startsWith('Destination commit/download preparation'))).toBe(
        true
      );
      if (isSoftware) {
        expect(logs).toContain('Canvas pixel readback: 2.5 ms');
        expect(logs).toContain('Software video encoding: 8.8 ms');
      }
      expect(destination.commit).toHaveBeenCalledOnce();
    }
  );
  it('retries codec failures with fresh transactions and commits once', async () => {
    const { plan, destination, options } = fixtures();
    native
      .mockRejectedValueOnce(new ExportError('codec', 'hardware rejected'))
      .mockResolvedValueOnce(undefined);
    await expect(executeExport(plan, destination, options)).resolves.toMatchObject({
      kind: 'saved'
    });
    expect(destination.open).toHaveBeenCalledTimes(2);
    expect(destination.abort).toHaveBeenCalledOnce();
    expect(destination.commit).toHaveBeenCalledOnce();
  });
  it('never retries disk, quota, permission or size failures as codec alternatives', async () => {
    for (const code of ['destination', 'size-limit'] as const) {
      native.mockReset();
      const { plan, destination, options } = fixtures();
      native.mockRejectedValue(new ExportError(code, 'full'));
      await expect(executeExport(plan, destination, options)).rejects.toMatchObject({ code });
      expect(native).toHaveBeenCalledOnce();
      expect(destination.commit).not.toHaveBeenCalled();
    }
  });
  it('exhausts explicit MP4 without attempting WebM', async () => {
    const { plan, destination, options } = fixtures();
    native.mockRejectedValue(new ExportError('codec', 'rejected'));
    await expect(executeExport(plan, destination, options)).rejects.toMatchObject({
      code: 'codec'
    });
    expect(native).toHaveBeenCalledTimes(2);
    expect(destination.commit).not.toHaveBeenCalled();
    expect(native.mock.calls.every((call) => call[0].container === 'mp4')).toBe(true);
  });
  it('cancellation before commit aborts; cancellation after successful commit cannot undo saved', async () => {
    const first = fixtures(),
      controller = new AbortController();
    native.mockImplementationOnce(async () => controller.abort());
    await expect(
      executeExport(first.plan, first.destination, { ...first.options, signal: controller.signal })
    ).rejects.toMatchObject({ code: 'canceled' });
    expect(first.destination.commit).not.toHaveBeenCalled();
    const second = fixtures(),
      late = new AbortController();
    native.mockResolvedValue(undefined);
    await expect(
      executeExport(second.plan, second.destination, {
        ...second.options,
        signal: late.signal,
        onCommit: () => late.abort()
      })
    ).resolves.toMatchObject({ kind: 'saved' });
  });
});
