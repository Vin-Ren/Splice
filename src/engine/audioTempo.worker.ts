import { stretchAudioSteps } from './audioTempo.js';

interface Job {
  id: number;
  channels: Float32Array[];
  sampleRate: number;
  speed: number;
  pitchSemitones: number;
  canceled: boolean;
}
const jobs: Job[] = [];
let active: Job | null = null;

async function runQueue() {
  if (active) return;
  while (jobs.length) {
    const job = jobs.shift()!;
    active = job;
    try {
      const steps = stretchAudioSteps(job.channels, job.sampleRate, job.speed, job.pitchSemitones);
      let next = steps.next();
      let lastYield = performance.now();
      while (!next.done && !job.canceled) {
        next = steps.next();
        if (performance.now() - lastYield >= 8) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
      if (!job.canceled && next.done) {
        const output = next.value;
        self.postMessage(
          { id: job.id, channels: output },
          { transfer: output.map((c) => c.buffer) }
        );
      }
      steps.return([]);
    } catch (error) {
      if (!job.canceled)
        self.postMessage({
          id: job.id,
          error: error instanceof Error ? error.message : String(error)
        });
    } finally {
      active = null;
    }
  }
}

self.onmessage = (event: MessageEvent) => {
  if (event.data.cancel !== undefined) {
    if (active && active.id === event.data.cancel) active.canceled = true;
    const queued = jobs.findIndex((job) => job.id === event.data.cancel);
    if (queued >= 0) jobs.splice(queued, 1);
    return;
  }
  jobs.push({ ...event.data, canceled: false });
  void runQueue();
};
