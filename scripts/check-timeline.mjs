import { waitForResolvedFunction } from './check-harness.mjs';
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
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.tl-scroll').waitFor();
  await page.evaluate(async () => {
    window.timelineTestUi = (await import('/src/state/ui.svelte.ts')).ui;
  });

  const volume = page.getByRole('slider', { name: 'Playback volume' });
  await page.evaluate(async () =>
    (await import('/src/state/ui.svelte.ts')).setPlaybackVolumePercent(100)
  );
  await volume.hover();
  await page.mouse.wheel(0, -100);
  await waitForResolvedFunction(
    page,
    () => document.querySelector('.monitor-volume-dial').getAttribute('aria-valuenow') === '106'
  );
  await page.locator('.monitor-volume-value').dispatchEvent('wheel', { deltaY: 1, shiftKey: true });
  assert.equal(await volume.getAttribute('aria-valuenow'), '105');
  for (const delta of [
    { deltaY: 0, deltaX: 100 },
    { deltaY: 10, ctrlKey: true },
    { deltaY: 10, metaKey: true }
  ]) {
    await volume.dispatchEvent('wheel', delta);
    assert.equal(await volume.getAttribute('aria-valuenow'), '105');
  }
  await volume.dispatchEvent('wheel', { deltaY: 5, deltaMode: 1 });
  assert.equal(await volume.getAttribute('aria-valuenow'), '99');
  await page.evaluate(async () =>
    (await import('/src/state/ui.svelte.ts')).setPlaybackVolumePercent(199)
  );
  await volume.dispatchEvent('wheel', { deltaY: -100 });
  assert.equal(await volume.getAttribute('aria-valuenow'), '200');
  await page.evaluate(async () =>
    (await import('/src/state/ui.svelte.ts')).setPlaybackVolumePercent(1)
  );
  await volume.dispatchEvent('wheel', { deltaY: 100 });
  assert.equal(await volume.getAttribute('aria-valuenow'), '0');
  assert.equal(await page.evaluate(() => localStorage.getItem('splice_playback_volume')), '0');
  await page.evaluate(async () =>
    (await import('/src/state/ui.svelte.ts')).setPlaybackVolumePercent(100, true)
  );
  console.log(
    '✓ volume wheel adjusts, persists, clamps, supports fine control and preserves zoom gestures'
  );

  // The shortcut dialog must be dismissible without its close button, and its
  // modal layer must keep editor shortcuts from firing behind it.
  await page.keyboard.press('?');
  const shortcutsDialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
  await shortcutsDialog.waitFor();
  await waitForResolvedFunction(
    page,
    () => document.activeElement?.getAttribute('aria-label') === 'Close shortcuts'
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Close shortcuts'
  );
  await page.keyboard.press('Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Close shortcuts'
  );
  await page.keyboard.press('m');
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.markers.length
    ),
    0
  );
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.shortcuts-overlay').count(), 0);
  await page.keyboard.press('?');
  await page.locator('.shortcuts-overlay').click({ position: { x: 1, y: 1 } });
  assert.equal(await page.locator('.shortcuts-overlay').count(), 0);
  console.log('✓ shortcut dialog closes with Escape/backdrop and blocks timeline shortcuts');

  const transportGeometry = await page
    .locator('.transport-buttons > .btn--glyph')
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const r = button.getBoundingClientRect();
        return {
          top: r.top,
          height: r.height,
          width: r.width,
          lucide: button.querySelector('svg')?.classList.contains('lucide-icon')
        };
      })
    );
  assert.equal(transportGeometry.length, 6);
  assert.ok(
    transportGeometry.every(
      (b) =>
        b.lucide &&
        b.top === transportGeometry[0].top &&
        b.height === transportGeometry[0].height &&
        b.width === transportGeometry[0].width
    ),
    JSON.stringify(transportGeometry)
  );
  assert.equal(await page.getByRole('scrollbar').count(), 2);
  assert.equal(
    await page.locator('.tl-scroll').evaluate((el) => getComputedStyle(el).scrollbarWidth),
    'none'
  );
  console.log('✓ timeline uses browser-independent horizontal and vertical scrollbars');

  const reset = async () =>
    page.evaluate(async () => {
      const { dispatch, assets } = await import('/src/state/document.svelte.ts');
      const { ui } = await import('/src/state/ui.svelte.ts');
      ui.playing = false;
      ui.zoom = 40;
      ui.playhead = 0;
      ui.lastFocused = 'clip';
      assets.splice(
        0,
        assets.length,
        ...[
          ['left', 'Left', 4],
          ['right', 'Right', 2],
          ['moving', 'Moving', 3],
          ['insert', 'Insert', 3]
        ].map(([id, name, duration]) => ({
          id,
          name,
          duration,
          width: 0,
          height: 0,
          kind: 'audio',
          missing: false
        }))
      );
      const make = (id, trackStart, duration) => ({
        id,
        sourceId: id,
        trackStart,
        in: 0,
        out: duration,
        speed: 1,
        gain: 1,
        trackId: 'audio',
        pitchSemitones: 0
      });
      dispatch({
        type: 'RESET',
        doc: {
          clips: [make('left', 0, 4), make('right', 6, 2), make('moving', 12, 3)],
          tracks: [{ id: 'audio', kind: 'audio', name: 'Audio', muted: false }],
          selectedClipId: 'moving',
          selectedClipIds: ['moving']
        }
      });
    });
  await reset();
  const speedGroup = page.getByRole('group', { name: 'Playback speed' });
  await page.getByRole('button', { name: 'Faster playback', exact: true }).click();
  assert.equal(
    await speedGroup.getByRole('button', { name: 'Reset playback speed' }).innerText(),
    '1.25×'
  );
  await page.getByRole('button', { name: 'Slower playback', exact: true }).click();
  assert.equal(
    await speedGroup.getByRole('button', { name: 'Reset playback speed' }).innerText(),
    '1×'
  );
  for (let i = 0; i < 3; i++)
    await page.getByRole('button', { name: 'Slower playback', exact: true }).click();
  assert.equal(
    await page.getByRole('button', { name: 'Slower playback', exact: true }).isDisabled(),
    true
  );
  await page.getByRole('button', { name: 'Reset playback speed' }).click();
  await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).seek(4.5));
  assert.deepEqual(await page.locator('.scrub-endpoints span').allTextContents(), [
    '00:00:00',
    '00:00:15'
  ]);
  const progress = page.getByRole('slider', { name: 'Timeline position' });
  await progress.hover();
  assert.match(
    await page.locator('.scrub-readout').innerText(),
    /00:00:04.*ELAPSED[\s\S]*00:00:10.*LEFT/
  );
  await progress.focus();
  await page.keyboard.press('End');
  assert.match(await page.locator('.scrub-readout').innerText(), /00:00:00.*LEFT/);
  await page.keyboard.press('Home');
  assert.equal(await progress.getAttribute('aria-valuenow'), '0');
  await page.mouse.move(0, 0);
  await progress.blur();
  console.log(
    '✓ styled speed controls, progress endpoints, live time readout and keyboard scrubbing'
  );
  await page.evaluate(async () => {
    const { AudioMixer } = await import('/src/engine/AudioMixer.ts');
    const { doc } = await import('/src/state/document.svelte.ts');
    doc.tracks.forEach((t) => {
      t.muted = false;
    });
    window.originalGetExportBuffers = AudioMixer.prototype.getExportBuffers;
    AudioMixer.prototype.getExportBuffers = function (ids, signal) {
      return new Promise((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', abort);
          resolve(
            new Map(
              (ids ?? []).map((id) => [
                id,
                new AudioBuffer({ numberOfChannels: 1, length: 48000 * 15, sampleRate: 48000 })
              ])
            )
          );
        }, 600);
        signal?.addEventListener('abort', abort, { once: true });
      });
    };
  });
  await page.locator('.btn--play').click();
  assert.equal(
    await page.getByRole('button', { name: 'Pause playback', exact: true }).locator('svg').count(),
    1
  );
  await page.locator('.playback-preparing').waitFor();
  assert.equal(await page.locator('.canvas-wrap').getAttribute('aria-busy'), 'true');
  await page.getByRole('button', { name: 'Faster playback', exact: true }).click();
  await page.locator('.playback-preparing').waitFor();
  await page.locator('.btn--play').click();
  await page.locator('.playback-preparing').waitFor({ state: 'hidden' });
  // Keep this slow-start interval to catch a preparing overlay that reappears after decoding settles.
  await page.waitForTimeout(650);
  assert.equal(await page.locator('.playback-preparing').count(), 0);
  await page.locator('.btn--play').click();
  await page.locator('.playback-preparing').waitFor();
  await waitForResolvedFunction(page, () => !window.timelineTestUi.playbackPreparing);
  await page.locator('.playback-preparing').waitFor({ state: 'hidden' });
  await page.locator('.btn--play').click();
  await page.evaluate(async () => {
    const { AudioMixer } = await import('/src/engine/AudioMixer.ts');
    AudioMixer.prototype.getExportBuffers = window.originalGetExportBuffers;
    delete window.originalGetExportBuffers;
    const { doc } = await import('/src/state/document.svelte.ts');
    doc.tracks.forEach((track) => {
      track.muted = true;
    });
  });
  await page.getByRole('button', { name: 'Reset playback speed' }).click();
  console.log(
    '✓ preparation indicator handles slow starts, speed replacement, pause and completion'
  );
  await reset();
  await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.zoom = 200;
    for (let i = 0; i < 10; i++)
      doc.tracks.push({ id: `extra-${i}`, name: 'Extra', kind: 'audio', muted: false });
  });
  const horizontalBar = page.getByRole('scrollbar', { name: 'Timeline horizontal scroll' });
  await waitForResolvedFunction(page, () => {
    const el = document.querySelector('.tl-scroll');
    const thumb = document.querySelector(
      '.timeline-scrollbar[aria-label="Timeline horizontal scroll"] .thumb'
    );
    return (
      el && thumb && el.scrollWidth > el.clientWidth && thumb.getBoundingClientRect().width > 0
    );
  });
  const initialExtent = await page.locator('.tl-scroll').evaluate((el) => el.scrollWidth);
  const initialThumb = await horizontalBar.locator('.thumb').boundingBox();
  const horizontalBounds = await horizontalBar.boundingBox();
  await page.mouse.move(
    initialThumb.x + initialThumb.width / 2,
    initialThumb.y + initialThumb.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(
    horizontalBounds.x + horizontalBounds.width - 1,
    initialThumb.y + initialThumb.height / 2,
    { steps: 8 }
  );
  await waitForResolvedFunction(page, () => {
    const el = document.querySelector('.tl-scroll');
    return el && Math.abs(el.scrollLeft - (el.scrollWidth - el.clientWidth)) <= 1;
  });
  const draggedEnd = await page.locator('.tl-scroll').evaluate((el) => ({
    extent: el.scrollWidth,
    max: el.scrollWidth - el.clientWidth,
    position: el.scrollLeft
  }));
  assert.equal(draggedEnd.extent, initialExtent, 'ruler labels must not grow the scroll extent');
  assert.ok(
    Math.abs(draggedEnd.position - draggedEnd.max) <= 1,
    `a single drag must reach the real end: ${JSON.stringify(draggedEnd)}, reportedMax=${await horizontalBar.getAttribute('aria-valuemax')}`
  );
  const endThumb = await horizontalBar.locator('.thumb').boundingBox();
  assert.ok(
    endThumb.x + endThumb.width <= horizontalBounds.x + horizontalBounds.width + 1,
    'thumb must stay inside the track'
  );
  await page.mouse.up();
  await horizontalBar.focus();
  await page.keyboard.press('Home');
  console.log(
    '✓ one continuous scrollbar drag reaches the actual end without growing the timeline'
  );

  for (const label of ['Timeline horizontal scroll', 'Timeline vertical scroll']) {
    const bar = page.getByRole('scrollbar', { name: label });
    await bar.focus();
    await page.keyboard.press('End');
    await waitForResolvedFunction(
      page,
      (accessibleName) =>
        Number(
          document.querySelector(`[aria-label="${accessibleName}"]`)?.getAttribute('aria-valuenow')
        ) > 0,
      label
    );
    assert.ok(Number(await bar.getAttribute('aria-valuenow')) > 0);
    await page.keyboard.press('Home');
    await bar.dispatchEvent('wheel', { deltaY: 80, deltaMode: 0 });
    await waitForResolvedFunction(
      page,
      (accessibleName) =>
        Number(
          document.querySelector(`[aria-label="${accessibleName}"]`)?.getAttribute('aria-valuenow')
        ) > 0,
      label
    );
    assert.ok(Number(await bar.getAttribute('aria-valuenow')) > 0);
    await page.keyboard.press('Home');
    const thumb = await bar.locator('.thumb').boundingBox();
    const bounds = await bar.boundingBox();
    await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      label.includes('horizontal') ? bounds.x + bounds.width - 10 : thumb.x + thumb.width / 2,
      label.includes('vertical') ? bounds.y + bounds.height - 10 : thumb.y + thumb.height / 2,
      { steps: 5 }
    );
    await page.mouse.up();
    await waitForResolvedFunction(
      page,
      (accessibleName) =>
        Number(
          document.querySelector(`[aria-label="${accessibleName}"]`)?.getAttribute('aria-valuenow')
        ) > 0,
      label
    );
    assert.ok(Number(await bar.getAttribute('aria-valuenow')) > 0);
  }
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: "What's new" }).click();
  await page.locator('.cl-dialog').waitFor();
  await page.getByRole('button', { name: 'GOT IT' }).click();
  console.log('✓ both custom scrollbars support drag/keyboard and More reopens changelog');
  await reset();
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'SELECT', ids: ['left', 'right'] });
    dispatch({ type: 'ADD_MARKER', marker: { id: 'group-snap', time: 2, color: 'cyan' } });
  });
  const groupClip = (await page.locator('.clip[data-id="left"]').count())
    ? page.locator('.clip[data-id="left"]')
    : page.locator('.clip').first();
  const groupBox = await groupClip.boundingBox();
  await page.mouse.move(groupBox.x + 30, groupBox.y + 30);
  await page.mouse.down();
  await page.mouse.move(groupBox.x + 113, groupBox.y + 30, { steps: 6 });
  await page.mouse.up();
  assert.deepEqual(
    await page.evaluate(async () => {
      const { doc } = await import('/src/state/document.svelte.ts');
      return doc.clips.filter((c) => ['left', 'right'].includes(c.id)).map((c) => c.trackStart);
    }),
    [2, 8]
  );
  console.log('✓ multi-clip drag snaps to markers while preserving clip spacing');
  await reset();
  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    const pressM = () =>
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', bubbles: true }));
    ui.zoom = 50;
    ui.playhead = 15;
    pressM();
    ui.playhead = 20;
    pressM();
  });
  const rapidMarkerIds = await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).doc.markers.map((m) => m.id)
  );
  assert.equal(rapidMarkerIds.length, 2);
  assert.equal(new Set(rapidMarkerIds).size, 2);
  assert.deepEqual(
    await page.evaluate(async () =>
      (await import('/src/state/document.svelte.ts')).doc.markers.map((m) => m.color)
    ),
    ['cyan', 'yellow']
  );
  console.log('✓ rapid marker creation receives distinct IDs');

  await reset();
  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.bladeMode = true;
    ui.playhead = 2;
  });
  const lane = await page.locator('.tl-lane').boundingBox();
  await page.mouse.move(lane.x + 2 * 40 + 5, lane.y + 30);
  await page
    .locator('.cut-preview')
    .getByText(/Playhead/)
    .waitFor();
  assert.match(await page.locator('.cut-preview').innerText(), /Playhead/);
  await page.keyboard.down('Alt');
  await waitForResolvedFunction(
    page,
    () => !document.querySelector('.cut-preview')?.textContent?.includes('Playhead')
  );
  assert.doesNotMatch(await page.locator('.cut-preview').innerText(), /Playhead/);
  await page.keyboard.up('Alt');
  await page
    .locator('.cut-preview')
    .getByText(/Playhead/)
    .waitFor();
  assert.match(await page.locator('.cut-preview').innerText(), /Playhead/);
  await page.mouse.click(lane.x + 85, lane.y + 30);
  const split = await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    const pieces = doc.clips
      .filter((c) => c.sourceId === 'left')
      .map((c) => [c.trackStart, c.in, c.out]);
    dispatch({ type: 'UNDO' });
    return { pieces, count: doc.clips.length };
  });
  assert.deepEqual(split, {
    pieces: [
      [0, 0, 2],
      [2, 2, 4]
    ],
    count: 3
  });
  console.log('✓ stationary Alt preview and snapped blade split, one-step undo');
  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.bladeMode = false;
  });
  const left = await page.locator('.clip[title="Left"]').boundingBox();
  await page.mouse.move(left.x + left.width - 3, left.y + 30);
  await page.mouse.down();
  await page.mouse.move(left.x + 100, left.y + 30);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  const restored = await page.evaluate(
    async () =>
      (await import('/src/state/document.svelte.ts')).doc.clips.find((c) => c.id === 'left').out
  );
  assert.equal(restored, 4);
  await page.mouse.move(left.x + left.width - 3, left.y + 30);
  await page.mouse.down();
  await page.mouse.move(left.x + 100, left.y + 30);
  await page.mouse.up();
  const trimmed = await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    const out = doc.clips.find((c) => c.id === 'left').out;
    dispatch({ type: 'UNDO' });
    return { out, restored: doc.clips.find((c) => c.id === 'left').out };
  });
  assert.equal(trimmed.out, 2.5);
  assert.equal(trimmed.restored, 4);
  console.log('✓ trim Escape cancellation and single-step undo');
  await reset();
  await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    doc.tracks.push({ id: 'reference', kind: 'audio', name: 'Reference', muted: false });
    Object.assign(
      doc.clips.find((c) => c.id === 'moving'),
      {
        trackId: 'reference',
        trackStart: 2,
        out: 1
      }
    );
  });
  for (const [side, targetTime] of [
    ['r', 3],
    ['l', 2]
  ]) {
    const handle = await page.locator(`.clip[title="Left"] .clip-trim--${side}`).boundingBox();
    const origin = await page.locator('.clip[title="Left"]').boundingBox();
    const y = handle.y + handle.height / 2;
    await page.mouse.move(handle.x + handle.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(origin.x + (targetTime + 0.1) * 40, y);
    assert.equal(await page.locator('.snap-guide').count(), 1);
    const readEdge = () =>
      page.evaluate(async (side) => {
        const { doc } = await import('/src/state/document.svelte.ts');
        const c = doc.clips.find((c) => c.id === 'left');
        return side === 'l' ? c.trackStart : c.trackStart + (c.out - c.in) / c.speed;
      }, side);
    assert.equal(await readEdge(), targetTime);
    await page.keyboard.down('Alt');
    await page.mouse.move(origin.x + (targetTime + 0.12) * 40, y);
    assert.equal(await page.locator('.snap-guide').count(), 0);
    assert.ok(Math.abs((await readEdge()) - (targetTime + 0.12)) < 0.03);
    await page.keyboard.up('Alt');
    await page.mouse.move(origin.x + (targetTime + 0.1) * 40, y);
    await page.mouse.up();
    assert.equal(await readEdge(), targetTime);
    assert.equal(await page.locator('.snap-guide').count(), 0);
    await page.evaluate(async () =>
      (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
    );
  }
  console.log('✓ both trim edges snap across tracks, show a guide, support Alt and undo');
  await reset();
  await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    doc.tracks.push({ id: 'reference', kind: 'audio', name: 'Reference', muted: false });
    doc.tracks.push({ id: 'empty', kind: 'audio', name: 'Empty', muted: false });
    Object.assign(
      doc.clips.find((c) => c.id === 'moving'),
      {
        trackId: 'reference',
        trackStart: 9,
        out: 1
      }
    );
  });
  const laneOrigin = await page.locator('.tl-lane').first().boundingBox();
  const ruler = await page.locator('.tl-ruler').boundingBox();
  const timelineX = (time) => laneOrigin.x + time * 40;
  await page.mouse.click(timelineX(9.1), ruler.y + 12);
  assert.equal(await page.evaluate(() => window.timelineTestUi.playhead), 9);
  await page.keyboard.down('Alt');
  await page.mouse.click(timelineX(9.12), ruler.y + 12);
  await page.keyboard.up('Alt');
  assert.ok(Math.abs((await page.evaluate(() => window.timelineTestUi.playhead)) - 9.12) < 0.03);
  await page.evaluate(() => {
    window.timelineTestUi.playhead = 0;
  });
  const rightClip = await page.locator('.clip[title="Right"]').boundingBox();
  await page.mouse.move(rightClip.x + 30, rightClip.y + 30);
  await page.mouse.down();
  await page.mouse.move(timelineX(9.1) + 30, rightClip.y + 30);
  assert.equal(await page.locator('.snap-guide').count(), 1);
  await page.mouse.up();
  assert.equal(
    await page.evaluate(
      async () =>
        (await import('/src/state/document.svelte.ts')).doc.clips.find((c) => c.id === 'right')
          .trackStart
    ),
    9
  );
  await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'UNDO' });
    Object.assign(
      doc.clips.find((c) => c.id === 'moving'),
      { trackStart: 2 }
    );
    window.timelineTestUi.bladeMode = true;
  });
  const bladeClip = await page.locator('.clip[title="Left"]').boundingBox();
  await page.mouse.move(timelineX(2.1), bladeClip.y + 30);
  assert.match(await page.locator('.clip[title="Left"] .cut-preview').innerText(), /Clip edge/);
  await page.mouse.click(timelineX(2.1), bladeClip.y + 30);
  assert.equal(
    await page.evaluate(
      async () =>
        (await import('/src/state/document.svelte.ts')).doc.clips.find((c) => c.id === 'left').out
    ),
    2
  );
  await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'UNDO' });
    window.timelineTestUi.bladeMode = false;
    Object.assign(
      doc.clips.find((c) => c.id === 'moving'),
      { trackStart: 9 }
    );
  });
  const emptyLane = page.locator('.tl-lane').nth(2);
  const emptyBox = await emptyLane.boundingBox();
  const transfer = await page.evaluateHandle(async () => {
    const { assets } = await import('/src/state/document.svelte.ts');
    window._dragAsset = assets.find((a) => a.id === 'insert');
    const data = new DataTransfer();
    data.setData('text/asset-id', 'insert');
    return data;
  });
  const dropEvent = { dataTransfer: transfer, clientX: timelineX(7.1), clientY: emptyBox.y + 30 };
  await emptyLane.dispatchEvent('dragover', dropEvent);
  assert.equal(await page.locator('.snap-guide').count(), 1);
  await emptyLane.dispatchEvent('dragover', { ...dropEvent, altKey: true });
  assert.equal(await page.locator('.snap-guide').count(), 0);
  await emptyLane.dispatchEvent('drop', dropEvent);
  assert.equal(
    await page.evaluate(
      async () =>
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (c) => c.sourceId === 'insert'
        ).trackStart
    ),
    7
  );
  assert.equal(await page.locator('.snap-guide').count(), 0);
  console.log('✓ seek, move, blade and asset drops snap across tracks; drops align either edge');
  await reset();
  const noOp = await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'SELECT', id: 'left' });
    dispatch({ type: 'SPLIT', clipId: 'left', t: 2 });
    dispatch({ type: 'BEGIN_TRIM' });
    dispatch({ type: 'COMMIT_TRIM' });
    dispatch({ type: 'UNDO' });
    return doc.clips.length;
  });
  assert.equal(noOp, 3);
  await reset();
  const edge = await page.locator('.clip[title="Left"] .clip-trim--r').boundingBox();
  await page.dispatchEvent('.clip[title="Left"] .clip-trim--r', 'pointerdown', {
    pointerId: 21,
    pointerType: 'pen',
    isPrimary: true,
    button: 0,
    clientX: edge.x + 2,
    clientY: edge.y + 20
  });
  await page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(
        new PointerEvent('pointermove', {
          pointerId: 21,
          pointerType: 'pen',
          clientX: x - 50,
          clientY: y
        })
      );
      window.dispatchEvent(
        new PointerEvent('pointercancel', { pointerId: 21, pointerType: 'pen' })
      );
    },
    { x: edge.x, y: edge.y + 20 }
  );
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.clips[0].out
    ),
    4
  );
  console.log('✓ unchanged trim does not consume undo; pen pointer cancellation restores geometry');
  await page.evaluate(async () => {
    const { doc, dispatch, assets } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    assets[0].duration = 200;
    dispatch({
      type: 'RESET',
      doc: {
        clips: [{ ...doc.clips[0], out: 200 }],
        tracks: doc.tracks,
        selectedClipId: 'left',
        selectedClipIds: ['left']
      }
    });
    ui.bladeMode = true;
    ui.playhead = 0;
    ui.zoom = 40;
  });
  await waitForResolvedFunction(
    page,
    () => document.querySelector('.tl-lane')?.getBoundingClientRect().width > 0
  );
  const scrollLane = await page.locator('.tl-lane').boundingBox();
  await page.mouse.move(scrollLane.x + 200, scrollLane.y + 30);
  await page
    .locator('.cut-preview')
    .getByText(/5\.000s/)
    .waitFor();
  assert.match(await page.locator('.cut-preview').innerText(), /5.000s/);
  await page.evaluate(() => {
    document.querySelector('.tl-scroll').scrollLeft = 400;
  });
  await page
    .locator('.cut-preview')
    .getByText(/15\.000s/)
    .waitFor();
  assert.match(await page.locator('.cut-preview').innerText(), /15.000s/);
  await page.screenshot({ path: '/tmp/splice-cut-preview.png' });
  console.log('✓ scrolling updates the cut preview without pointer movement');
  await page.mouse.click(scrollLane.x + 200, scrollLane.y + 30, { button: 'right' });
  await page.evaluate(() => {
    document.querySelector('.tl-scroll').scrollLeft = 800;
  });
  await page.getByRole('button', { name: 'Split here', exact: false }).click();
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.clips[0].out
    ),
    15
  );
  console.log('✓ context-menu cut retains captured time after scrolling');
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    dispatch({ type: 'UNDO' });
    ui.playing = true;
    dispatch({ type: 'SPLIT', clipId: 'left', t: 0 });
    if (!ui.playing) throw new Error('Invalid cut paused playback');
    dispatch({ type: 'SPLIT', clipId: 'left', t: 10 });
    if (ui.playing) throw new Error('Valid split did not pause playback');
    dispatch({ type: 'UNDO' });
  });
  console.log('✓ only valid split commands pause playback');

  await page.evaluate(async () => {
    const { project } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    project.settings.duration = 36000;
    ui.zoom = 40;
    ui.playhead = 18000;
  });
  await page.keyboard.press('f');
  await waitForResolvedFunction(page, async () => {
    const { ui, getTimelineEnd, getZoomMin } = await import('/src/state/ui.svelte.ts');
    const el = document.querySelector('.tl-scroll');
    return (
      el &&
      getTimelineEnd() * ui.zoom + 28 <= ui.viewportW + 1 &&
      el.scrollLeft === 0 &&
      getZoomMin() < ui.zoom
    );
  });
  const fitted = await page.evaluate(async () => {
    const { ui, getTimelineEnd, getZoomMin } = await import('/src/state/ui.svelte.ts');
    const el = document.querySelector('.tl-scroll');
    return {
      fits: getTimelineEnd() * ui.zoom + 28 <= ui.viewportW + 1,
      scroll: el.scrollLeft,
      zoom: ui.zoom,
      min: getZoomMin()
    };
  });
  assert.ok(fitted.fits);
  assert.equal(fitted.scroll, 0);
  assert.ok(fitted.min < fitted.zoom);
  await page.screenshot({ path: '/tmp/splice-timeline-fit.png' });
  console.log('✓ F fits a ten-hour timeline and resets scroll');
  const zoomFloor = await page.evaluate(async () => {
    const { ui, zoomTo, getTimelineEnd } = await import('/src/state/ui.svelte.ts');
    zoomTo(0.00000001);
    return { fraction: (getTimelineEnd() * ui.zoom) / ui.viewportW, zoom: ui.zoom };
  });
  assert.ok(zoomFloor.fraction > 0.75 && zoomFloor.fraction < 0.85);
  await page.keyboard.press('-');
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.zoom),
    zoomFloor.zoom
  );
  console.log('✓ zoom-out floor preserves readable timeline coverage and a little trailing space');

  // ── Timeline Markers & Custom Scrollbar ──
  await reset();
  await page.evaluate(async () => {
    const { ui, seek } = await import('/src/state/ui.svelte.ts');
    ui.zoom = 50;
    seek(5);
  });
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead === 5
  );

  // Press 'm' to add a marker at 5s
  await page.keyboard.press('m');
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/document.svelte.ts')).doc.markers.length === 1
  );
  let markers = await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    return doc.markers.map((m) => ({ time: m.time, color: m.color, label: m.label }));
  });
  assert.equal(markers.length, 1);
  assert.equal(markers[0].time, 5);
  assert.equal(await page.locator('.tl-marker').count(), 1);
  assert.equal(await page.locator('.tl-marker-line').count(), 1);
  console.log('✓ M drops marker at playhead and renders flag and track hairline');

  // Press 'm' again at the marker position to open marker editor dialog
  await page.keyboard.press('m');
  await page.waitForSelector('.marker-dialog');
  await page.fill('#marker-name-input', 'Chorus');
  assert.equal(await page.locator('.marker-color-swatch.marker--red').count(), 0);
  await page.click('.marker-color-swatch.marker--yellow');
  await page.click('.marker-actions .btn--solid');
  await waitForResolvedFunction(page, async () => {
    const marker = (await import('/src/state/document.svelte.ts')).doc.markers[0];
    return marker?.label === 'Chorus' && marker.color === 'yellow';
  });

  markers = await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    return doc.markers.map((m) => ({ time: m.time, color: m.color, label: m.label }));
  });
  assert.equal(markers[0].label, 'Chorus');
  assert.equal(markers[0].color, 'yellow');
  console.log('✓ pressing M on marker opens editor and commits name and color');

  // Add another marker at 10s
  await page.evaluate(async () => {
    const { seek } = await import('/src/state/ui.svelte.ts');
    seek(10);
  });
  await page.keyboard.press('m');
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/document.svelte.ts')).doc.markers.length === 2
  );

  // Jump back to 0s, test Shift+M (next) and Alt+Shift+M (prev)
  await page.evaluate(async () => {
    const { seek } = await import('/src/state/ui.svelte.ts');
    seek(0);
  });
  await page.keyboard.press('Shift+KeyM');
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead === 5
  );
  let ph = await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead);
  assert.equal(ph, 5);

  await page.keyboard.press('Shift+KeyM');
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead === 10
  );
  ph = await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead);
  assert.equal(ph, 10);

  await page.keyboard.press('Alt+Shift+KeyM');
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead === 5
  );
  ph = await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead);
  assert.equal(ph, 5);
  console.log('✓ Shift+M and Alt+Shift+M navigate between markers accurately');
  await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).seek(10.03));
  await page.getByRole('button', { name: 'Previous marker' }).click();
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead),
    5
  );
  await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).seek(10.03));
  await page.keyboard.press('Alt+Shift+KeyM');
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead),
    5
  );
  console.log(
    '✓ previous-marker button and shortcut skip the current marker after a small playback advance'
  );

  await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    const { seek, ui } = await import('/src/state/ui.svelte.ts');
    dispatch({ type: 'ADD_MARKER', id: 'nav-zero', time: 0 });
    doc.tracks.forEach((t) => {
      t.muted = true;
    });
    seek(10);
    ui.playing = true;
  });
  await waitForResolvedFunction(page, () => window.timelineTestUi.playhead > 10.8);
  await page.getByRole('button', { name: 'Previous marker' }).click();
  const runningBack = await page.evaluate(
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead
  );
  assert.ok(runningBack >= 5 && runningBack < 5.4);
  await waitForResolvedFunction(page, () => window.timelineTestUi.playhead > 5.8);
  await page.keyboard.press('Alt+Shift+KeyM');
  const runningBackAgain = await page.evaluate(
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead
  );
  assert.ok(runningBackAgain >= 0 && runningBackAgain < 0.4);
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    const { ui, seek } = await import('/src/state/ui.svelte.ts');
    ui.playing = false;
    dispatch({ type: 'DELETE_MARKER', id: 'nav-zero' });
    seek(5);
  });
  console.log(
    '✓ repeated previous-marker navigation while running skips the last jump after real playback advances'
  );

  await page.getByRole('button', { name: 'Loop section between markers', exact: true }).click();
  assert.deepEqual(
    await page.evaluate(async () => {
      const { getLoopRange, ui } = await import('/src/state/ui.svelte.ts');
      return { range: getLoopRange(), loop: ui.loop, playhead: ui.playhead };
    }),
    { range: { start: 5, end: 10 }, loop: true, playhead: 5 }
  );
  assert.equal(await page.locator('.tl-loop-range').count(), 1);
  await page.getByRole('slider', { name: 'Timeline position' }).hover();
  await page.screenshot({ path: '/tmp/splice-playback-controls.png' });
  assert.equal(await page.locator('.tl-range-summary').count(), 0);
  assert.equal(await page.locator('.tl-range-times').count(), 0);
  assert.deepEqual(await page.locator('.scrub-endpoints > span').allTextContents(), [
    '00:00:05',
    ' LOOP · 00:00:05',
    '00:00:10'
  ]);
  assert.equal(await page.locator('.scrub-marker').count(), 2);
  assert.equal(await page.locator('.transport-tc').count(), 0);
  await page.getByRole('button', { name: 'Jump to loop end', exact: true }).click();
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead),
    10
  );
  await page.keyboard.press('Home');
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead),
    5
  );
  await page.getByRole('slider', { name: 'Timeline position' }).focus();
  await page.keyboard.press('End');
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead),
    10
  );
  await page.keyboard.press('ArrowRight');
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead),
    10
  );
  await page.getByRole('button', { name: 'Jump to loop start', exact: true }).click();
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead),
    5
  );
  console.log('✓ inline loop controls and preview navigation respect marker bounds');
  await page.evaluate(async () => {
    const { seek, ui } = await import('/src/state/ui.svelte.ts');
    const { doc } = await import('/src/state/document.svelte.ts');
    doc.tracks.forEach((t) => {
      t.muted = true;
    });
    seek(9.95);
    ui.playing = true;
  });
  await waitForResolvedFunction(
    page,
    () => window.timelineTestUi.playhead >= 5 && window.timelineTestUi.playhead < 7
  );
  await page.evaluate(async () => {
    const { ui, seek } = await import('/src/state/ui.svelte.ts');
    ui.playing = false;
    seek(5);
  });
  const markerRangeState = await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    const { getLoopRange } = await import('/src/state/ui.svelte.ts');
    const end = doc.markers.find((m) => m.time === 10);
    dispatch({ type: 'MOVE_MARKER', id: end.id, time: 11 });
    const moved = getLoopRange();
    dispatch({ type: 'DELETE_MARKER', id: end.id });
    const deleted = getLoopRange();
    dispatch({ type: 'UNDO' });
    return { moved, deleted, restored: getLoopRange() };
  });
  assert.deepEqual(markerRangeState, {
    moved: { start: 5, end: 11 },
    deleted: null,
    restored: { start: 5, end: 11 }
  });
  await page.evaluate(async () => {
    const { doc, dispatch } = await import('/src/state/document.svelte.ts');
    const marker = doc.markers.find((m) => m.time === 11);
    dispatch({ type: 'MOVE_MARKER', id: marker.id, time: 10 });
  });
  await page.getByRole('button', { name: 'Clear loop range', exact: true }).click();
  assert.equal(await page.locator('.tl-loop-range').count(), 0);
  console.log('✓ marker section loops, follows moved markers, and handles deletion/undo');

  // Alt+M deletes marker at playhead (5s)
  await page.keyboard.press('Alt+KeyM');
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/document.svelte.ts')).doc.markers.length === 1
  );
  markers = await page.evaluate(
    async () => (await import('/src/state/document.svelte.ts')).doc.markers
  );
  assert.equal(markers.length, 1);
  assert.equal(markers[0].time, 10);
  console.log('✓ Alt+M deletes marker at playhead');

  // Drag marker on ruler to test movement and snapping to cut point (clip 'right' at 6s)
  const markerFlag = page.locator('.tl-marker');
  const box = await markerFlag.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const rulerBox = await page.locator('.tl-ruler').boundingBox();
  assert.ok(rulerBox);
  // Move to ~6.05s (near 6.00s cut point at zoom 50) -> snaps to exactly 6.000s
  await page.mouse.move(rulerBox.x + 6.05 * 50, rulerBox.y + 10);
  await page.mouse.up();
  await waitForResolvedFunction(page, async () => {
    return (await import('/src/state/document.svelte.ts')).doc.markers[0]?.time === 6;
  });
  markers = await page.evaluate(
    async () => (await import('/src/state/document.svelte.ts')).doc.markers
  );
  assert.equal(markers[0].time, 6);
  console.log('✓ dragging marker on ruler moves marker and snaps to clip cut point');

  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'UNDO' });
  });
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.markers[0].time
    ),
    10
  );
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'REDO' });
  });
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.markers[0].time
    ),
    6
  );
  console.log('✓ marker drag is a single undoable action');

  const cancelFlag = page.locator('.tl-marker');
  const cancelBox = await cancelFlag.boundingBox();
  assert.ok(cancelBox);
  await cancelFlag.dispatchEvent('pointerdown', {
    pointerId: 79,
    pointerType: 'pen',
    isPrimary: true,
    button: 0,
    clientX: cancelBox.x + cancelBox.width / 2,
    clientY: cancelBox.y + 8
  });
  await page.evaluate(
    ({ x, y }) => {
      window.dispatchEvent(
        new PointerEvent('pointermove', {
          pointerId: 79,
          pointerType: 'pen',
          clientX: x,
          clientY: y
        })
      );
      window.dispatchEvent(
        new PointerEvent('pointercancel', { pointerId: 79, pointerType: 'pen' })
      );
    },
    { x: cancelBox.x + 180, y: cancelBox.y + 8 }
  );
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).doc.markers[0].time
    ),
    6
  );
  console.log('✓ canceled marker drag restores its original time');

  // Blade cut tool snaps to marker and displays marker label
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.bladeMode = true;
    ui.playhead = 0;
    ui.zoom = 50;
    dispatch({
      type: 'ADD_MARKER',
      marker: { id: 'm-cut', time: 2, label: 'CutHere', color: 'yellow' }
    });
  });
  const currentLane = await page.locator('.tl-lane').boundingBox();
  // Hover blade near 2s marker (within 10px snap radius at zoom 50: 2.05s = +2.5px)
  await page.mouse.move(currentLane.x + 2.05 * 50, currentLane.y + 30);
  await page
    .locator('.cut-preview')
    .getByText(/Marker: CutHere/)
    .waitFor();
  const cutPreviewText = await page.locator('.cut-preview').innerText();
  assert.match(cutPreviewText, /Marker: CutHere/);
  const guideX = await page.locator('.cut-preview').evaluate((el) => el.getBoundingClientRect().x);
  const markerX = await page
    .locator('.tl-marker-line.marker--yellow')
    .evaluate((el) => el.getBoundingClientRect().x);
  assert.ok(
    Math.abs(guideX - markerX) < 0.5,
    `Cut guide ${guideX} must align with marker ${markerX}`
  );
  await page.mouse.click(currentLane.x + 2.05 * 50, currentLane.y + 30);
  const cutBoundary = await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    return doc.clips.find((c) => c.trackStart === 2)?.trackStart;
  });
  assert.equal(cutBoundary, 2);
  await page.keyboard.press('Control+z');
  console.log('✓ blade cut tool snaps to marker and displays marker label');

  // Playhead scrubbing snaps to marker
  const rulerZone = await page.locator('.tl-ruler').boundingBox();
  await page.mouse.move(rulerZone.x + 50, rulerZone.y + 10);
  await page.mouse.down();
  await page.mouse.move(rulerZone.x + 2.08 * 50, rulerZone.y + 10);
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead === 2
  );
  const scrubbedPlayhead = await page.evaluate(
    async () => (await import('/src/state/ui.svelte.ts')).ui.playhead
  );
  assert.equal(scrubbedPlayhead, 2);
  await page.mouse.up();
  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.bladeMode = false;
  });
  console.log('✓ playhead scrubbing snaps to marker');
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.bladeMode = false;
    dispatch({
      type: 'ADD_MARKER',
      marker: { id: 'trim-exact', time: 3.333, label: 'Trim', color: 'purple' }
    });
  });
  const trimClip = page.locator('.clip').first();
  const fractionalEdge = await trimClip.locator('.clip-trim--r').boundingBox();
  const fractionalMarker = await page.locator('.tl-marker-line.marker--purple').boundingBox();
  await page.mouse.move(
    fractionalEdge.x + fractionalEdge.width / 2,
    fractionalEdge.y + fractionalEdge.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(fractionalMarker.x + 3, fractionalEdge.y + fractionalEdge.height / 2, {
    steps: 5
  });
  await page.mouse.up();
  const trimmedEnd = await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    const c = doc.clips.find((c) => c.id === 'left');
    return c.trackStart + (c.out - c.in) / c.speed;
  });
  assert.ok(Math.abs(trimmedEnd - 3.333) < 1e-9);
  const trimmedBounds = await trimClip.boundingBox();
  assert.ok(Math.abs(trimmedBounds.x + trimmedBounds.width - fractionalMarker.x) < 1);
  await page.keyboard.press('Control+z');
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({
      type: 'DELETE_MARKER',
      id: 'trim-exact'
    })
  );
  console.log('✓ trimmed edge and saved source boundary snap exactly to a fractional marker');

  // Right-click playhead grip opens menu to add marker
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    const { seek } = await import('/src/state/ui.svelte.ts');
    dispatch({ type: 'CLEAR_MARKERS' });
    seek(4);
  });
  const grip = page.locator('.playhead-grip');
  await grip.click({ button: 'right' });
  const playheadMenuItem = page.locator('.ctx-item', { hasText: 'Add marker at playhead' });
  await playheadMenuItem.waitFor();
  await playheadMenuItem.click();
  markers = await page.evaluate(
    async () => (await import('/src/state/document.svelte.ts')).doc.markers
  );
  assert.equal(markers.length, 1);
  assert.equal(markers[0].time, 4);
  console.log('✓ right-clicking playhead cursor grip adds marker at cursor position');

  await page.evaluate(async () => {
    (await import('/src/state/ui.svelte.ts')).ui.mobilePanel = 'timeline';
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await waitForResolvedFunction(page, async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return ui.viewportW > 0 && ui.viewportW < 390;
  });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('f');
  await waitForResolvedFunction(page, async () => {
    const { ui, getTimelineEnd } = await import('/src/state/ui.svelte.ts');
    return getTimelineEnd() * ui.zoom + 28 <= ui.viewportW + 1;
  });
  assert.ok(
    await page.evaluate(async () => {
      const { ui, getTimelineEnd } = await import('/src/state/ui.svelte.ts');
      return getTimelineEnd() * ui.zoom + 28 <= ui.viewportW + 1;
    })
  );
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    const controlBounds = await page
      .getByRole('button', { name: 'Faster playback', exact: true })
      .boundingBox();
    assert.ok(
      controlBounds.x >= 0 && controlBounds.x + controlBounds.width <= width,
      'playback speed must fit on phones'
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '/tmp/splice-timeline-mobile.png' });
  console.log('✓ mobile viewport fits the complete timeline');
  assert.deepEqual(errors, []);

  const upgradePage = await createIsolatedPage(browser, {
    viewport: { width: 1440, height: 1000 }
  });
  const upgradeErrors = [];
  upgradePage.on('pageerror', (error) => upgradeErrors.push(error.message));
  await upgradePage.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '0.1.7');
  });
  await upgradePage.goto(server.resolvedUrls.local[0]);
  const changelog = upgradePage.locator('.cl-dialog');
  await changelog.waitFor();
  assert.match(await changelog.innerText(), /v0\.1\.8/);
  assert.match(
    await changelog.innerText(),
    /Media transforms, smarter exports and timeline editing/
  );
  assert.equal(await changelog.locator('.cl-new').count(), 1);
  assert.equal(
    await upgradePage.evaluate(() => localStorage.getItem('splice_last_version')),
    '0.1.8'
  );
  await changelog.getByRole('button', { name: 'GOT IT' }).click();
  assert.equal(await upgradePage.locator('.cl-dialog').count(), 0);
  assert.deepEqual(upgradeErrors, []);
  console.log('✓ 0.1.7 users see the 0.1.8 changelog and its NEW badge');
} finally {
  await closeCheckHarness(server, browser);
}
