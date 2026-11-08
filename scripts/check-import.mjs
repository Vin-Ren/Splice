import assert from 'node:assert/strict';
import {
  closeCheckHarness,
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  createIsolatedPage
} from './check-harness.mjs';

const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser();
  const page = await createIsolatedPage(browser);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.tl-scroll').waitFor();
  await page.mouse.click(10, 10);
  await page.evaluate(async () => {
    const m = await import('/node_modules/.vite/deps/mediabunny.js');
    const { AudioMixer } = await import('/src/engine/AudioMixer.ts');
    const document = await import('/src/state/document.svelte.ts');
    const visuals = await import('/src/engine/visuals.svelte.ts');
    const canvas = new OffscreenCanvas(64, 64);
    canvas.getContext('2d').fillRect(0, 0, 64, 64);
    const output = new m.Output({ format: new m.WebMOutputFormat(), target: new m.BufferTarget() });
    const video = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 100000 });
    const audio = new m.AudioSampleSource({ codec: 'opus', bitrate: 96000 });
    output.addVideoTrack(video);
    output.addAudioTrack(audio);
    await output.start();
    for (let i = 0; i < 3; i++) await video.add(i, 1, { keyFrame: true });
    const tone = new AudioBuffer({ numberOfChannels: 2, length: 48000 * 3, sampleRate: 48000 });
    for (let c = 0; c < 2; c++) {
      const data = tone.getChannelData(c);
      for (let i = 0; i < data.length; i++) data[i] = 0.3 * Math.sin(i / 20);
    }
    for (const sample of m.AudioSample.fromAudioBuffer(tone, 0)) {
      await audio.add(sample);
      sample.close();
    }
    audio.close();
    video.close();
    await output.finalize();
    window.importTest = { ...document, ...visuals, bytes: output.target.buffer };
    const originalLoad = AudioMixer.prototype.loadBuffer;
    AudioMixer.prototype.loadBuffer = function (...args) {
      window.importTest.mixer = this;
      return originalLoad.apply(this, args);
    };
    // Block actual audio decoding while leaving the preview worker independent.
    const originalTrack = m.Input.prototype.getPrimaryAudioTrack;
    window.importTest.blockAudio = () => {
      const gate = new Promise((resolve) => {
        window.importTest.unblockAudio = resolve;
      });
      m.Input.prototype.getPrimaryAudioTrack = async function () {
        await gate;
        return originalTrack.call(this);
      };
    };
    window.importTest.restoreAudio = () => {
      m.Input.prototype.getPrimaryAudioTrack = originalTrack;
    };
    const originalRead = File.prototype.arrayBuffer;
    window.importTest.fullReads = 0;
    File.prototype.arrayBuffer = function (...args) {
      window.importTest.fullReads++;
      return originalRead.apply(this, args);
    };
    window.importTest.blockAudio();
  });
  const importFixture = (name) =>
    page.locator('input[type=file][multiple]').evaluate((input, name) => {
      const dt = new DataTransfer();
      dt.items.add(new File([window.importTest.bytes], name, { type: 'video/webm' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, name);

  await importFixture('pending.webm');
  await page.waitForFunction(() => window.importTest.assets[0]?.loading === false);
  assert.equal(await page.evaluate(() => window.importTest.assets[0].audioStatus), 'loading');
  assert.equal(await page.evaluate(() => window.importTest.fullReads), 0);
  await page.getByText('PREPARING AUDIO…', { exact: false }).waitFor();
  await page.evaluate(() => {
    const t = window.importTest;
    const asset = t.assets[0];
    t.addAssetToTimeline(asset, 0);
  });
  // Let the app settle the new timeline before testing the mixer directly.
  await page.evaluate(() => {
    const t = window.importTest;
    const asset = t.assets[0];
    t.exportDone = false;
    t.exportWait = t.mixer.getExportBuffers([asset.id]).then((buffers) => {
      t.exportDone = true;
      return buffers;
    });
    t.mixer.play(
      [
        {
          clipId: 'immediate',
          assetId: asset.id,
          trackStart: 0,
          in: 0,
          out: 3,
          speed: 1,
          gain: 1,
          muted: false
        }
      ],
      0
    );
  });
  // Exercise a pending decode across browser turns: neither playback nor export may skip its sound.
  await page.waitForTimeout(50);
  assert.deepEqual(
    await page.evaluate(() => {
      const t = window.importTest;
      return {
        clips: t.doc.clips.length,
        exportDone: t.exportDone,
        preparing: t.mixer.preparing,
        time: t.mixer.currentTime
      };
    }),
    { clips: 1, exportDone: false, preparing: true, time: 0 }
  );
  await page.evaluate(() => window.importTest.unblockAudio());
  await page.waitForFunction(() => {
    const t = window.importTest;
    return (
      t.assets[0].audioStatus === 'ready' &&
      t.exportDone &&
      t.mixer.playing &&
      t.getWaveform(t.assets[0].id)
    );
  });
  assert.equal(await page.evaluate(async () => (await window.importTest.exportWait).size), 1);
  await page.evaluate(() => window.importTest.mixer.pause());
  console.log(
    '✓ video is editable before audio decodes; immediate playback/export wait for sound; no whole-file read'
  );

  await page.evaluate(() => {
    const t = window.importTest;
    t.clearAssets();
    t.blockAudio();
  });
  await importFixture('discarded.webm');
  await page.waitForFunction(() => window.importTest.assets[0]?.loading === false);
  await page.evaluate(async () => {
    const t = window.importTest;
    const id = t.assets[0].id;
    t.clearAssets();
    t.unblockAudio();
    t.restoreAudio();
    await t.mixer.getExportBuffers([]);
    t.discardedId = id;
  });
  // Give canceled native work time to finish and attempt a stale update.
  await page.waitForTimeout(100);
  assert.deepEqual(
    await page.evaluate(() => {
      const t = window.importTest;
      return {
        assets: t.assets.length,
        waveform: !!t.getWaveform(t.discardedId),
        audio: !!t.mixer.getBuffer(t.discardedId)
      };
    }),
    { assets: 0, waveform: false, audio: false }
  );
  console.log('✓ removing an import cancels audio and prevents late data from returning');

  const wave = await page.evaluate(async () => {
    const t = window.importTest;
    // More than one worker chunk, non-integral samples/bucket, stereo, quiet peaks.
    const buf = new AudioBuffer({ numberOfChannels: 2, length: 44100 * 7 + 17, sampleRate: 44100 });
    buf.getChannelData(0)[0] = -0.2;
    buf.getChannelData(1)[buf.length - 1] = 0.4;
    const first = t.computeWaveform('replaced', buf);
    const second = t.computeWaveform(
      'replaced',
      new AudioBuffer({ numberOfChannels: 1, length: 1024, sampleRate: 44100 })
    );
    const canceled = t.computeWaveform('canceled', buf);
    t.releaseVisuals(['canceled']);
    await Promise.all([first, second, canceled, t.computeWaveform('stereo', buf)]);
    const peaks = t.getWaveform('stereo');
    return {
      first: peaks[0],
      last: peaks.at(-1),
      middle: peaks.slice(1, -1).every((p) => p === 0),
      replaced: t.getWaveform('replaced').every((p) => p === 0),
      canceled: !!t.getWaveform('canceled'),
      original: buf.getChannelData(1)[buf.length - 1]
    };
  });
  assert.deepEqual(wave, {
    first: 128,
    last: 255,
    middle: true,
    replaced: true,
    canceled: false,
    original: Math.fround(0.4)
  });
  console.log(
    '✓ worker waveforms preserve stereo peaks and playback buffers; replacement and cancellation stay safe'
  );

  const fallback = await page.evaluate(async () => {
    const { Input } = await import('/node_modules/.vite/deps/mediabunny.js');
    const { decodeSourceAudio } = await import('/src/engine/audioDecode.ts');
    const originalTrack = Input.prototype.getPrimaryAudioTrack;
    const context = new AudioContext();
    const before = window.importTest.fullReads;
    try {
      Input.prototype.getPrimaryAudioTrack = async function () {
        const track = await originalTrack.call(this);
        if (track) track.canDecode = async () => false;
        return track;
      };
      const buffer = await decodeSourceAudio(
        context,
        new File([window.importTest.bytes], 'native-fallback.webm'),
        new AbortController().signal
      );
      return { duration: buffer.duration, reads: window.importTest.fullReads - before };
    } finally {
      Input.prototype.getPrimaryAudioTrack = originalTrack;
      await context.close();
    }
  });
  assert.ok(Math.abs(fallback.duration - 3) < 0.05);
  assert.equal(fallback.reads, 1);
  console.log('✓ codecs without WebCodecs support retain the native audio fallback');

  await page.locator('input[type=file][multiple]').setInputFiles({
    name: 'broken.webm',
    mimeType: 'video/webm',
    buffer: Buffer.from([1, 2, 3, 4])
  });
  await page.waitForFunction(() => window.importTest.assets[0]?.loading === false);
  assert.equal(await page.evaluate(() => window.importTest.assets[0].unsupported), true);
  assert.deepEqual(errors, []);
  console.log('✓ corrupt media fails cleanly without unhandled worker cleanup errors');
} finally {
  await closeCheckHarness(server, browser);
}
