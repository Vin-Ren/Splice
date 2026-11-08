import assert from 'node:assert/strict';
import {
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  closeCheckHarness
} from './check-harness.mjs';

const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser();
  const page = await browser.newPage({
    viewport: { width: 640, height: 360 },
    deviceScaleFactor: 1
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.location().url.includes('fonts.googleapis.com'))
      errors.push(`${message.text()} ${JSON.stringify(message.location())}`);
  });
  page.on('requestfailed', (request) => {
    if (!request.url().includes('fonts.googleapis.com'))
      errors.push(`${request.url()} ${request.failure()?.errorText}`);
  });
  await page.goto(server.resolvedUrls.local[0]);
  const result = await page.evaluate(async () => {
    const m = await import('/node_modules/.vite/deps/mediabunny.js');
    const canvas = new OffscreenCanvas(320, 180),
      context = canvas.getContext('2d');
    context.fillStyle = '#dc2626';
    context.fillRect(0, 0, 320, 180);
    const output = new m.Output({ target: new m.BufferTarget(), format: new m.WebMOutputFormat() });
    const source = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 250000 });
    output.addVideoTrack(source, { frameRate: 15 });
    await output.start();
    for (let frame = 0; frame < 15; frame++) await source.add(frame / 15, 1 / 15);
    source.close();
    await output.finalize();
    const file = new File([output.target.buffer], 'worker-fixture.webm');

    const surface = document.createElement('canvas');
    surface.id = 'transform-worker-surface';
    surface.width = 320;
    surface.height = 180;
    surface.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:180px';
    document.body.append(surface);
    const worker = new Worker('/src/engine/worker.ts', { type: 'module' });
    worker.addEventListener('error', (event) =>
      console.error('transform worker error', event.message)
    );
    worker.addEventListener('messageerror', () => console.error('transform worker message error'));
    window.transformWorker = worker;
    const offscreen = surface.transferControlToOffscreen();
    worker.postMessage({ type: 'init', canvas: offscreen }, [offscreen]);
    worker.postMessage({ type: 'set_resolution', width: 320, height: 180 });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Worker video source did not load')),
        10000
      );
      worker.addEventListener('message', function ready(event) {
        if (event.data?.type === 'source_error') {
          clearTimeout(timeout);
          worker.removeEventListener('message', ready);
          reject(new Error(event.data.message));
        }
        if (event.data?.type !== 'source_ready') return;
        clearTimeout(timeout);
        worker.removeEventListener('message', ready);
        resolve(event.data);
      });
      worker.postMessage({ type: 'load_source', assetId: 'video', file, requestId: 1 });
    }).then((pass) => console.log('worker pass', JSON.stringify(pass)));
    const imageCanvas = new OffscreenCanvas(320, 180),
      imageContext = imageCanvas.getContext('2d');
    imageContext.fillStyle = '#2563eb';
    imageContext.fillRect(0, 0, 320, 180);
    const bitmap = await createImageBitmap(imageCanvas);
    worker.postMessage({ type: 'load_image', assetId: 'image', bitmap }, [bitmap]);
    worker.postMessage({
      type: 'update_edit_list',
      revision: 1,
      tracks: [
        { id: 'front', kind: 'video', muted: false },
        { id: 'back', kind: 'video', muted: false }
      ],
      clips: [
        {
          id: 'video-clip',
          sourceId: 'video',
          trackId: 'back',
          in: 0,
          out: 1,
          speed: 1,
          gain: 1,
          trackStart: 0
        },
        {
          id: 'image-clip',
          sourceId: 'image',
          trackId: 'front',
          in: 0,
          out: 1,
          speed: 1,
          gain: 1,
          trackStart: 0,
          transform: {
            x: 0.75,
            y: 0.5,
            scaleX: 0.5,
            scaleY: 0.5,
            rotation: 0,
            flipX: false,
            flipY: false
          }
        }
      ]
    });
    const pass = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Worker did not finish the preview pass')),
        5000
      );
      worker.addEventListener('message', function rendered(event) {
        if (event.data?.type !== 'preview_pass_complete' || event.data.requestId !== 7) return;
        clearTimeout(timeout);
        worker.removeEventListener('message', rendered);
        resolve(event.data);
      });
      worker.postMessage({ type: 'seek', time: 0, requestId: 7, includeBitmap: true });
    });
    const probe = document.createElement('canvas');
    probe.width = pass.bitmap.width;
    probe.height = pass.bitmap.height;
    const probeContext = probe.getContext('2d');
    probeContext.drawImage(pass.bitmap, 0, 0);
    const pixel = (x, y) => Array.from(probeContext.getImageData(x, y, 1, 1).data).slice(0, 3);
    const samples = { imageRegion: pixel(240, 90), videoRegion: pixel(80, 90) };
    pass.bitmap.close();

    const draftUpdates = [
      { seq: 1, x: 0.6 },
      { seq: 3, x: 0.25 },
      { seq: 2, x: 0.9 }
    ];
    const acknowledgments = await new Promise((resolve, reject) => {
      const seen = [];
      const timeout = setTimeout(() => {
        worker.removeEventListener('message', receive);
        reject(new Error(`Worker draft acknowledgments timed out: ${JSON.stringify(seen)}`));
      }, 5000);
      function receive(event) {
        if (event.data?.type !== 'transform_draft_ack') return;
        seen.push(event.data.seq);
        if (seen.length !== draftUpdates.length) return;
        clearTimeout(timeout);
        worker.removeEventListener('message', receive);
        resolve(seen);
      }
      worker.addEventListener('message', receive);
      for (const { seq, x } of draftUpdates)
        worker.postMessage({
          type: 'transform_draft',
          gestureId: 'rapid-transform',
          seq,
          revision: 1,
          clipId: 'image-clip',
          transform: {
            x,
            y: 0.5,
            scaleX: 0.5,
            scaleY: 0.5,
            rotation: 0,
            flipX: false,
            flipY: false
          }
        });
    });
    const finalPass = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Worker did not render the latest draft')),
        5000
      );
      worker.addEventListener('message', function rendered(event) {
        if (event.data?.type !== 'preview_pass_complete' || event.data.requestId !== 8) return;
        clearTimeout(timeout);
        worker.removeEventListener('message', rendered);
        resolve(event.data);
      });
      worker.postMessage({ type: 'seek', time: 0, requestId: 8, includeBitmap: true });
    });
    const finalProbe = document.createElement('canvas');
    finalProbe.width = finalPass.bitmap.width;
    finalProbe.height = finalPass.bitmap.height;
    const finalContext = finalProbe.getContext('2d');
    finalContext.drawImage(finalPass.bitmap, 0, 0);
    const finalPixel = (x, y) => Array.from(finalContext.getImageData(x, y, 1, 1).data).slice(0, 3);
    const latestDraftPixels = { imageRegion: finalPixel(80, 90), videoRegion: finalPixel(240, 90) };
    finalPass.bitmap.close();

    const transformBench = [];
    let requestId = 100;
    let revision = 20;
    for (const layerCount of [1, 2, 4, 5]) {
      const tracks = Array.from({ length: layerCount }, (_, index) => ({
        id: `bench-track-${index}`,
        kind: 'video',
        muted: false
      }));
      const clips = Array.from({ length: layerCount }, (_, index) => ({
        id: `bench-clip-${index}`,
        sourceId: 'video',
        trackId: `bench-track-${index}`,
        in: 0,
        out: 1,
        speed: 1,
        gain: 1,
        trackStart: 0
      }));
      worker.postMessage({ type: 'update_edit_list', revision, tracks, clips });
      const requestPreview = (id) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error(`Bench preview ${id} timed out`)),
            5000
          );
          worker.addEventListener('message', function rendered(event) {
            if (event.data?.type !== 'preview_pass_complete' || event.data.requestId !== id) return;
            clearTimeout(timeout);
            worker.removeEventListener('message', rendered);
            resolve(event.data);
          });
          worker.postMessage({ type: 'seek', time: 0, requestId: id });
        });
      const warmPass = await requestPreview(requestId++);
      const getSamplesBefore = warmPass.previewGetSampleCalls;
      const renderTimesMs = [];
      let latest = null;
      for (let iteration = 0; iteration < 6; iteration++) {
        const clipIndex = iteration % layerCount;
        worker.postMessage({
          type: 'transform_draft',
          gestureId: `bench-${layerCount}`,
          seq: iteration + 1,
          revision,
          clipId: `bench-clip-${clipIndex}`,
          transform: {
            x: 0.4 + iteration * 0.01,
            y: 0.5,
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            flipX: false,
            flipY: false
          }
        });
        latest = await requestPreview(requestId++);
        renderTimesMs.push(latest.previewRenderMs);
      }
      const sortedTimes = [...renderTimesMs].sort((a, b) => a - b);
      transformBench.push({
        layers: layerCount,
        output: '320x180',
        warmDecodeCalls: latest.previewGetSampleCalls - getSamplesBefore,
        pausedFrameReuseDelta: latest.previewPausedFrameReuses - warmPass.previewPausedFrameReuses,
        renderP50Ms: sortedTimes[Math.floor(sortedTimes.length / 2)],
        renderP95Ms: sortedTimes[Math.ceil(sortedTimes.length * 0.95) - 1]
      });
      revision++;
    }
    worker.terminate();
    return {
      pass: { ...pass, bitmap: undefined },
      samples,
      acknowledgments,
      latestDraft: {
        metrics: {
          previewGetSampleCalls: finalPass.previewGetSampleCalls,
          previewPausedFrameReuses: finalPass.previewPausedFrameReuses
        },
        pixels: latestDraftPixels
      },
      transformBench
    };
  });
  const samples = result.samples;
  console.log('worker pass', JSON.stringify({ pass: result.pass, samples }));
  assert.deepEqual(errors, []);
  assert.ok(samples.imageRegion[2] > 150 && samples.imageRegion[0] < 100, samples);
  assert.ok(samples.videoRegion[0] > 130 && samples.videoRegion[2] < 100, samples);
  assert.deepEqual(result.acknowledgments.sort(), [1, 2, 3]);
  assert.equal(result.latestDraft.metrics.previewGetSampleCalls, 1);
  assert.ok(result.latestDraft.metrics.previewPausedFrameReuses >= 1);
  assert.ok(result.latestDraft.pixels.imageRegion[2] > 150, result.latestDraft);
  assert.ok(result.latestDraft.pixels.videoRegion[0] > 130, result.latestDraft);
  for (const sample of result.transformBench) {
    assert.equal(sample.warmDecodeCalls, sample.layers > 4 ? 6 : 0, sample);
    if (sample.layers > 1 && sample.layers <= 4)
      assert.equal(sample.pausedFrameReuseDelta, sample.layers * 6, sample);
    if (sample.layers > 4) assert.equal(sample.pausedFrameReuseDelta, 4 * 6, sample);
    assert.ok(Number.isFinite(sample.renderP50Ms) && Number.isFinite(sample.renderP95Ms), sample);
  }
  console.log('paused transform benchmark', JSON.stringify(result.transformBench));
  console.log(
    JSON.stringify(
      { test: 'worker-image-video-transform', ...samples, latestDraft: result.latestDraft },
      null,
      2
    )
  );
} finally {
  await closeCheckHarness(server, browser);
}
