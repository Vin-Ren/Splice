import type { ExportPlan } from './exportPlan.js';
import type { ExportDestination, ExportResult } from './exportDestinations.js';
import { executeNative } from './nativeExport.js';
import { executeInWorker } from './exportWorker.js';
import { exportAudioWindows } from './exportAudio.js';
import { executeSoftwareMp4 } from './Exporter.js';
import { ensureAac } from './exportAac.js';
import { checkExport, codecFailure, ExportError } from './exportErrors.js';
export interface ExecuteExportOptions {
  signal: AbortSignal;
  audioBuffers: Map<string, AudioBuffer>;
  onProgress: (pct: number, eta: number | null, stage?: string) => void;
  onCommit?: () => void;
  worker?: boolean;
  onLog?: (message: string) => void;
  /** Internal benchmark control; production keeps the memory-bounded one-second window. */
  audioWindowSeconds?: 1 | 2 | 4;
}
/** One muxer per attempt; the destination alone owns the final file transaction. */
export async function executeExport(
  plan: ExportPlan,
  destination: ExportDestination,
  options: ExecuteExportOptions
): Promise<ExportResult> {
  const { signal, audioBuffers, onProgress } = options;
  const { snapshot } = plan;
  if (plan.audio === 'encode' && plan.audioAssetIds.some((id) => !audioBuffers.has(id)))
    throw new ExportError(
      'invalid-plan',
      'Audio processing requires the captured decoded source buffers.'
    );
  const attempts = plan.video === 'copy' ? [undefined] : plan.candidates;
  try {
    let failure: unknown;
    for (const candidate of attempts) {
      checkExport(signal);
      const attemptStarted = performance.now();
      const audio = exportAudioWindows(
        snapshot.clips,
        audioBuffers,
        snapshot.totalDuration,
        signal,
        options.audioWindowSeconds ?? 1
      );
      try {
        options.onLog?.(
          `${plan.video} video · ${plan.audio} audio · ${candidate?.software ? 'minih264 software (memory-heavy)' : (candidate?.codec ?? plan.videoCodec)}`
        );
        options.onLog?.(
          'Render timings are elapsed measurements, including waits/backpressure. Concurrent stages may overlap; Canvas draw-call time does not measure completed GPU work.'
        );
        const onTiming = (stage: string, ms: number) =>
          options.onLog?.(`${stage}: ${ms.toFixed(1)} ms`);
        if (candidate?.software) {
          await executeSoftwareMp4({
            width: snapshot.width,
            height: snapshot.height,
            frameRate: snapshot.settings.fps,
            totalDuration: snapshot.totalDuration,
            quality: snapshot.settings.quality,
            format: plan.container,
            clips: snapshot.clips,
            files: new Map(plan.files),
            audioBuffers,
            onProgress,
            onTiming,
            shouldCancel: () => signal.aborted,
            signal,
            destination,
            copyAudioPlan: plan.audio === 'copy' ? plan : undefined,
            audioWindows: audio
          });
        } else {
          if (plan.audio === 'encode' && plan.audioCodec === 'aac') {
            try {
              await ensureAac(false, plan.audioBitrate);
            } catch (cause) {
              throw new ExportError('unavailable-codec', 'AAC encoding failed', { cause });
            }
            checkExport(signal);
          }
          const target = await destination.open();
          const execution = {
            onWorkerTiming: onTiming,
            onTiming,
            audioWindowSeconds: options.audioWindowSeconds ?? 1,
            signal,
            audio,
            onProgress,
            accountPayload: (bytes: number) => destination.accountPayload(bytes)
          };
          const started = performance.now();
          // The main-thread adapter was faster in our comparisons. Callers can
          // opt into the worker when preserving editor responsiveness matters more.
          const usedWorker =
            options.worker === true &&
            (await executeInWorker(plan, candidate, destination, execution));
          if (!usedWorker)
            await executeNative(plan, candidate, target, destination.disk, execution);
          options.onLog?.(
            `${usedWorker ? 'Worker (including startup)' : 'Main thread'}: ${Math.round(performance.now() - started)} ms`
          );
        }
        onTiming('Render attempt wall time (including setup)', performance.now() - attemptStarted);
        checkExport(signal);
        // No cancellation is accepted after this boundary. Successful close wins over a late abort.
        onProgress(99, null, 'Saving…');
        options.onCommit?.();
        const filename = `${snapshot.filename}.${plan.container}`;
        const saveStarted = performance.now();
        const result = await destination.commit(plan.container, filename);
        onTiming('Destination commit/download preparation', performance.now() - saveStarted);
        return result;
      } catch (error) {
        failure = error;
        await destination.abort();
        if (signal.aborted) throw new ExportError('canceled', 'Export canceled');
        if (!codecFailure(error)) throw error;
        options.onLog?.(`Codec attempt failed: ${String(error)}`);
      } finally {
        await audio.return(undefined);
      }
    }
    throw new ExportError(
      'codec',
      `All ${plan.container.toUpperCase()} codec attempts failed. ${String(failure ?? '')}`
    );
  } catch (error) {
    await destination.abort();
    throw error;
  }
}
