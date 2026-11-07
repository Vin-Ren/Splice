import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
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
  const useFirefox = process.env.SPLICE_TEST_BROWSER === 'firefox';
  browser = await launchCheckBrowser(useFirefox ? firefox : chromium);
  const page = await createIsolatedPage(browser, { viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
    Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: 8 });
    Object.defineProperty(navigator, 'deviceMemory', { configurable: true, value: 8 });
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.tl-scroll').waitFor();
  await page.evaluate(async () => {
    const m = await import('/node_modules/.vite/deps/mediabunny.js');
    const { assets, dispatch } = await import('/src/state/document.svelte.ts');
    const { fileStore } = await import('/src/engine/mediaStore.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    const visuals = await import('/src/engine/visuals.svelte.ts');
    const canvas = new OffscreenCanvas(320, 180);
    const ctx = canvas.getContext('2d');
    const output = new m.Output({ format: new m.WebMOutputFormat(), target: new m.BufferTarget() });
    const video = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 200000 });
    output.addVideoTrack(video);
    await output.start();
    for (let frame = 0; frame < 100; frame++) {
      ctx.fillStyle = `hsl(${frame * 3.6} 75% 40%)`;
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#fff';
      ctx.font = '30px sans-serif';
      ctx.fillText(String(frame), 140, 100);
      await video.add(frame / 10, 0.1);
    }
    video.close();
    await output.finalize();
    const file = new File([output.target.buffer], 'visuals.webm', { type: 'video/webm' });
    fileStore.set('visual-video', file);
    const imageUrl = URL.createObjectURL(
      new Blob(
        [
          '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="60" height="60" fill="navy"/><rect x="60" width="60" height="60" fill="gold"/></svg>'
        ],
        { type: 'image/svg+xml' }
      )
    );
    assets.push(
      {
        id: 'visual-video',
        kind: 'video',
        name: 'Colors',
        duration: 10,
        width: 320,
        height: 180,
        missing: false
      },
      {
        id: 'visual-image',
        kind: 'image',
        name: 'Still',
        duration: 5,
        width: 120,
        height: 60,
        objectUrl: imageUrl,
        missing: false
      }
    );
    const clip = (id, start, out) => ({
      id,
      sourceId: id,
      trackId: 'visual-track',
      trackStart: start,
      in: 0,
      out,
      speed: 1,
      gain: 1
    });
    dispatch({
      type: 'RESET',
      doc: {
        clips: [clip('visual-video', 0, 10), clip('visual-image', 12, 5)],
        tracks: [{ id: 'visual-track', name: 'Visuals', kind: 'video', muted: false }],
        selectedClipIds: [],
        selectedClipId: null,
        markers: []
      }
    });
    ui.zoom = 40;
    window.visualTest = { ...visuals, ui, fileStore, file };
    await visuals.generateThumbnails('visual-video', file, 10, 4);
  });
  await page.waitForFunction(() =>
    window.visualTest
      .getThumbnails('visual-video')
      ?.some(
        (frame) =>
          Math.abs(frame.t - Number(document.querySelector('.film-cell')?.dataset.sourceTime)) <=
          (document.querySelector('.film-cell')?.getBoundingClientRect().width ?? 0) /
            window.visualTest.ui.zoom /
            4
      )
  );
  const before = await page.locator('.film-cell').evaluateAll((cells) =>
    cells.map((cell) => ({
      width: cell.getBoundingClientRect().width,
      time: Number(cell.dataset.sourceTime)
    }))
  );
  await page.evaluate(() => {
    window.visualTest.ui.zoom = 160;
  });
  await page.waitForFunction(
    () => Number(document.querySelector('.film-cell')?.dataset.sourceTime) < 0.5
  );
  await page.waitForFunction(() =>
    window.visualTest
      .getThumbnails('visual-video')
      ?.some(
        (frame) =>
          Math.abs(frame.t - Number(document.querySelector('.film-cell')?.dataset.sourceTime)) <=
          (document.querySelector('.film-cell')?.getBoundingClientRect().width ?? 0) /
            window.visualTest.ui.zoom /
            4
      )
  );
  const after = await page.locator('.film-cell').evaluateAll((cells) =>
    cells.map((cell) => ({
      width: cell.getBoundingClientRect().width,
      time: Number(cell.dataset.sourceTime)
    }))
  );
  assert.equal(after[0].width, before[0].width);
  assert.ok(after[1].time - after[0].time < before[1].time - before[0].time);
  assert.ok(after.length > before.length && after.length <= 96);
  const imageStyle = await page.locator('.clip-img-strip').evaluate((el) => ({
    size: getComputedStyle(el).backgroundSize,
    repeat: getComputedStyle(el).backgroundRepeat
  }));
  assert.equal(imageStyle.size, 'auto 100%');
  assert.equal(imageStyle.repeat, 'repeat-x');
  console.log(
    '✓ video tiles stay fixed in size and decode finer source samples as zoom increases; still images repeat'
  );
  await page.locator('.tl-scroll').evaluate((el) => {
    el.scrollLeft = 500;
  });
  await page.waitForFunction(
    () => Number(document.querySelector('.film-cell')?.dataset.sourceTime) > 2
  );
  await page.waitForFunction(() =>
    window.visualTest
      .getThumbnails('visual-video')
      ?.some(
        (frame) =>
          Math.abs(frame.t - Number(document.querySelector('.film-cell')?.dataset.sourceTime)) <=
          (document.querySelector('.film-cell')?.getBoundingClientRect().width ?? 0) /
            window.visualTest.ui.zoom /
            4
      )
  );
  await page.screenshot({ path: '/tmp/splice-filmstrip-detail.png' });
  const rapidZoom = await page.evaluate(async () => {
    const v = window.visualTest;
    const failures = [];
    v.ui.zoom = 320;
    v.requestThumbnails(
      'visual-video',
      v.file,
      10,
      Array.from({ length: 200 }, (_, i) => i / 20),
      'stress'
    );
    // Keep a fixed render window to load the initial thumbnail set before rapid zoom starts.
    await new Promise((resolve) => setTimeout(resolve, 250));
    for (const zoom of [300, 260, 200, 160, 100, 80, 40, 160, 320, 160, 80, 40]) {
      v.ui.zoom = zoom;
      // This interval deliberately stresses redraw cadence while zoom changes faster than decoding.
      await new Promise((resolve) => setTimeout(resolve, 24));
      const urls = [...document.querySelectorAll('.film-cell')].map(
        (el) => getComputedStyle(el).backgroundImage.match(/url\(["']?(.*?)["']?\)/)?.[1]
      );
      if (!urls.length || urls.some((url) => !url || !v.thumbnailUrlAlive(url)))
        failures.push(zoom);
      await Promise.all(
        [...new Set(urls)].filter(Boolean).map(async (url) => {
          const image = new Image();
          image.src = url;
          try {
            await image.decode();
          } catch {
            failures.push(`decode ${zoom}`);
          }
        })
      );
    }
    return failures;
  });
  assert.deepEqual(rapidZoom, [], 'rapid zoom must retain valid decoded thumbnail backgrounds');
  await page.evaluate(() => window.visualTest.cancelThumbnailWindow('visual-video', 'stress'));
  // Wait through the canceled request's processing window to catch late/revoked thumbnail URLs.
  await page.waitForTimeout(450);
  console.log('✓ rapid zoom-out keeps decoded frames visible without revoked or empty backgrounds');
  await page.evaluate(async () => {
    const v = window.visualTest;
    await v.generateThumbnails('obsolete-window', v.file, 10, 1);
    v.requestThumbnails('obsolete-window', v.file, 10, [0.111, 0.222, 0.333, 0.444], 'zone');
    v.cancelThumbnailWindow('obsolete-window', 'zone');
    v.requestThumbnails('obsolete-window', v.file, 10, [8.111, 8.222], 'zone');
  });
  await page.waitForFunction(() => !window.visualTest.isGenerating('obsolete-window'));
  const windowTimes = await page.evaluate(() =>
    window.visualTest.getThumbnails('obsolete-window').map((frame) => frame.t)
  );
  assert.ok(windowTimes.includes(8.111) && windowTimes.includes(8.222));
  assert.ok(!windowTimes.some((time) => [0.111, 0.222, 0.333, 0.444].includes(time)));
  await page.evaluate(async () => {
    const v = window.visualTest;
    const { doc, assets } = await import('/src/state/document.svelte.ts');
    for (let i = 0; i < 12; i++)
      doc.tracks.push({ id: `hidden-track-${i}`, name: 'Extra', kind: 'video', muted: false });
    assets.push({
      id: 'hidden-video',
      kind: 'video',
      name: 'Offscreen',
      duration: 10,
      width: 320,
      height: 180,
      missing: false
    });
    v.fileStore.set('hidden-video', v.file);
    doc.clips.push({
      id: 'hidden-clip',
      sourceId: 'hidden-video',
      trackId: 'hidden-track-11',
      trackStart: 0,
      in: 0,
      out: 10,
      speed: 1,
      gain: 1
    });
  });
  // Observe a full background thumbnail request window to ensure offscreen clips stay unrequested.
  await page.waitForTimeout(500);
  assert.equal(
    await page.evaluate(() => window.visualTest.getThumbnails('hidden-video')),
    undefined
  );
  console.log(
    '✓ obsolete viewport requests are discarded and offscreen tracks do not request detailed samples'
  );
  await page.evaluate(() => {
    const v = window.visualTest;
    v.requestThumbnails(
      'visual-video',
      v.file,
      10,
      Array.from({ length: 200 }, (_, i) => i / 20)
    );
  });
  // This stress window lets the bounded-cache request finish before checking its cap.
  await page.waitForTimeout(500);
  assert.ok(
    await page.evaluate(() => window.visualTest.getThumbnails('visual-video').length <= 96)
  );
  await page.evaluate(() => {
    const v = window.visualTest;
    v.requestThumbnails('visual-video', v.file, 10, [0.123, 0.456, 0.789]);
    v.fileStore.delete('visual-video');
    v.releaseVisuals(['visual-video']);
  });
  // Keep the release test open long enough for an in-flight decode to attempt completion.
  await page.waitForTimeout(300);
  assert.equal(
    await page.evaluate(() => window.visualTest.getThumbnails('visual-video')),
    undefined
  );
  assert.equal(await page.evaluate(() => window.visualTest.isGenerating('visual-video')), false);
  console.log(
    '✓ scrolling requests visible samples; cache stays bounded and release cancels in-flight frames'
  );
  await page.evaluate(async () => {
    const v = window.visualTest;
    Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: 4 });
    await v.generateThumbnails('low-power', v.file, 10, v.thumbnailCount(10));
    v.requestThumbnails('low-power', v.file, 10, [0, 1, 2, 3]);
  });
  // Give low-power thumbnail scheduling time to honor its one-poster policy.
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.visualTest.getThumbnails('low-power').length), 1);
  console.log('✓ low-power devices keep the single-poster policy');
  assert.deepEqual(errors, []);
} finally {
  await closeCheckHarness(server, browser);
}
