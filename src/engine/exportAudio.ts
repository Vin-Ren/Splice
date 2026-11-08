import type { ExportClip } from './Exporter.js';
import { PreviewAudioStream } from './audioPreview.js';
import { audibleClips } from './audioTimeline.js';
import { connectStereoLevels } from './stereoLevels.js';
import { checkExport } from './exportErrors.js';
import type { AudioRegion } from './audioRegions.js';
export const EXPORT_SAMPLE_RATE = 48000;
/** One persistent tempo stream per clip. Only the current processed source window and
 * current stereo mix window are retained in addition to the existing source cache. */
export async function* exportAudioWindows(
  clips: ExportClip[],
  buffers: Map<string, AudioBuffer>,
  duration: number,
  signal: AbortSignal,
  windowSeconds = 1
): AsyncGenerator<AudioBuffer> {
  const states = audibleClips(clips, 0, duration)
    .filter((c) => buffers.has(c.assetId))
    .map((clip) => ({
      clip,
      stream: null as PreviewAudioStream | null,
      current: null as { region: AudioRegion; offset: number } | null,
      done: false
    }));
  if (!states.length) return;
  const totalSamples = Math.ceil(duration * EXPORT_SAMPLE_RATE);
  const windowSamples = Math.max(1, Math.round(windowSeconds * EXPORT_SAMPLE_RATE));
  try {
    for (let offset = 0; offset < totalSamples; offset += windowSamples) {
      checkExport(signal);
      const count = Math.min(windowSamples, totalSamples - offset);
      const start = offset / EXPORT_SAMPLE_RATE,
        end = (offset + count) / EXPORT_SAMPLE_RATE;
      const context = new OfflineAudioContext(2, count, EXPORT_SAMPLE_RATE);
      for (const state of states) {
        const c = state.clip;
        if (c.trackStart >= end || state.done) continue;
        state.stream ??= new PreviewAudioStream(
          buffers.get(c.assetId)!,
          c.in,
          Math.min(c.out, c.in + (duration - c.trackStart) * c.speed),
          c.speed,
          c.pitchSemitones ?? 0,
          signal,
          windowSeconds
        );
        for (;;) {
          state.current ??= await state.stream.next();
          const current = state.current;
          if (!current) {
            state.done = true;
            break;
          }
          const regionStart = c.trackStart + current.offset;
          const regionEnd = regionStart + current.region.duration;
          const from = Math.max(start, regionStart, 0),
            to = Math.min(end, regionEnd);
          if (to > from) {
            const node = context.createBufferSource();
            node.buffer = current.region.buffer;
            const gain = context.createGain();
            gain.gain.value = c.gain;
            node.connect(gain);
            connectStereoLevels(context, gain, context.destination, c.leftGain, c.rightGain);
            node.start(from - start, current.region.offset + from - regionStart, to - from);
          }
          if (regionEnd >= end - 1e-9) break;
          state.current = null;
          checkExport(signal);
        }
      }
      // Await actual native work before releasing job ownership, including on cancel.
      const mixed = await context.startRendering();
      checkExport(signal);
      yield mixed;
    }
  } finally {
    for (const state of states) state.stream?.close();
  }
}
export function retainedAudioBytes(buffers: Map<string, AudioBuffer>): number {
  return [...buffers.values()].reduce((sum, b) => sum + b.length * b.numberOfChannels * 4, 0);
}
