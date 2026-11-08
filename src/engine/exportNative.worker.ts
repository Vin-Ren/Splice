import { StreamTarget, AudioSample } from 'mediabunny';
import { executeNative } from './nativeExport.js';
import { ensureAac } from './exportAac.js';
import { ExportError } from './exportErrors.js';
import type { ExportPlan } from './exportPlan.js';
import { probeVideo } from './exportCapabilities.js';
import type { EncoderCandidate } from './exportCapabilities.js';
let active: { id: number; controller: AbortController } | null = null;
let requestId = 0;
interface RpcReply {
  done?: boolean;
  pcm?: Float32Array<ArrayBuffer>;
}
const requests = new Map<
  number,
  { resolve: (data: RpcReply) => void; reject: (error: Error) => void }
>();
function request(
  id: number,
  type: string,
  data: object = {},
  transfer: Transferable[] = []
): Promise<RpcReply> {
  const request = requestId++;
  return new Promise((resolve, reject) => {
    requests.set(request, { resolve, reject });
    self.postMessage({ id, request, type, ...data }, { transfer });
  });
}
self.onmessage = ({ data }) => {
  if (data.type === 'ping') {
    self.postMessage({
      type: 'ready',
      supported: typeof VideoEncoder !== 'undefined' && typeof OffscreenCanvas !== 'undefined'
    });
    return;
  }
  if (data.type === 'reply') {
    const pending = requests.get(data.request);
    requests.delete(data.request);
    if (data.error) pending?.reject(new ExportError(data.code ?? 'destination', data.error));
    else pending?.resolve(data);
    return;
  }
  if (data.type === 'cancel') {
    if (active && active.id === data.id) active.controller.abort();
    return;
  }
  if (data.type === 'probe' && !active) {
    const controller = new AbortController();
    active = { id: data.id, controller };
    void (async () => {
      try {
        const { plan, candidate } = data;
        const supported =
          !candidate ||
          (await probeVideo(
            candidate,
            plan.snapshot.width,
            plan.snapshot.height,
            plan.snapshot.settings.fps,
            plan.videoBitrate,
            controller.signal,
            'worker'
          ));
        if (supported && plan.audio === 'encode' && plan.audioCodec === 'aac')
          await ensureAac(false, plan.audioBitrate);
        self.postMessage({
          id: data.id,
          type: 'probe-result',
          supported: supported && !controller.signal.aborted
        });
      } catch {
        self.postMessage({ id: data.id, type: 'probe-result', supported: false });
      } finally {
        active = null;
      }
    })();
    return;
  }
  if (data.type !== 'start' || active) return;
  const { id, plan, candidate, disk, capacity, audioWindowSeconds } = data as {
    id: number;
    plan: ExportPlan;
    candidate?: EncoderCandidate;
    disk: boolean;
    capacity: number;
    audioWindowSeconds: 1 | 2 | 4;
  };
  const controller = new AbortController();
  active = { id, controller };
  void (async () => {
    let samples = 0,
      payload = 0,
      lastProgress = 0;
    async function* audio() {
      for (;;) {
        const reply = await request(id, 'audio');
        if (reply.done) return;
        if (!reply.pcm) throw new ExportError('invalid-plan', 'Missing worker audio window');
        const sample = new AudioSample({
          format: 'f32-planar',
          data: reply.pcm,
          numberOfChannels: 2,
          sampleRate: 48000,
          timestamp: samples / 48000
        });
        samples += reply.pcm.length / 2;
        yield sample;
      }
    }
    try {
      if (plan.audio === 'encode' && plan.audioCodec === 'aac')
        await ensureAac(false, plan.audioBitrate);
      const target = new StreamTarget(
        new WritableStream({
          write: async ({ position, data }) => {
            const bytes = data.slice();
            await request(id, 'write', { position, bytes }, [bytes.buffer]);
          }
        }),
        { chunked: true, chunkSize: 1024 ** 2 }
      );
      await executeNative(plan, candidate, target, disk, {
        signal: controller.signal,
        audioWindowSeconds,
        audio: audio(),
        onTiming(stage, ms) {
          self.postMessage({ id, type: 'timing', stage, ms });
        },
        accountPayload(bytes) {
          payload += bytes;
          if (payload * 1.02 + Math.min(16 * 1024 ** 2, capacity * 0.01) > capacity)
            throw new ExportError('size-limit', 'Output exceeds destination capacity');
        },
        onProgress(pct, eta, stage) {
          const now = performance.now();
          if (now - lastProgress < 100 && pct < 99) return;
          lastProgress = now;
          self.postMessage({ id, type: 'progress', pct, eta, stage });
        }
      });
      self.postMessage({ id, type: 'done' });
    } catch (error) {
      self.postMessage({
        id,
        type: 'error',
        code:
          error instanceof ExportError
            ? error.code
            : error instanceof DOMException &&
                ['NotSupportedError', 'EncodingError', 'OperationError'].includes(error.name)
              ? 'codec'
              : 'invalid-plan',
        error: String(error)
      });
    } finally {
      active = null;
    }
  })();
};
