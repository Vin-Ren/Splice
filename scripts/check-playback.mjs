import { waitForResolvedFunction } from './check-harness.mjs';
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
  const page = await createIsolatedPage(browser, { viewport: { width: 1440, height: 1200 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
    window.playbackStats = { streams: 0, stops: 0, editLists: 0 };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.streamId !== undefined && message.config) window.playbackStats.streams++;
      if (message.type === 'update_edit_list') {
        window.playbackStats.editLists++;
        window.lastEditList = message;
      }
      return post.call(this, message, ...args);
    };
    window.holdPreviewReplies = false;
    window.heldPreviewReplies = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        if (String(args[0]).includes('audioPreview.worker'))
          this.addEventListener(
            'message',
            (event) => {
              if (!window.holdPreviewReplies) return;
              event.stopImmediatePropagation();
              window.heldPreviewReplies.push(() =>
                this.dispatchEvent(new MessageEvent('message', { data: event.data }))
              );
            },
            true
          );
      }
    };
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop = function (...args) {
      window.playbackStats.stops++;
      return stop.apply(this, args);
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  const bytes = await page.evaluate(async () => {
    const m = await import('/node_modules/.vite/deps/mediabunny.js');
    const canvas = new OffscreenCanvas(160, 90);
    canvas.getContext('2d').fillRect(0, 0, 160, 90);
    const output = new m.Output({ format: new m.WebMOutputFormat(), target: new m.BufferTarget() });
    const video = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 50000 });
    const audio = new m.AudioSampleSource({ codec: 'opus', bitrate: 64000 });
    output.addVideoTrack(video);
    output.addAudioTrack(audio);
    await output.start();
    const tone = new AudioBuffer({ numberOfChannels: 1, length: 48000 * 30, sampleRate: 48000 });
    const samples = tone.getChannelData(0);
    for (let i = 0; i < samples.length; i++)
      samples[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    await Promise.all([
      (async () => {
        for (let i = 0; i < 30; i++) await video.add(i, 1);
        video.close();
      })(),
      (async () => {
        for (const sample of m.AudioSample.fromAudioBuffer(tone, 0)) {
          await audio.add(sample);
          sample.close();
        }
        audio.close();
      })()
    ]);
    await output.finalize();
    return Array.from(new Uint8Array(output.target.buffer));
  });
  await page
    .locator('input[type=file][multiple]')
    .setInputFiles({ name: 'stacked.webm', mimeType: 'video/webm', buffer: Buffer.from(bytes) });
  await waitForResolvedFunction(page, async () => {
    const { assets } = await import('/src/state/document.svelte.ts');
    return assets[0] && !assets[0].loading && assets[0].audioDuration > 20;
  });
  await page.evaluate(async () => {
    const { assets, dispatch } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.zoom = 25;
    dispatch({
      type: 'RESET',
      doc: {
        tracks: Array.from({ length: 4 }, (_, i) => ({
          id: 'track' + i,
          name: (i < 2 ? 'Video ' : 'Audio ') + i,
          kind: i < 2 ? 'video' : 'audio',
          muted: false
        })),
        clips: Array.from({ length: 4 }, (_, i) => ({
          id: 'clip' + i,
          sourceId: assets[0].id,
          trackId: 'track' + i,
          trackStart: 0,
          in: 0,
          out: 28,
          speed: [0.75, 1.25, 1.5, 2][i],
          gain: 0.2,
          pitchSemitones: i === 2 ? 3 : 0,
          leftGain: 1,
          rightGain: 1
        })),
        selectedClipId: 'clip0',
        selectedClipIds: ['clip0'],
        markers: []
      }
    });
  });
  await page.locator('.clip').last().waitFor();
  await waitForResolvedFunction(
    page,
    () =>
      window.lastEditList?.clips.length === 4 &&
      window.lastEditList.clips.every((clip) => !clip.missing)
  );
  const resetStats = async () =>
    page.evaluate(() => {
      window.playbackStats = { streams: 0, stops: 0, editLists: 0 };
    });
  const stats = async () => page.evaluate(() => ({ ...window.playbackStats }));
  const settle = () =>
    page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
  await settle();
  await resetStats();
  await page
    .locator('.clip')
    .nth(1)
    .click({ position: { x: 70, y: 30 } });
  await settle();
  assert.deepEqual(
    await stats(),
    { streams: 0, stops: 0, editLists: 0 },
    'Paused selection must not resubmit the media edit list'
  );
  await page.getByRole('button', { name: 'Play playback', exact: true }).click();
  await waitForResolvedFunction(page, async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return ui.playing && !ui.playbackPreparing && ui.playhead > 0.1;
  });
  await resetStats();
  const before = await page.evaluate(
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead
  );
  for (const index of [0, 2, 3, 1, 1]) {
    await page
      .locator('.clip')
      .nth(index)
      .click({ position: { x: 70, y: 30 } });
  }
  await page
    .locator('.clip')
    .nth(2)
    .click({ modifiers: ['Shift'], position: { x: 70, y: 30 } });
  await settle();
  assert.deepEqual(
    await stats(),
    { streams: 0, stops: 0, editLists: 0 },
    'Clicking stacked clips restarts playback or decoding'
  );
  const after = await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return { playhead: ui.playhead, playing: ui.playing, preparing: ui.playbackPreparing };
  });
  assert.ok(after.playhead > before && after.playing && !after.preparing);
  console.log(
    '✓ paused, repeated, rapid and Shift selection across stacked video/audio tracks leaves playback running'
  );

  // Changing the speed slider in several steps pauses once, then starts one
  // fresh audio stream at the final speed on release. Re-cuing every pointer
  // input made slowed playback sound like disconnected fragments.
  await resetStats();
  const speedSlider = page.getByRole('slider', { name: 'Clip speed slider' });
  const speedBox = await speedSlider.boundingBox();
  const speedStartRatio = await speedSlider.evaluate(
    (node) => (Number(node.value) - Number(node.min)) / (Number(node.max) - Number(node.min))
  );
  const speedStart = {
    x: speedBox.x + speedBox.width * speedStartRatio,
    y: speedBox.y + speedBox.height / 2
  };
  await page.mouse.move(speedStart.x, speedStart.y);
  await page.mouse.down();
  await page.mouse.move(speedStart.x - 10, speedStart.y, { steps: 2 });
  await page.mouse.move(speedStart.x - 24, speedStart.y, { steps: 3 });
  await settle();
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playing),
    false,
    'Speed adjustment should pause audio while the slider is moving'
  );
  assert.equal((await stats()).streams, 0, 'Speed input repeatedly re-cued audio before release');
  await page.mouse.up();
  await waitForResolvedFunction(page, async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return ui.playing && !ui.playbackPreparing;
  });
  assert.ok((await stats()).streams > 0, 'Playback did not resume at the selected slow speed');
  console.log(
    '✓ speed slider avoids audio fragmentation during adjustment and resumes once on release'
  );

  // Non-audio changes must also leave playback running.
  await resetStats();
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'ADD_MARKER', id: 'test-marker', time: 5, label: 'Selection test' });
    (await import('/src/state/document.svelte.ts')).doc.tracks[0].name = 'Renamed video';
  });
  await settle();
  assert.equal((await stats()).streams, 0);
  assert.equal((await stats()).stops, 0);
  console.log('✓ markers and track labels do not restart audio');

  // Actual audio edits and seeking still update playback.
  await resetStats();
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'BEGIN' });
    dispatch({ type: 'GAIN', v: 0.4 });
  });
  await waitForResolvedFunction(page, () => window.playbackStats.streams > 0);
  await waitForResolvedFunction(
    page,
    async () => !(await import('/src/state/ui.svelte.ts')).ui.playbackPreparing
  );
  await resetStats();
  await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).seek(8));
  await waitForResolvedFunction(page, () => window.playbackStats.streams > 0);
  await waitForResolvedFunction(page, async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return ui.playing && !ui.playbackPreparing && ui.playhead >= 8;
  });
  console.log('✓ gain edits and explicit seeks still rebuild the affected playback state');
  await page.getByRole('button', { name: 'Pause playback', exact: true }).click();
  // Hold initial worker replies so selection during preparation is deterministic.
  await page.evaluate(async () => {
    (await import('/src/state/ui.svelte.ts')).seek(0);
    window.holdPreviewReplies = true;
  });
  await page.getByRole('button', { name: 'Play playback', exact: true }).click();
  await waitForResolvedFunction(
    page,
    async () =>
      (await import('/src/state/ui.svelte.ts')).ui.playbackPreparing &&
      window.heldPreviewReplies.length === 4
  );
  await resetStats();
  await page
    .locator('.clip')
    .nth(0)
    .click({ position: { x: 70, y: 30 } });
  await page
    .locator('.clip')
    .nth(3)
    .click({ modifiers: ['Shift'], position: { x: 70, y: 30 } });
  await settle();
  assert.deepEqual(
    await stats(),
    { streams: 0, stops: 0, editLists: 0 },
    'Selection cancels or duplicates in-flight playback preparation'
  );
  await page.evaluate(() => {
    window.holdPreviewReplies = false;
    window.heldPreviewReplies.splice(0).forEach((deliver) => deliver());
  });
  await waitForResolvedFunction(page, async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return ui.playing && !ui.playbackPreparing && ui.playhead > 0;
  });
  await resetStats();
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'TOGGLE_MUTE', id: 'track0' })
  );
  await waitForResolvedFunction(page, () => window.playbackStats.streams > 0);
  await waitForResolvedFunction(
    page,
    async () => !(await import('/src/state/ui.svelte.ts')).ui.playbackPreparing
  );
  await resetStats();
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  await waitForResolvedFunction(page, () => window.playbackStats.streams > 0);
  await page.getByRole('button', { name: 'Pause playback', exact: true }).click();
  console.log(
    '✓ selection during preparation preserves in-flight windows; mute and undo still update stacked playback'
  );
  assert.deepEqual(errors, []);
} finally {
  await closeCheckHarness(server, browser);
}
