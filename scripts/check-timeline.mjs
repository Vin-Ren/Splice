import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({
  server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: { include: ['mediabunny', '@soundtouchjs/core'] }
});
let browser;
try {
  await server.listen();
  const useFirefox = process.env.SPLICE_TEST_BROWSER === 'firefox';
  browser = await (useFirefox ? firefox : chromium).launch({
    headless: true,
    executablePath: useFirefox
      ? undefined
      : process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
        '/home/ren/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.tl-scroll').waitFor();

  // The shortcut dialog must be dismissible without its close button, and its
  // modal layer must keep editor shortcuts from firing behind it.
  await page.keyboard.press('?');
  const shortcutsDialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
  await shortcutsDialog.waitFor();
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
  await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.zoom = 200;
    for (let i = 0; i < 10; i++)
      doc.tracks.push({ id: `extra-${i}`, name: 'Extra', kind: 'audio', muted: false });
  });
  for (const label of ['Timeline horizontal scroll', 'Timeline vertical scroll']) {
    const bar = page.getByRole('scrollbar', { name: label });
    await bar.focus();
    await page.keyboard.press('End');
    await page.waitForTimeout(50);
    assert.ok(Number(await bar.getAttribute('aria-valuenow')) > 0);
    await page.keyboard.press('Home');
    await bar.dispatchEvent('wheel', { deltaY: 80, deltaMode: 0 });
    await page.waitForTimeout(50);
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
    await page.waitForTimeout(50);
    assert.ok(Number(await bar.getAttribute('aria-valuenow')) > 0);
  }
  await page.locator('.topbar [aria-haspopup="menu"]').click();
  await page.getByRole('menuitem', { name: "What's new" }).click();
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
  await page.waitForTimeout(100);
  assert.match(await page.locator('.cut-preview').innerText(), /Playhead/);
  await page.keyboard.down('Alt');
  await page.waitForTimeout(50);
  assert.doesNotMatch(await page.locator('.cut-preview').innerText(), /Playhead/);
  await page.keyboard.up('Alt');
  await page.waitForTimeout(50);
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
  await page.waitForTimeout(50);
  const scrollLane = await page.locator('.tl-lane').boundingBox();
  await page.mouse.move(scrollLane.x + 200, scrollLane.y + 30);
  await page.waitForTimeout(50);
  assert.match(await page.locator('.cut-preview').innerText(), /5.000s/);
  await page.evaluate(() => {
    document.querySelector('.tl-scroll').scrollLeft = 400;
  });
  await page.waitForTimeout(100);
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
  await page.waitForTimeout(100);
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

  // ── Timeline Markers & Custom Scrollbar ──
  await reset();
  await page.evaluate(async () => {
    const { ui, seek } = await import('/src/state/ui.svelte.ts');
    ui.zoom = 50;
    seek(5);
  });
  await page.waitForTimeout(50);

  // Press 'm' to add a marker at 5s
  await page.keyboard.press('m');
  await page.waitForTimeout(100);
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
  await page.click('.marker-color-btn.marker--yellow');
  await page.click('.marker-actions .btn--solid');
  await page.waitForTimeout(100);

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
  await page.waitForTimeout(100);

  // Jump back to 0s, test Shift+M (next) and Alt+Shift+M (prev)
  await page.evaluate(async () => {
    const { seek } = await import('/src/state/ui.svelte.ts');
    seek(0);
  });
  await page.keyboard.press('Shift+KeyM');
  await page.waitForTimeout(50);
  let ph = await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead);
  assert.equal(ph, 5);

  await page.keyboard.press('Shift+KeyM');
  await page.waitForTimeout(50);
  ph = await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead);
  assert.equal(ph, 10);

  await page.keyboard.press('Alt+Shift+KeyM');
  await page.waitForTimeout(50);
  ph = await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.playhead);
  assert.equal(ph, 5);
  console.log('✓ Shift+M and Alt+Shift+M navigate between markers accurately');

  await page.getByRole('button', { name: 'LOOP SECTION', exact: true }).click();
  assert.deepEqual(
    await page.evaluate(async () => {
      const { getLoopRange, ui } = await import('/src/state/ui.svelte.ts');
      return { range: getLoopRange(), loop: ui.loop, playhead: ui.playhead };
    }),
    { range: { start: 5, end: 10 }, loop: true, playhead: 5 }
  );
  assert.equal(await page.locator('.tl-loop-range').count(), 1);
  await page.evaluate(async () => {
    const { seek, ui } = await import('/src/state/ui.svelte.ts');
    const { doc } = await import('/src/state/document.svelte.ts');
    doc.tracks.forEach((t) => {
      t.muted = true;
    });
    seek(9.95);
    ui.playing = true;
  });
  await page.waitForFunction(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return ui.playhead >= 5 && ui.playhead < 7;
  });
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
  await page.getByRole('button', { name: 'CLEAR RANGE', exact: true }).click();
  assert.equal(await page.locator('.tl-loop-range').count(), 0);
  console.log('✓ marker section loops, follows moved markers, and handles deletion/undo');

  // Alt+M deletes marker at playhead (5s)
  await page.keyboard.press('Alt+KeyM');
  await page.waitForTimeout(100);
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
  await page.waitForTimeout(50);
  await page.mouse.up();
  await page.waitForTimeout(50);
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
  await page.waitForTimeout(100);
  const cutPreviewText = await page.locator('.cut-preview').innerText();
  assert.match(cutPreviewText, /Marker: CutHere/);
  console.log('✓ blade cut tool snaps to marker and displays marker label');

  // Playhead scrubbing snaps to marker
  const rulerZone = await page.locator('.tl-ruler').boundingBox();
  await page.mouse.move(rulerZone.x + 50, rulerZone.y + 10);
  await page.mouse.down();
  await page.mouse.move(rulerZone.x + 2.08 * 50, rulerZone.y + 10);
  await page.waitForTimeout(50);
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

  // Right-click playhead grip opens menu to add marker
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    const { seek } = await import('/src/state/ui.svelte.ts');
    dispatch({ type: 'CLEAR_MARKERS' });
    seek(4);
  });
  const grip = page.locator('.playhead-grip');
  await grip.click({ button: 'right' });
  await page.waitForTimeout(100);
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
  await page.waitForTimeout(100);
  await page.keyboard.press('f');
  await page.waitForTimeout(100);
  assert.ok(
    await page.evaluate(async () => {
      const { ui, getTimelineEnd } = await import('/src/state/ui.svelte.ts');
      return getTimelineEnd() * ui.zoom + 28 <= ui.viewportW + 1;
    })
  );
  await page.screenshot({ path: '/tmp/splice-timeline-mobile.png' });
  console.log('✓ mobile viewport fits the complete timeline');
  assert.deepEqual(errors, []);

  const upgradePage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const upgradeErrors = [];
  upgradePage.on('pageerror', (error) => upgradeErrors.push(error.message));
  await upgradePage.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '0.1.4');
  });
  await upgradePage.goto(server.resolvedUrls.local[0]);
  const changelog = upgradePage.locator('.cl-dialog');
  await changelog.waitFor();
  assert.match(await changelog.innerText(), /v0\.1\.5/);
  assert.match(await changelog.innerText(), /Marker section loops/);
  assert.equal(await changelog.locator('.cl-new').count(), 1);
  assert.equal(
    await upgradePage.evaluate(() => localStorage.getItem('splice_last_version')),
    '0.1.5'
  );
  await changelog.getByRole('button', { name: 'GOT IT' }).click();
  assert.equal(await upgradePage.locator('.cl-dialog').count(), 0);
  assert.deepEqual(upgradeErrors, []);
  console.log('✓ 0.1.4 users see the 0.1.5 changelog and its NEW badge');
} finally {
  await browser?.close();
  await server.close();
}
