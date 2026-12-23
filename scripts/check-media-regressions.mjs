import assert from 'node:assert/strict';
import {
  closeCheckHarness,
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  createIsolatedPage,
  waitForResolvedFunction
} from './check-harness.mjs';

// Two full-size frames (red for 200 ms, blue for 300 ms).
const gif =
  'R0lGODlhEAAQAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAEAAQAAAIHQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFgQEBACH5BAEeAAEALAAAAAAQABAAgQAA/wAAAAAAAAAAAAgdAAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWBAQEAOw==';
// Transparent partial frames with keep, restore-previous and clear disposal modes.
const transparentGif =
  'R0lGODlhEAAQAIEAAAAAAP8AAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQFCgAAACwAAAAAEAAQAAAIMAADCBwoEIDBgwYJEkSIUOFAhgcdFoQIQGIAihUlYrS4USPGjyBDihxJsqTJkyADAgAh+QQNFAAAACwAAAAAEAAIAIEAAAAAAP8AAAAAAAAIJAABCBwoMIDBgwYJEkSIUOFAhgcdFoQYQCIAihUlYrS4USPFgAAh+QQJHgAAACwAAAAAEAAQAIEAAAAAgAAAAAAAAAAILQABCBxIsKDBgwgTKlzIsKHDhwgDSJwoMSLFiRYvBsh4kSNFjxgPaqwociTCgAAh+QQFKAAAACwAAAAAEAAQAIEAAAD//wAAAAAAAAAILQABCBxIsKDBgwgTKlzIsKHDhxADSJwoESFFihYvVjyocaPBjgEyahR5kSTFgAA7';

function waveFixture() {
  const rate = 8000;
  const samples = rate * 60;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i += 160) wav.writeInt16LE(16000, 44 + i * 2);
  return wav;
}

