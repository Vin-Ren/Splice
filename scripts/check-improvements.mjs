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
  const page = await createIsolatedPage(browser, { viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.tl-scroll').waitFor();
  // Generate actual video + audio; never touch user media or submit a report.
  const bytes = await page.evaluate(async () => {
    const m = await import('/node_modules/.vite/deps/mediabunny.js');
    const canvas = new OffscreenCanvas(320, 180);
    canvas.getContext('2d').fillRect(0, 0, 320, 180);
    const output = new m.Output({ format: new m.WebMOutputFormat(), target: new m.BufferTarget() });
    const video = new m.CanvasSource(canvas, { codec: 'vp8', bitrate: 100000 });
    const audio = new m.AudioSampleSource({ codec: 'opus', bitrate: 96000 });
    output.addVideoTrack(video);
    output.addAudioTrack(audio);
    await output.start();
    const tone = new AudioBuffer({ numberOfChannels: 1, length: 72000, sampleRate: 48000 });
    const data = tone.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    await Promise.all([
      (async () => {
        for (let i = 0; i < 20; i++) await video.add(i / 10, 0.1);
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
    .setInputFiles({ name: 'tone.webm', mimeType: 'video/webm', buffer: Buffer.from(bytes) });
  await waitForResolvedFunction(page, async () => {
    const { assets } = await import('/src/state/document.svelte.ts');
    const { getWaveform } = await import('/src/engine/visuals.svelte.ts');
    return assets[0] && !assets[0].loading && !!getWaveform(assets[0].id);
  });
  await page.locator('.asset-add').click();
  await page.locator('.clip').first().click();
  // Check actual field editing, focus contrast and persistence data before splitting.
  for (const theme of ['light', 'dark']) {
    await page.evaluate(
      async (theme) => (await import('/src/state/ui.svelte.ts')).setTheme(theme),
      theme
    );
    const field = page.getByRole('textbox', { name: 'Start: seconds', exact: true });
    await field.hover();
    await field.focus();
    const colors = await field.evaluate((el) => {
      const css = getComputedStyle(el);
      return { color: css.color, background: css.backgroundColor };
    });
    assert.notEqual(colors.color, colors.background);
    assert.equal(
      await field.evaluate((el) => getComputedStyle(el).color),
      await page.locator('.props').evaluate((el) => getComputedStyle(el).color)
    );
    await page.screenshot({ path: `/tmp/splice-timecode-${theme}.png` });
  }
  await page.getByRole('spinbutton', { name: 'Left channel gain', exact: true }).fill('50');
  await page.getByRole('spinbutton', { name: 'Left channel gain', exact: true }).press('Tab');
  await page.getByRole('spinbutton', { name: 'Right channel gain', exact: true }).fill('150');
  await page.getByRole('spinbutton', { name: 'Right channel gain', exact: true }).press('Tab');
  const channelData = await page.evaluate(
    async () =>
      JSON.parse((await import('/src/state/document.svelte.ts')).exportProjectJSON()).clips[0]
  );
  assert.equal(channelData.leftGain, 0.5);
  assert.equal(channelData.rightGain, 1.5);
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'UNDO' });
    dispatch({ type: 'UNDO' });
  });
  await page.getByRole('button', { name: 'Split Audio (Track)', exact: true }).click();
  await page.locator('.clip--vid-double').first().click();
  await page.screenshot({ path: '/tmp/splice-properties-updated.png' });
  const separation = await page.evaluate(async () => {
    const { doc, exportProjectJSON } = await import('/src/state/document.svelte.ts');
    return {
      clips: JSON.parse(JSON.stringify(doc.clips)),
      tracks: JSON.parse(JSON.stringify(doc.tracks)),
      json: JSON.parse(exportProjectJSON())
    };
  });
  assert.equal(separation.clips.length, 2);
  assert.equal(await page.locator('.clip--video-only .clip-vid-bot').count(), 0);
  assert.equal(await page.locator('.clip--audio .clip-wave-svg').count(), 1);
  const videoOnly = page.locator('.clip--video-only');
  const videoHeight = await videoOnly.evaluate((el) => ({
    clip: el.clientHeight,
    strip: el.querySelector('.clip-vid-top').clientHeight
  }));
  assert.equal(videoHeight.strip, videoHeight.clip);
  assert.equal(separation.clips[0].audioDisabled, true);
  assert.equal(separation.clips[1].sourceId, separation.clips[0].sourceId);
  assert.equal(separation.json.clips[0].audioDisabled, true);
  await page.evaluate(async () => {
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' });
  });
  assert.equal(await page.locator('.clip').count(), 1);
  assert.equal(await page.locator('.clip-vid-bot').count(), 1);
  await page.evaluate(async () => {
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'REDO' });
  });
  assert.equal(await page.locator('.clip--audio').count(), 1);
  assert.equal(await page.locator('.clip--video-only .clip-vid-bot').count(), 0);
  await page.locator('.clip--audio').click();
  await page.getByRole('textbox', { name: 'Duration: seconds', exact: true }).fill('10');
  await page.getByRole('textbox', { name: 'Duration: seconds', exact: true }).press('Tab');
  const streamBounds = await page.evaluate(async () => {
    const { doc, assets } = await import('/src/state/document.svelte.ts');
    return {
      clip: JSON.parse(JSON.stringify(doc.clips.find((c) => !c.audioDisabled))),
      asset: JSON.parse(JSON.stringify(assets[0]))
    };
  });
  assert.ok(streamBounds.asset.audioDuration < streamBounds.asset.duration);
  assert.ok(Math.abs(streamBounds.clip.out - streamBounds.asset.audioDuration) < 0.001);
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  console.log(
    '✓ real audio split, per-channel fields, source stream bounds, focus contrast and undo/redo'
  );

  await page.evaluate(async () => {
    const { project } = await import('/src/state/document.svelte.ts');
    Object.assign(project.settings, {
      format: 'webm',
      fastConcat: false,
      resolution: 'custom',
      customWidth: 320,
      customHeight: 180,
      fps: 15,
      quality: 'low'
    });
  });
  await page.getByRole('button', { name: 'EXPORT', exact: true }).click();
  await page.getByRole('button', { name: /^(DOWNLOAD EXPORT|SAVE TO DISK)$/ }).click();
  try {
    await waitForResolvedFunction(
      page,
      () =>
        /EXPORT (COMPLETE|FAILED|CANCELED)/.test(
          document.querySelector('.export-status')?.textContent ?? ''
        ),
      undefined,
      { timeout: 30000 }
    );
  } catch {
    const state = await page.evaluate(async () => {
      const { ui } = await import('/src/state/ui.svelte.ts');
      return { job: ui.exportJob, log: ui.exportLog };
    });
    throw new Error(`Export did not finish: ${JSON.stringify(state)}; errors=${errors.join('; ')}`);
  }
  assert.match(
    await page.locator('.export-status').innerText(),
    /EXPORT COMPLETE/,
    `Export failed: ${await page.locator('.export-sub').allInnerTexts()}; errors=${errors.join('; ')}`
  );
  const outputRms = await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    const { AudioMixer } = await import('/src/engine/AudioMixer.ts');
    const probe = new AudioMixer();
    try {
      const bytes = await (await fetch(ui.exportJob.url)).arrayBuffer();
      const buffer = await probe.loadBuffer('output', bytes.slice(0), 'output.webm');
      if (!buffer) throw new Error('Export lost its audio');
      const data = buffer.getChannelData(0);
      let energy = 0;
      for (let i = 4800; i < Math.min(data.length, 48000); i++) energy += data[i] ** 2;
      return Math.sqrt(energy / (Math.min(data.length, 48000) - 4800));
    } finally {
      probe.destroy();
    }
  });
  assert.ok(
    outputRms > 0.08 && outputRms < 0.18,
    `Separated audio should sound once, RMS=${outputRms}`
  );
  await page.getByRole('button', { name: 'Close export', exact: true }).click();
  console.log('✓ exported separated audio retains the expected level without doubling');

  // A duplicated timeline clip creates its own track; Escape cancels the gesture.
  await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    (await import('/src/state/ui.svelte.ts')).ui.zoom = 100;
    dispatch({ type: 'DUPLICATE', id: 'drag-copy', clipId: doc.clips[0].id });
  });
  const dragClip = page.locator('.clip--vid-double').last();
  const zone = await page.locator('.tl-new-track-zone').boundingBox();
  const box = await dragClip.boundingBox();
  const beforeTracks = await page.evaluate(
    async () => (await import('/src/state/document.svelte.ts')).doc.tracks.length
  );
  await page.mouse.move(box.x + Math.min(20, box.width / 2), box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 35, zone.y + zone.height / 2, { steps: 8 });
  assert.match(await page.locator('.tl-new-track-zone').innerText(), /CREATE NEW VIDEO TRACK/);
  await page.mouse.up();
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.tracks.length
    ),
    beforeTracks + 1
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.tracks.length
    ),
    beforeTracks
  );
  const cancelBox = await page.locator('.clip--vid-double').last().boundingBox();
  await page.mouse.move(cancelBox.x + 15, cancelBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(cancelBox.x + 40, zone.y + zone.height / 2, { steps: 6 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.tracks.length
    ),
    beforeTracks
  );
  console.log('✓ timeline duplicate drop creates a track, one-step undo and canceled drop');

  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: 'Report an issue', exact: true }).click();
  await page.getByText('View attached data', { exact: true }).click();
  const attached = JSON.parse(await page.locator('.ri-context-pre').innerText());
  assert.equal(attached.media[0].name, 'tone.webm');
  assert.equal(attached.media[0].fileType, 'video/webm');
  assert.ok(attached.media[0].sizeBytes > 0);
  assert.equal(attached.projectSnapshot.clips[0].audioDisabled, true);
  assert.equal(attached.media[0].durationSeconds, separation.json.assets[0].duration);
  await page.getByRole('button', { name: 'Close report' }).click();
  console.log('✓ report diagnostics include source types, sizes, durations and .splice metadata');

  await page.evaluate(async () => {
    const { newProject, renameProject, flushProjectSave } =
      await import('/src/state/document.svelte.ts');
    renameProject('Inactive project');
    flushProjectSave();
    newProject();
    renameProject('Active project');
    flushProjectSave();
  });
  await page.locator('.topbar-project').click();
  await page
    .getByRole('dialog', { name: 'Projects', exact: true })
    .getByRole('button', { name: 'Active project', exact: true })
    .dblclick();
  await page.getByRole('textbox', { name: 'Project name', exact: true }).fill('Renamed current');
  await page.getByRole('textbox', { name: 'Project name', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Inactive project', exact: true }).dblclick();
  await page.getByRole('textbox', { name: 'Project name', exact: true }).fill('Renamed inactive');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await page.locator('.topbar-project').innerText(), 'Renamed current');
  await page.getByRole('button', { name: 'Rename Renamed current', exact: true }).click();
  await page.getByRole('textbox', { name: 'Project name', exact: true }).fill('   ');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('alert').getByText('Enter a project name.').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('textbox', { name: 'Project name', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Close projects' }).click();
  await page.reload();
  assert.match(await page.locator('.topbar-project').innerText(), /Renamed current/);
  console.log('✓ active/inactive inline rename, validation, cancel and reload persistence');

  await page.getByRole('button', { name: 'Splice', exact: true }).click();
  assert.equal(await page.locator('body > span[aria-hidden="true"]').count(), 28);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Splice', exact: true }).click();
  assert.equal(await page.locator('body > span[aria-hidden="true"]').count(), 28);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  console.log('✓ logo confetti with reduced-motion and repeated-click limits');

  for (const width of [1440, 800, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        async (theme) => (await import('/src/state/ui.svelte.ts')).setTheme(theme),
        theme
      );
      await page.getByRole('button', { name: 'More options' }).click();
      await page.getByRole('button', { name: 'Getting started guide' }).click();
      for (let i = 0; i < 6; i++) {
        const card = await page.locator('.guide-card').boundingBox();
        assert.ok(card.x >= 0 && card.x + card.width <= width + 1 && card.y + card.height <= 901);
        if (i === 0) await page.screenshot({ path: `/tmp/splice-guide-${width}-${theme}.png` });
        if (i < 5) await page.getByRole('button', { name: 'Next', exact: true }).click();
      }
      await page.getByRole('button', { name: 'Finish', exact: true }).click();
      await page.getByRole('button', { name: 'More options' }).click();
      await page.getByRole('button', { name: /Keyboard shortcuts/ }).click();
      assert.equal(
        await page.locator('.keyboard-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth),
        true
      );
      if (width === 1440)
        assert.equal(
          await page
            .locator('.shortcuts-scroll')
            .evaluate((el) => getComputedStyle(el).columnCount),
          '3'
        );
      await page.screenshot({ path: `/tmp/splice-shortcuts-${width}-${theme}.png` });
      await page.getByRole('button', { name: 'Close shortcuts' }).click();
      await page.getByRole('button', { name: 'More options' }).click();
      await page.getByRole('button', { name: /What.s new/i }).click();
      assert.equal(await page.locator('.cl-release').first().getAttribute('open'), '');
      const older = page.locator('.cl-release').nth(1);
      assert.equal(await older.getAttribute('open'), null);
      await older.locator('summary').click();
      assert.equal(await older.getAttribute('open'), '');
      await page.screenshot({ path: `/tmp/splice-changelog-${width}-${theme}.png` });
      await page.getByRole('button', { name: 'Close changelog' }).click();
      await page.getByRole('button', { name: 'More options' }).click();
      await page.getByRole('button', { name: /Report an issue/i }).click();
      await page.getByText('View attached data', { exact: true }).click();
      const diagnostics = JSON.parse(await page.locator('.ri-context-pre').innerText());
      assert.equal(diagnostics.projectSnapshot.magic, 'splice.project');
      assert.ok(Array.isArray(diagnostics.media));
      assert.equal(
        await page.locator('.ri-context-pre').evaluate((el) => getComputedStyle(el).userSelect),
        'text'
      );
      await page.getByRole('combobox', { name: 'TYPE', exact: true }).click();
      await page.getByRole('option', { name: 'Feature request', exact: true }).click();
      await page.screenshot({ path: `/tmp/splice-report-${width}-${theme}.png` });
      await page.getByRole('button', { name: 'Close report' }).click();
    }
  }
  const importedFlag = await page.evaluate(
    async (json) => {
      const { importProjectJSON, doc, flushProjectSave } =
        await import('/src/state/document.svelte.ts');
      const error = importProjectJSON(JSON.stringify(json));
      if (error) throw new Error(error);
      flushProjectSave();
      return doc.clips[0].audioDisabled;
    },
    {
      ...separation.json,
      clips: separation.json.clips.map((c) => ({ ...c, leftGain: 0.25, rightGain: 1.5 }))
    }
  );
  assert.equal(importedFlag, true);
  await page.reload();
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.clips[0].audioDisabled
    ),
    true
  );
  assert.deepEqual(
    await page.evaluate(async () => {
      const { doc } = await import('/src/state/document.svelte.ts');
      return doc.clips.map((c) => [c.leftGain, c.rightGain]);
    }),
    [
      [0.25, 1.5],
      [0.25, 1.5]
    ]
  );
  console.log('✓ separated audio and channel levels survive .splice import and reload');
  // A fresh browser context has no per-suite storage initialization.
  const newcomer = await createIsolatedPage(browser, { viewport: { width: 390, height: 900 } });
  await newcomer.goto(server.resolvedUrls.local[0]);
  await newcomer.locator('.welcome-dialog').waitFor();
  assert.equal(await newcomer.locator('.guide-card').count(), 0);
  await newcomer.getByRole('button', { name: 'GET STARTED', exact: true }).click();
  await newcomer.locator('.guide-card').waitFor();
  assert.deepEqual(errors, []);
  console.log('✓ desktop/mobile light/dark help, shortcuts, report dropdown and welcome ordering');
} finally {
  await closeCheckHarness(server, browser);
}
