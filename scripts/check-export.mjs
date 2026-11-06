import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const REAL_MEDIA_PATH =
  process.env.SPLICE_TEST_MEDIA ||
  path.join(os.homedir(), 'Downloads', 'Grow Together With COMPFEST [9CCkPeDKEPs].webm');
const hasRealMedia = fs.existsSync(REAL_MEDIA_PATH);

const server = await createServer({
  server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: { include: ['mediabunny', '@soundtouchjs/core'] }
});

let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
      '/home/ren/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
  });

  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.tl-scroll').waitFor();

  if (hasRealMedia) {
    console.log(`Using real media file: ${REAL_MEDIA_PATH}`);
    const fileInput = page.locator('input[type=file][multiple]').first();
    await fileInput.setInputFiles(REAL_MEDIA_PATH);

    // Wait until asset metadata is fully loaded
    let asset;
    for (let i = 0; i < 40; i++) {
      asset = await page.evaluate(async () => {
        const { assets } = await import('/src/state/document.svelte.ts');
        const a = assets.find((x) => x.name.includes('COMPFEST'));
        return a && !a.loading && a.duration > 0
          ? { id: a.id, name: a.name, duration: a.duration, width: a.width, height: a.height }
          : null;
      });
      if (asset) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(asset, 'Asset should be loaded with positive duration');
    assert.equal(asset.width, 1080);
    assert.equal(asset.height, 1080);
    assert.ok(asset.duration > 120, 'Expected duration around 126s');

    // Verify source rates
    const rates = await page.evaluate(async (assetId) => {
      const { fileStore } = await import('/src/engine/mediaStore.ts');
      const { readSourceRates } = await import('/src/engine/exportBitrate.ts');
      const file = fileStore.get(assetId);
      return readSourceRates(file);
    }, asset.id);
    assert.ok(rates.video > 30000 && rates.video < 70000, `Unexpected video rate: ${rates.video}`);
    assert.ok(
      rates.audio > 100000 && rates.audio < 180000,
      `Unexpected audio rate: ${rates.audio}`
    );
    assert.equal(rates.hasAudio, true);
    console.log('✓ source rate probing correctly reads real video and audio track rates');

    // Add clip to timeline and open export dialog
    await page.evaluate(async (assetId) => {
      const { dispatch, assets, project } = await import('/src/state/document.svelte.ts');
      const { ui } = await import('/src/state/ui.svelte.ts');
      const a = assets.find((x) => x.id === assetId);
      dispatch({
        type: 'RESET',
        doc: {
          clips: [
            {
              id: 'real-clip',
              sourceId: a.id,
              trackId: 'v',
              trackStart: 0,
              in: 0,
              out: a.duration,
              speed: 1,
              gain: 1
            }
          ],
          tracks: [{ id: 'v', kind: 'video', name: 'Video', muted: false }],
          selectedClipId: null,
          selectedClipIds: []
        }
      });
      project.settings.format = 'webm';
      project.settings.fastConcat = true;
      ui.exportJob = { status: 'setup', pct: 0, etaSec: null };
    }, asset.id);

    const dialog = page.locator('.export-dialog');
    await dialog.waitFor();

    // 1. Fast Remux estimate with WebM (eligible)
    await page.waitForFunction(() => {
      const el = document.querySelector('.export-dialog');
      return el?.textContent?.includes('Fast Remux estimate');
    });
    const remuxField = await dialog
      .locator('.export-field')
      .filter({ hasText: 'SIZE ESTIMATE' })
      .innerText();
    const remuxNote = await dialog.locator('.export-note').nth(1).innerText();
    assert.match(remuxField, /≈ 2\.[89] MB/);
    assert.match(remuxNote, /Fast Remux estimate/);
    assert.equal(
      await dialog.getByRole('button', { name: /REFINE WITH SAMPLE ENCODE/i }).count(),
      0
    );
    console.log('✓ fast remux estimate matches real source file size (~2.8-2.9 MB)');

    // 2. Uncheck Fast Remux -> Automatically computes sample encode and shows Computing... while loading
    const fastRemuxCheck = dialog.locator('input[type=checkbox]');
    await fastRemuxCheck.uncheck();

    // Verify it transitions into Computing... state
    await page.waitForFunction(
      () => {
        const el = document.querySelector('.export-dialog');
        return el?.textContent?.includes('Sampled estimate');
      },
      {},
      { timeout: 60000 }
    );
    const sampledField = await dialog
      .locator('.export-field')
      .filter({ hasText: 'SAMPLED SIZE' })
      .innerText();
    const sampledNote = await dialog.locator('.export-note').nth(1).innerText();
    assert.match(sampledField, /≈ [34]\.[0-9] MB/);
    assert.match(sampledNote, /Sampled estimate · encoded 10\.0s across 5 timeline position\(s\)/);
    assert.equal(
      await dialog.getByRole('button', { name: /REFINE WITH SAMPLE ENCODE/i }).count(),
      0
    );
    console.log(
      '✓ unchecking fast remux automatically computes content-aware sample estimate (~3.6 MB)'
    );

    // 3. Quality change automatically recomputes sample estimate
    const qualitySelect = dialog.locator('select').nth(2);
    await qualitySelect.selectOption('high');
    await page.waitForFunction(() => {
      const el = document.querySelector('.export-dialog');
      return (
        el?.textContent?.includes('SAMPLED SIZE') && !el?.textContent?.includes('Computing...')
      );
    });
    const highField = await dialog
      .locator('.export-field')
      .filter({ hasText: 'SAMPLED SIZE' })
      .innerText();
    assert.match(highField, /≈/);
    console.log('✓ changing export quality automatically recomputes sample encode');
  } else {
    console.log('Real media not found at path; running in-memory media verification');
    await page.evaluate(async () => {
      const m = await import('/node_modules/.vite/deps/mediabunny.js');
      const { fileStore } = await import('/src/engine/mediaStore.ts');
      const { assets, dispatch, project } = await import('/src/state/document.svelte.ts');
      const { ui } = await import('/src/state/ui.svelte.ts');
      const canvas = new OffscreenCanvas(320, 240);
      const ctx = canvas.getContext('2d');
      const output = new m.Output({
        format: new m.WebMOutputFormat(),
        target: new m.BufferTarget()
      });
      const video = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 200000 });
      output.addVideoTrack(video);
      await output.start();
      for (let f = 0; f < 30; f++) {
        ctx.fillStyle = f % 2 === 0 ? '#111' : '#333';
        ctx.fillRect(0, 0, 320, 240);
        await video.add(f / 15, 1 / 15);
      }
      video.close();
      await output.finalize();
      const file = new File([output.target.buffer], 'synthetic.webm', { type: 'video/webm' });
      fileStore.set('synth', file);
      assets.push({
        id: 'synth',
        name: 'synthetic.webm',
        kind: 'video',
        width: 320,
        height: 240,
        duration: 2,
        missing: false,
        loading: false
      });
      dispatch({
        type: 'RESET',
        doc: {
          clips: [
            {
              id: 'synth-clip',
              sourceId: 'synth',
              trackId: 'v',
              trackStart: 0,
              in: 0,
              out: 2,
              speed: 1,
              gain: 1
            }
          ],
          tracks: [{ id: 'v', kind: 'video', name: 'Video', muted: true }],
          selectedClipId: null,
          selectedClipIds: []
        }
      });
      project.settings.format = 'webm';
      project.settings.fastConcat = false;
      ui.exportJob = { status: 'setup', pct: 0, etaSec: null };
    });

    const dialog = page.locator('.export-dialog');
    await dialog.waitFor();

    await page.waitForFunction(() => {
      const el = document.querySelector('.export-dialog');
      return el?.textContent?.includes('SIZE ESTIMATE') && el?.textContent?.includes('≈');
    });
    const estField = await dialog
      .locator('.export-field')
      .filter({ hasText: 'SAMPLED SIZE' })
      .innerText();
    assert.match(estField, /≈/);
    assert.equal(
      await dialog.getByRole('button', { name: /REFINE WITH SAMPLE ENCODE/i }).count(),
      0
    );
    console.log('✓ sample encode refinement automatically produces content-aware estimate');
  }

  // A selected range is exportable even with loop playback paused.
  await page.evaluate(async () => {
    const { dispatch, project } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.exportJob = null;
    dispatch({ type: 'ADD_MARKER', id: 'export-start', time: 0.5 });
    dispatch({ type: 'ADD_MARKER', id: 'export-end', time: 1.25 });
    ui.loopMarkerIds = ['export-start', 'export-end'];
    ui.loop = false;
    ui.playbackRate = 4;
    ui.playbackVolumePercent = 180;
    project.settings.duration = 2;
    project.settings.format = 'webm';
    project.settings.fps = 24;
    project.settings.quality = 'low';
    project.settings.resolution = 'custom';
    project.settings.customWidth = 320;
    project.settings.customHeight = 180;
  });
  for (const fast of [false, true]) {
    await page.evaluate(async (fast) => {
      const { project } = await import('/src/state/document.svelte.ts');
      project.settings.fastConcat = fast;
      if (fast) project.settings.resolution = 'source';
    }, fast);
    await page.getByRole('button', { name: 'EXPORT', exact: true }).click();
    const rangeOption = page.getByRole('checkbox', {
      name: 'EXPORT SELECTED MARKER RANGE',
      exact: true
    });
    assert.equal(await rangeOption.isChecked(), false);
    assert.equal(await page.getByTestId('export-duration').innerText(), '0:02');
    await rangeOption.check();
    assert.equal(await page.getByTestId('export-duration').innerText(), '0:00.75');
    await rangeOption.uncheck();
    assert.equal(await page.getByTestId('export-duration').innerText(), '0:02');
    await rangeOption.check();
    await page.getByRole('button', { name: 'START EXPORT', exact: true }).click();
    await page.waitForFunction(() =>
      /EXPORT COMPLETE|EXPORT FAILED/.test(
        document.querySelector('.export-status')?.textContent ?? ''
      )
    );
    const exportedRange = await page.evaluate(async () => {
      const { ui } = await import('/src/state/ui.svelte.ts');
      const job = ui.exportJob;
      if (job.status !== 'done')
        return { error: `${job.status}: ${job.message}`, log: [...ui.exportLog] };
      const m = await import('/node_modules/.vite/deps/mediabunny.js');
      const blob = await fetch(job.url).then((r) => r.blob());
      const input = new m.Input({ source: new m.BlobSource(blob), formats: m.ALL_FORMATS });
      try {
        return { duration: await input.computeDuration(), filename: job.filename };
      } finally {
        input.dispose();
      }
    });
    assert.equal(exportedRange.error, undefined);
    assert.ok(Math.abs(exportedRange.duration - 0.75) < 0.09, JSON.stringify(exportedRange));
    assert.match(exportedRange.filename, /_range\.webm$/);
    await page.getByRole('button', { name: 'CLOSE', exact: true }).click();
  }
  console.log(
    '✓ selected marker range exports a rebased 0.75s file with and without Fast Remux enabled'
  );

  assert.deepEqual(errors, [], 'Expected no uncaught page errors');
} finally {
  await browser?.close();
  await server.close();
}
