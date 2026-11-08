import { Output, BufferTarget, Mp4OutputFormat, WebMOutputFormat, CanvasSource } from 'mediabunny';
import { checkExport } from './exportErrors.js';
export interface EncoderCandidate {
  container: 'mp4' | 'webm';
  codec: 'avc' | 'vp9' | 'vp8' | 'av1';
  hardware: boolean;
  software?: boolean;
}
// Session memory only: upgrades and previously rejected hardware are reconsidered on reload.
const probes = new Map<string, Promise<boolean>>();
export function recheckExportPerformance() {
  probes.clear();
}
export async function probeVideo(
  candidate: EncoderCandidate,
  width: number,
  height: number,
  fps: number,
  bitrate: number,
  signal?: AbortSignal,
  executionPath = 'main'
) {
  checkExport(signal);
  const key = JSON.stringify([
    'mediabunny-1.46',
    executionPath,
    candidate,
    width,
    height,
    fps,
    bitrate
  ]);
  let pending = probes.get(key);
  if (!pending) {
    pending = (async () => {
      const output = new Output({
        target: new BufferTarget(),
        format: candidate.container === 'mp4' ? new Mp4OutputFormat() : new WebMOutputFormat()
      });
      try {
        const canvas = new OffscreenCanvas(width, height);
        canvas.getContext('2d')!.fillRect(0, 0, width, height);
        const video = new CanvasSource(canvas, {
          codec: candidate.codec,
          bitrate,
          hardwareAcceleration: candidate.hardware ? 'prefer-hardware' : 'no-preference'
        });
        output.addVideoTrack(video, { frameRate: fps });
        await output.start();
        await video.add(0, 1 / fps);
        video.close();
        await output.finalize();
        return true;
      } catch {
        return false;
      } finally {
        if (output.state !== 'finalized') await output.cancel().catch(() => {});
      }
    })();
    probes.set(key, pending);
  }
  const result = await pending;
  checkExport(signal);
  return result;
}