const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser();
  const page = await createIsolatedPage(browser, { viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
  });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
  await page.locator('.tl-scroll').waitFor();
  const input = page.locator('input[type=file][multiple]');
  await input.setInputFiles({
    name: 'animation.gif',
    mimeType: 'image/gif',
    buffer: Buffer.from(gif, 'base64')
  });
  await waitForResolvedFunction(page, async () => {
    const { assets } = await import('/src/state/document.svelte.ts');
    return assets.some(
      (asset) => asset.name === 'animation.gif' && !asset.loading && !asset.missing
    );
  });
  const preview = await page.evaluate(async () => {
    const { assets, addAssetToTimeline, dispatch, doc } =
      await import('/src/state/document.svelte.ts');
    const { getWorker } = await import('/src/engine/bridge.ts');
    const { ui, seek } = await import('/src/state/ui.svelte.ts');
    const asset = assets.find((a) => a.name === 'animation.gif');
    const id = addAssetToTimeline(asset, 0);
    dispatch({ type: 'SELECT', id });
    dispatch({ type: 'SPEED', v: 2 });
    ui.previewMode = 'timeline';
    const worker = getWorker();
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext('2d');
    let requestId = 0;
    async function pixel(time) {
      seek(time);
      await new Promise((resolve) => setTimeout(resolve, 40));
      const id = ++requestId;
      const pass = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('GIF preview did not render')), 5000);
        const receive = (event) => {
          if (event.data.type !== 'preview_pass_complete' || event.data.requestId !== id) return;
          worker.removeEventListener('message', receive);
          clearTimeout(timeout);
          resolve(event.data);
        };
        worker.addEventListener('message', receive);
        worker.postMessage({ type: 'seek', time, requestId: id, includeBitmap: true });
      });
      context.drawImage(
        pass.bitmap,
        pass.bitmap.width / 2,
        pass.bitmap.height / 2,
        1,
        1,
        0,
        0,
        1,
        1
      );
      pass.bitmap.close();
      return [...context.getImageData(0, 0, 1, 1).data];
    }
    return {
      speed: doc.clips.find((c) => c.id === id).speed,
      pixels: [await pixel(0.05), await pixel(0.15), await pixel(0.3), await pixel(0.15)]
    };
  });
  assert.equal(preview.speed, 2);
  assert.deepEqual(preview.pixels, [
    [255, 0, 0, 255],
    [0, 0, 255, 255],
    [255, 0, 0, 255],
    [0, 0, 255, 255]
  ]);
  console.log('✓ imported GIF follows clip speed, seeks and repeats in the timeline preview');

  const disposal = await page.evaluate(async (base64) => {
    const { loadTimelineImage } = await import('/src/engine/timelineImage.ts');
    const file = new File(
      [Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))],
      'transparent.gif'
    );
    const image = await loadTimelineImage(file);
    const surface = new OffscreenCanvas(16, 16);
    const context = surface.getContext('2d');
    try {
      const results = [];
      for (const time of [0, 0.15, 0.45, 0.75, 1.05]) {
        const frame = await image.frameAt(time);
        context.clearRect(0, 0, 16, 16);
        context.drawImage(frame.bitmap, 0, 0);
        frame.close();
        results.push(
          [
            [3, 3],
            [12, 3],
            [3, 12],
            [12, 12]
          ].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data])
        );
      }
      return results;
    } finally {
      image.close();
    }
  }, transparentGif);
  const clear = [0, 0, 0, 0],
    red = [255, 0, 0, 255],
    blue = [0, 0, 255, 255];
  assert.deepEqual(disposal, [
    [red, clear, clear, clear],
    [red, blue, clear, clear],
    [red, clear, [0, 128, 0, 255], clear],
    [clear, clear, clear, [255, 255, 0, 255]],
    [red, clear, clear, clear]
  ]);
  console.log('✓ transparent GIFs restore or clear previous frame regions correctly');

  const duringPlayback = await page.evaluate(async (base64) => {
    // Simulate a frame decoder slower than the playhead's update interval.
    // Completed frames must still paint while newer playback positions arrive.
    const workerCode = `
      const createBitmap = self.createImageBitmap.bind(self);
      self.createImageBitmap = async (source, ...args) => {
        const bitmap = await createBitmap(source, ...args);
        if (source instanceof OffscreenCanvas && source.width === 16)
          await new Promise(resolve => setTimeout(resolve, 80));
        return bitmap;
      };
      await import(${JSON.stringify(new URL('/src/engine/worker.ts', location.href).href)});
      self.postMessage({ type: 'test-ready' });
    `;
    const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
    const worker = new Worker(url, { type: 'module' });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Slow GIF worker did not initialize')),
        5000
      );
      worker.addEventListener('error', (event) => reject(new Error(event.message)), { once: true });
      worker.addEventListener('message', function ready(event) {
        if (event.data.type !== 'test-ready') return;
        clearTimeout(timeout);
        worker.removeEventListener('message', ready);
        resolve();
      });
    });
    const surface = document.createElement('canvas');
    surface.width = surface.height = 64;
    document.body.append(surface);
    const offscreen = surface.transferControlToOffscreen();
    const file = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'slow.gif');
    const bitmap = await createImageBitmap(file);
    const context = new OffscreenCanvas(1, 1).getContext('2d');
    let nextId = 0;
    const color = (frame) => {
      context.drawImage(frame, 32, 32, 1, 1, 0, 0, 1, 1);
      frame.close();
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    try {
      worker.postMessage({ type: 'init', canvas: offscreen }, [offscreen]);
      worker.postMessage({ type: 'set_resolution', width: 64, height: 64 });
      worker.postMessage({ type: 'load_image', assetId: 'gif', file, bitmap, requestId: 1 }, [
        bitmap
      ]);
      worker.postMessage({
        type: 'update_edit_list',
        revision: 1,
        tracks: [{ id: 'v', kind: 'video', muted: false }],
        clips: [
          {
            id: 'gif',
            sourceId: 'gif',
            trackId: 'v',
            trackStart: 0,
            in: 0,
            out: 5,
            speed: 1,
            gain: 1
          }
        ]
      });
      const warm = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Slow GIF did not warm up')), 5000);
        const receive = (event) => {
          if (event.data.type !== 'preview_pass_complete') return;
          const value = color(event.data.bitmap);
          if (value[0] === 255) {
            clearTimeout(timeout);
            clearInterval(timer);
            worker.removeEventListener('message', receive);
            resolve(value);
          }
        };
        worker.addEventListener('message', receive);
        const timer = setInterval(
          () =>
            worker.postMessage({ type: 'seek', time: 0, requestId: ++nextId, includeBitmap: true }),
          140
        );
      });
      const colors = await new Promise((resolve) => {
        const observed = [];
        const receive = (event) => {
          if (event.data.type === 'preview_pass_complete') observed.push(color(event.data.bitmap));
        };
        worker.addEventListener('message', receive);
        let t = 0.25;
        const timer = setInterval(() => {
          worker.postMessage({
            type: 'play',
            playhead: t,
            requestId: ++nextId,
            includeBitmap: true
          });
          t += 0.005;
        }, 10);
        setTimeout(() => {
          clearInterval(timer);
          worker.removeEventListener('message', receive);
          resolve(observed);
        }, 350);
      });
      return { warm, colors };
    } finally {
      worker.terminate();
      URL.revokeObjectURL(url);
      surface.remove();
    }
  }, gif);
  assert.deepEqual(duringPlayback.warm, red);
  assert.ok(
    duringPlayback.colors.some((pixel) => pixel[2] === 255),
    JSON.stringify(duringPlayback)
  );
  console.log('✓ slow-decoding GIF frames continue to paint during playback');

  const exports = await page.evaluate(async () => {
    const m = await import('/node_modules/.vite/deps/mediabunny.js');
    const { assets } = await import('/src/state/document.svelte.ts');
    const { fileStore } = await import('/src/engine/mediaStore.ts');
    const { prepareExport } = await import('/src/engine/exportPlan.ts');
    const { executeExport } = await import('/src/engine/exportPipeline.ts');
    const { TransactionalDestination } = await import('/src/engine/exportDestinations.ts');
    const asset = assets.find((a) => a.name === 'animation.gif');
    const results = [];
    const clip = {
      clipId: 'gif',
      assetId: asset.id,
      kind: 'image',
      trackKind: 'video',
      trackIndex: 0,
      trackStart: 0,
      in: 0.1,
      out: 1.3,
      speed: 2,
      gain: 1,
      muted: false
    };
    for (const format of ['webm', 'mp4']) {
      const plan = await prepareExport({
        clips: [clip],
        files: new Map([[asset.id, fileStore.get(asset.id)]]),
        settings: { fps: 30, quality: 'low', format, resolution: 'source', fastConcat: false },
        width: 32,
        height: 32,
        totalDuration: 0.6,
        filename: 'gif'
      });
      const selected = {
        ...plan,
        candidates: plan.candidates.filter((c) => (format === 'mp4' ? c.software : !c.software))
      };
      const result = await executeExport(selected, new TransactionalDestination(), {
        signal: new AbortController().signal,
        audioBuffers: new Map(),
        onProgress() {},
        worker: format === 'webm'
      });
      const input = new m.Input({ source: new m.BlobSource(result.blob), formats: m.ALL_FORMATS });
      try {
        const sink = new m.VideoSampleSink(await input.getPrimaryVideoTrack());
        const canvas = new OffscreenCanvas(32, 32),
          context = canvas.getContext('2d');
        const colors = [];
        for (const time of [0, 0.1, 0.25]) {
          const sample = await sink.getSample(time);
          sample.draw(context, 0, 0, 32, 32);
          sample.close();
          const [r, , b] = context.getImageData(16, 16, 1, 1).data;
          colors.push(r > 180 && b < 70 ? 'red' : b > 180 && r < 70 ? 'blue' : `${r}/${b}`);
        }
        results.push({ format, colors });
      } finally {
        input.dispose();
      }
    }
    return results;
  });
  for (const result of exports)
    assert.deepEqual(result.colors, ['red', 'blue', 'red'], JSON.stringify(result));
  console.log('✓ native WebM and software MP4 export animate GIFs at trimmed source times');

  await input.setInputFiles({ name: 'zoom.wav', mimeType: 'audio/wav', buffer: waveFixture() });
  await waitForResolvedFunction(page, async () => {
    const { assets } = await import('/src/state/document.svelte.ts');
    const { getWaveform } = await import('/src/engine/visuals.svelte.ts');
    const asset = assets.find((a) => a.name === 'zoom.wav');
    return !!(asset && getWaveform(asset.id));
  });
  const detail = await page.evaluate(async () => {
    const { assets, addAssetToTimeline } = await import('/src/state/document.svelte.ts');
    const { readWaveformDetail } = await import('/src/engine/visuals.svelte.ts');
    const { ui, seek } = await import('/src/state/ui.svelte.ts');
    const asset = assets.find((a) => a.name === 'zoom.wav');
    addAssetToTimeline(asset, 0);
    seek(0);
    ui.zoom = 320;
    const peaks = await readWaveformDetail(
      asset.id,
      0,
      0.02,
      64,
      asset.duration,
      new AbortController().signal
    );
    return { maximum: Math.max(...peaks), silent: peaks.filter((p) => p === 0).length };
  });
  assert.equal(detail.maximum, 255);
  assert.ok(detail.silent > 60, JSON.stringify(detail));
  const waveform = page.locator('.clip--audio .clip-wave-svg');
  await waveform.waitFor();
  const resolution = await waveform.evaluate((svg) => ({
    width: svg.getBoundingClientRect().width,
    bars: svg.querySelector('path').getAttribute('d').split('M').length - 1,
    clipWidth: svg.parentElement.getBoundingClientRect().width
  }));
  assert.ok(
    resolution.clipWidth > 18000 &&
      resolution.width < 1500 &&
      resolution.bars >= resolution.width - 1,
    JSON.stringify(resolution)
  );
  await page.evaluate(async () => {
    const { assets, doc, dispatch } = await import('/src/state/document.svelte.ts');
    const asset = assets.find((a) => a.name === 'zoom.wav');
    dispatch({ type: 'SELECT', id: doc.clips.find((c) => c.sourceId === asset.id).id });
    dispatch({ type: 'SPEED', v: 0.1 });
  });
  await page.waitForFunction(() => {
    const path =
      document.querySelector('.clip--audio .clip-wave-svg path')?.getAttribute('d') ?? '';
    const bars = path.split('M').length - 1;
    const silent = path.split('v1.0').length - 1;
    return bars > 100 && silent / bars > 0.95;
  });
  assert.deepEqual(errors, []);
  console.log(
    '✓ long audio clips retain one real waveform bar per visible pixel, with PCM refinement for deep zoom'
  );
} finally {
  await closeCheckHarness(server, browser);
}
