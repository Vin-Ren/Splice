import type { ExportPlan } from './exportPlan.js';
import type { EncoderCandidate } from './exportCapabilities.js';
import type { ExportDestination } from './exportDestinations.js';
import type { NativeExecution } from './nativeExport.js';
import { ExportError } from './exportErrors.js';
let worker: Worker | null = null;
let startup: Promise<Worker | null> | null = null;
let nextId = 0;
/** Startup failure is the only automatic main-thread fallback; running failures retain their type. */
async function getWorker(): Promise<Worker | null> {
  if (startup) return startup;
  startup = new Promise((resolve) => {
    let candidate: Worker;
    try {
      candidate = new Worker(new URL('./exportNative.worker.ts', import.meta.url), {
        type: 'module'
      });
    } catch {
      resolve(null);
      return;
    }
    const fail = () => {
      clearTimeout(timer);
      candidate.terminate();
      resolve(null);
    };
    const timer = setTimeout(fail, 5000);
    candidate.onerror = fail;
    candidate.onmessage = ({ data }) => {
      if (data.type !== 'ready') return;
      if (!data.supported) {
        fail();
        return;
      }
      clearTimeout(timer);
      candidate.onerror = null;
      candidate.onmessage = null;
      worker = candidate;
      resolve(candidate);
    };
    candidate.postMessage({ type: 'ping' });
  });
  return startup;
}
export async function executeInWorker(
  plan: ExportPlan,
  candidate: EncoderCandidate | undefined,
  destination: ExportDestination,
  execution: NativeExecution
): Promise<boolean> {
  const startupAt = performance.now();
  const owner = await getWorker();
  execution.onWorkerTiming?.('Worker startup', performance.now() - startupAt);
  if (!owner) return false;
  const executionAt = performance.now();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, success = true) => {
      if (settled) return;
      settled = true;
      execution.signal.removeEventListener('abort', cancel);
      owner.onmessage = null;
      owner.onerror = null;
      execution.onWorkerTiming?.('Worker execution', performance.now() - executionAt);
      if (error) reject(error);
      else resolve(success);
    };
    const cancel = () => owner.postMessage({ id, type: 'cancel' });
    execution.signal.addEventListener('abort', cancel, { once: true });
    owner.onerror = () => {
      owner.terminate();
      worker = null;
      startup = null;
      finish(new ExportError('codec', 'Native export worker failed'));
    };
    owner.onmessage = async ({ data }) => {
      if (data.id !== id || settled) return;
      if (data.type === 'probe-result') {
        if (!data.supported) {
          finish(undefined, false);
          return;
        }
        owner.postMessage({
          type: 'start',
          id,
          plan,
          candidate,
          disk: destination.disk,
          capacity: destination.capacity,
          audioWindowSeconds: execution.audioWindowSeconds ?? 1
        });
        if (execution.signal.aborted) cancel();
        return;
      }
      if (data.type === 'done') {
        finish();
        return;
      }
      if (data.type === 'error') {
        finish(new ExportError(data.code, data.error));
        return;
      }
      if (data.type === 'progress') {
        execution.onProgress(data.pct, data.eta, data.stage);
        return;
      }
      if (data.type === 'timing') {
        execution.onTiming?.(data.stage, data.ms);
        return;
      }
      try {
        if (data.type === 'write') {
          await destination.writeChunk({
            type: 'write',
            position: data.position,
            data: data.bytes
          });
          owner.postMessage({ id, request: data.request, type: 'reply' });
        } else if (data.type === 'audio') {
          const next = await execution.audio.next();
          if (next.done)
            owner.postMessage({ id, request: data.request, type: 'reply', done: true });
          else {
            const buffer = next.value as AudioBuffer;
            const pcm = new Float32Array(buffer.length * 2);
            pcm.set(buffer.getChannelData(0));
            pcm.set(buffer.getChannelData(1), buffer.length);
            owner.postMessage({ id, request: data.request, type: 'reply', pcm }, [pcm.buffer]);
          }
        }
      } catch (error) {
        owner.postMessage({
          id,
          request: data.request,
          type: 'reply',
          code:
            error instanceof ExportError
              ? error.code
              : execution.signal.aborted
                ? 'canceled'
                : data.type === 'write'
                  ? 'destination'
                  : 'invalid-plan',
          error: String(error)
        });
      }
    };
    try {
      owner.postMessage({ type: 'probe', id, plan, candidate });
      if (execution.signal.aborted) cancel();
    } catch {
      execution.signal.removeEventListener('abort', cancel);
      owner.onmessage = null;
      owner.onerror = null;
      settled = true;
      resolve(false);
    }
  });
}
export function disposeExportWorker() {
  worker?.terminate();
  worker = null;
  startup = null;
}
