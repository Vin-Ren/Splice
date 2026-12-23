import assert from 'node:assert/strict';
import {
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  createIsolatedPage,
  closeCheckHarness
} from './check-harness.mjs';

const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser();
  const page = await createIsolatedPage(browser);
  await page.goto(server.resolvedUrls.local[0]);
  const results = [];
  for (const speed of [0.1, 0.2, 0.5]) {
    const result = await page.evaluate(async (speed) => {
      const { AudioMixer } = await import('/src/engine/AudioMixer.ts');
      const { prepareAudioRegion } = await import('/src/engine/audioRegions.ts');
      const sampleRate = 48000;
      const duration = 6;
      const source = new AudioBuffer({
        numberOfChannels: 2,
        length: sampleRate * duration,
        sampleRate
      });
      for (let channel = 0; channel < 2; channel++) {
        const samples = source.getChannelData(channel);
        const frequency = channel === 0 ? 440 : 660;
        for (let i = 0; i < samples.length; i++)
          samples[i] = 0.4 * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
      }

      let context;
      const NativeAudioContext = globalThis.AudioContext;
      globalThis.AudioContext = function () {
        context = new OfflineAudioContext(2, sampleRate * 10, sampleRate);
        Object.defineProperty(context, 'state', { get: () => 'running' });
        context.close = async () => {};
        return context;
      };
      const mixer = new AudioMixer();
      mixer.buffers.set('slow-source', source);
      let playCalls = 0;
      const play = mixer.play.bind(mixer);
      mixer.play = (...args) => {
        playCalls++;
        return play(...args);
      };
      mixer.play(
        [
          {
            clipId: 'slow-clip',
            assetId: 'slow-source',
            trackStart: 0,
            in: 0,
            out: duration,
            speed,
            gain: 1,
            muted: false
          }
        ],
        0
      );
      const waitUntil = async (predicate) => {
        const timeout = Date.now() + 10000;
        while (!predicate()) {
          if (Date.now() > timeout) throw new Error('Timed out preparing slow audio windows');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      await waitUntil(() => mixer.playing && mixer.nodes.has('slow-clip:4.75'));
      const suspension = context.suspend(5);
      const renderedPromise = context.startRendering();
      await suspension;
      await waitUntil(() => mixer.nodes.has('slow-clip:8.75'));
      await context.resume();
      const rendered = await renderedPromise;
      const expected = await prepareAudioRegion(source, 0, duration, speed);
      let maxDifference = 0;
      for (let channel = 0; channel < 2; channel++) {
        const actual = rendered.getChannelData(channel);
        const reference = expected.buffer.getChannelData(channel);
        for (let i = 0; i < actual.length; i++)
          maxDifference = Math.max(maxDifference, Math.abs(actual[i] - reference[i]));
      }
      mixer.destroy();
      globalThis.AudioContext = NativeAudioContext;
      return { speed, playCalls, maxDifference, renderedSeconds: rendered.duration };
    }, speed);
    assert.equal(result.playCalls, 1, JSON.stringify(result));
    assert.ok(result.maxDifference < 0.00002, JSON.stringify(result));
    results.push(result);
  }
  console.log(
    `✓ 0.1×, 0.2× and 0.5× playback stays continuous across preview windows ${JSON.stringify(results)}`
  );
} finally {
  await closeCheckHarness(server, browser);
}
