import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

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
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.tl-scroll').waitFor();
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
  const positions = async () =>
    page.evaluate(async () => {
      const { doc } = await import('/src/state/document.svelte.ts');
      return Object.fromEntries(doc.clips.map((clip) => [clip.id, clip.trackStart]));
    });
  await reset();
  await page.locator('.clip[title="Moving"]').waitFor();
  await page.evaluate(async () => {
    const { assets } = await import('/src/state/document.svelte.ts');
    const lane = document.querySelector('.tl-lane');
    const transfer = new DataTransfer();
    transfer.setData('text/asset-id', 'insert');
    window._dragAsset = assets.find((asset) => asset.id === 'insert');
    const rect = lane.getBoundingClientRect();
    lane.dispatchEvent(
      new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
        clientX: rect.left + 4 * 40,
        clientY: rect.top + 30
      })
    );
  });
  const dropped = await positions();
  const insertedId = Object.keys(dropped).find((id) => !['left', 'right', 'moving'].includes(id));
  assert.ok(insertedId);
  assert.deepEqual(dropped, { left: 0, right: 7, moving: 13, [insertedId]: 4 });
  await page.locator('.clip[title="Insert"]').waitFor();
  console.log('✓ media-bin drop: oversized clip stays in the gap and pushes later clips right');

  await reset();
  const moving = await page.locator('.clip[title="Moving"]').boundingBox();
  const lane = await page.locator('.tl-lane').boundingBox();
  await page.mouse.move(moving.x + moving.width / 2, moving.y + moving.height / 2);
  await page.mouse.down();
  await page.mouse.move(lane.x + 4 * 40 + moving.width / 2, moving.y + moving.height / 2, {
    steps: 8
  });
  await page.mouse.up();
  assert.deepEqual(await positions(), { left: 0, right: 7, moving: 4 });
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  assert.deepEqual(await positions(), { left: 0, right: 6, moving: 12 });
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'REDO' })
  );
  assert.deepEqual(await positions(), { left: 0, right: 7, moving: 4 });
  console.log(
    '✓ timeline drag: ripple does not accumulate and the entire edit undoes/redoes in one step'
  );
  await reset();
  const pasted = await page.evaluate(async () => {
    const store = await import('/src/state/document.svelte.ts');
    store.copySelection();
    store.dispatch({ type: 'PASTE', playhead: 4 });
    const pasted = store.doc.clips.find((clip) => clip.id === store.doc.selectedClipId);
    const result = {
      start: pasted.trackStart,
      right: store.doc.clips.find((clip) => clip.id === 'right').trackStart,
      moving: store.doc.clips.find((clip) => clip.id === 'moving').trackStart
    };
    store.dispatch({ type: 'UNDO' });
    return { ...result, countAfterUndo: store.doc.clips.length };
  });
  assert.deepEqual(pasted, { start: 4, right: 7, moving: 13, countAfterUndo: 3 });
  console.log('✓ paste: oversized pasted clips use the same ripple insertion and undo together');

  await reset();
  const cancelBox = await page.locator('.clip[title="Moving"]').boundingBox();
  await page.mouse.move(cancelBox.x + cancelBox.width / 2, cancelBox.y + cancelBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(lane.x + 4 * 40 + cancelBox.width / 2, cancelBox.y + cancelBox.height / 2, {
    steps: 4
  });
  await page.evaluate(() =>
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }))
  );
  await page.mouse.up();
  assert.deepEqual(await positions(), { left: 0, right: 6, moving: 12 });
  console.log('✓ canceled drag restores the original positions of the clip and its neighbors');

  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'SELECT', id: 'left' })
  );
  const speed = page.getByRole('spinbutton', { name: 'Clip speed' });
  await speed.fill('0.5');
  await speed.press('Tab');
  assert.deepEqual(await positions(), { left: 0, right: 8, moving: 14 });
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  assert.deepEqual(await positions(), { left: 0, right: 6, moving: 12 });
  await page.evaluate(() => {
    const range = document.querySelector('.props input[type="range"]');
    range.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    for (const speed of ['0.4', '0.5']) {
      range.value = speed;
      range.dispatchEvent(new Event('input', { bubbles: true }));
    }
    range.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  assert.deepEqual(await positions(), { left: 0, right: 8, moving: 14 });
  await reset();
  console.log('✓ slowing a clip makes room on its track; slider updates do not accumulate shifts');

  // The delete cursor targets the clicked clip, even with a different multi-selection.
  const deleteTool = page.getByRole('button', { name: 'DELETE', exact: true });
  const cutTool = page.getByRole('button', { name: 'CUT', exact: true });
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({
      type: 'SELECT',
      ids: ['right', 'moving']
    })
  );
  await deleteTool.click();
  await page.locator('.clip[title="Left"]').click();
  assert.deepEqual(await positions(), { right: 2, moving: 8 });
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  assert.deepEqual(await positions(), { left: 0, right: 6, moving: 12 });
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'REDO' })
  );
  assert.deepEqual(await positions(), { right: 2, moving: 8 });
  await reset();
  await page.locator('.clip[title="Left"]').click({ modifiers: ['Shift'] });
  assert.deepEqual(await positions(), { right: 6, moving: 12 });
  await reset();
  await cutTool.click();
  assert.equal(await deleteTool.getAttribute('aria-pressed'), 'false');
  assert.equal(await cutTool.getAttribute('aria-pressed'), 'true');
  await deleteTool.click();
  assert.equal(await cutTool.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  assert.equal(await deleteTool.getAttribute('aria-pressed'), 'false');
  await reset();
  const selectLeft = () =>
    page.evaluate(async () =>
      (await import('/src/state/document.svelte.ts')).dispatch({ type: 'SELECT', id: 'left' })
    );
  await selectLeft();
  await deleteTool.click({ modifiers: ['Alt'] });
  assert.deepEqual(await positions(), { right: 6, moving: 12 });
  await reset();
  await selectLeft();
  await page.keyboard.press('Alt+Delete');
  assert.deepEqual(await positions(), { right: 6, moving: 12 });
  await reset();
  await selectLeft();
  await page.keyboard.press('Shift+Delete');
  assert.deepEqual(await positions(), { right: 6, moving: 12 });
  await reset();
  await selectLeft();
  await page.keyboard.press('Delete');
  assert.deepEqual(await positions(), { right: 2, moving: 8 });
  await reset();
  console.log(
    '✓ delete cursor: clicked clip only, ripple / Shift gap, undo/redo, exclusive tools, Escape and Alt toolbar shortcut'
  );

  await deleteTool.click();
  const leftClip = page.locator('.clip[title="Left"]');
  await leftClip.dispatchEvent('pointerdown', {
    pointerId: 71,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    clientX: 200,
    clientY: 500
  });
  assert.deepEqual(
    await positions(),
    { left: 0, right: 6, moving: 12 },
    'Touch-down must not delete before a tap completes'
  );
  await leftClip.dispatchEvent('pointercancel', {
    pointerId: 71,
    pointerType: 'touch',
    isPrimary: true
  });
  await leftClip.dispatchEvent('click');
  assert.deepEqual(
    await positions(),
    { left: 0, right: 6, moving: 12 },
    'Canceled touch must not delete'
  );
  await leftClip.dispatchEvent('pointerdown', {
    pointerId: 73,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    clientX: 200,
    clientY: 500
  });
  await leftClip.dispatchEvent('pointermove', {
    pointerId: 73,
    pointerType: 'touch',
    isPrimary: true,
    clientX: 230,
    clientY: 500
  });
  await leftClip.dispatchEvent('pointerup', {
    pointerId: 73,
    pointerType: 'touch',
    isPrimary: true
  });
  await leftClip.dispatchEvent('click');
  assert.deepEqual(
    await positions(),
    { left: 0, right: 6, moving: 12 },
    'Dragging in delete mode must not delete'
  );
  await leftClip.dispatchEvent('pointerdown', {
    pointerId: 74,
    pointerType: 'touch',
    isPrimary: false,
    button: 0
  });
  await leftClip.dispatchEvent('click');
  assert.deepEqual(
    await positions(),
    { left: 0, right: 6, moving: 12 },
    'Secondary touch must not delete'
  );
  await leftClip.dispatchEvent('pointerdown', {
    pointerId: 72,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    clientX: 200,
    clientY: 500
  });
  await page.locator('.ctxmenu').waitFor();
  assert.deepEqual(
    await positions(),
    { left: 0, right: 6, moving: 12 },
    'Long-press must open the menu without deleting'
  );
  await leftClip.dispatchEvent('pointerup', {
    pointerId: 72,
    pointerType: 'touch',
    isPrimary: true
  });
  await leftClip.dispatchEvent('click');
  assert.deepEqual(await positions(), { left: 0, right: 6, moving: 12 });
  await page.getByRole('button', { name: /Delete · keep space/ }).click();
  assert.deepEqual(await positions(), { right: 6, moving: 12 });
  await reset();
  await leftClip.tap();
  assert.deepEqual(await positions(), { right: 2, moving: 8 }, 'Completed touch tap deletes once');
  await reset();
  await leftClip.click({ button: 'right' });
  assert.deepEqual(
    await positions(),
    { left: 0, right: 6, moving: 12 },
    'Right-click opens menu without deleting'
  );
  await page.getByRole('button', { name: /Delete · keep space/ }).click();
  assert.deepEqual(await positions(), { right: 6, moving: 12 });
  await reset();
  await deleteTool.click();

  console.log(
    '✓ delete touch gestures: wait for release, cancel drags and pointer cancellation, ignore secondary touch, preserve long-press menu'
  );

  const rippleCases = await page.evaluate(async () => {
    const { dispatch, doc } = await import('/src/state/document.svelte.ts');
    const initial = JSON.parse(JSON.stringify(doc));
    initial.clips[0].speed = 2;
    initial.tracks.push({ id: 'other', kind: 'audio', name: 'Other', muted: false });
    initial.clips.push({ ...initial.clips[1], id: 'other', trackId: 'other', trackStart: 4 });
    initial.selectedClipId = 'right';
    initial.selectedClipIds = ['left', 'right'];
    dispatch({ type: 'RESET', doc: initial });
    const snapshot = () => Object.fromEntries(doc.clips.map((c) => [c.id, c.trackStart]));
    dispatch({ type: 'DELETE' });
    const ripple = snapshot();
    dispatch({ type: 'DELETE', clipId: 'already-removed' });
    dispatch({ type: 'UNDO' });
    const restored = snapshot();
    dispatch({ type: 'DELETE', leaveGap: true });
    const gap = snapshot();
    dispatch({ type: 'UNDO' });
    dispatch({ type: 'DELETE', clipId: 'left' });
    const target = snapshot();
    dispatch({ type: 'SELECT', id: null });
    dispatch({ type: 'DELETE' });
    dispatch({ type: 'UNDO' });
    return { ripple, restored, gap, target, emptyUndo: snapshot() };
  });
  assert.deepEqual(rippleCases, {
    ripple: { moving: 8, other: 4 },
    restored: { left: 0, right: 6, moving: 12, other: 4 },
    gap: { moving: 12, other: 4 },
    target: { right: 4, moving: 10, other: 4 },
    emptyUndo: { left: 0, right: 6, moving: 12, other: 4 }
  });
  await reset();
  console.log(
    '✓ delete ripple: speed-adjusted duration, existing gaps, isolated tracks, multi-selection, stale targets and empty selection undo'
  );

  const pitch = page.getByRole('spinbutton', { name: 'Pitch in semitones' });
  await pitch.fill('7');
  await pitch.press('Tab');
  const selected = async () =>
    page.evaluate(async () => {
      const { doc } = await import('/src/state/document.svelte.ts');
      const clip = doc.clips.find((clip) => clip.id === doc.selectedClipId);
      return { pitch: clip.pitchSemitones, duration: (clip.out - clip.in) / clip.speed };
    });
  assert.deepEqual(await selected(), { pitch: 7, duration: 3 });
  await page.getByRole('slider', { name: 'Pitch shift' }).focus();
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(await selected(), { pitch: 8, duration: 3 });
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  assert.deepEqual(await selected(), { pitch: 7, duration: 3 });
  await page.getByRole('button', { name: 'Reset pitch to natural' }).click();
  assert.deepEqual(await selected(), { pitch: 0, duration: 3 });
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  assert.deepEqual(await selected(), { pitch: 7, duration: 3 });
  await page.screenshot({ path: '/tmp/splice-pitch-controls.png' });
  console.log('✓ pitch control: deliberate effect, natural reset and undo preserve clip duration');

  const persisted = await page.evaluate(async () => {
    const store = await import('/src/state/document.svelte.ts');
    const text = store.exportProjectJSON();
    const error = store.importProjectJSON(text);
    const pitch = store.doc.clips.find((clip) => clip.id === 'moving').pitchSemitones;
    const oldProject = JSON.parse(text);
    for (const clip of oldProject.clips) delete clip.pitchSemitones;
    const oldError = store.importProjectJSON(JSON.stringify(oldProject));
    const natural = store.doc.clips.every((clip) => clip.pitchSemitones === 0);
    const { ui, seek } = await import('/src/state/ui.svelte.ts');
    const revision = ui.seekRevision;
    seek(2);
    return { error, pitch, oldError, natural, seekRevision: ui.seekRevision - revision };
  });
  assert.deepEqual(persisted, {
    error: null,
    pitch: 7,
    oldError: null,
    natural: true,
    seekRevision: 1
  });
  console.log(
    '✓ project files preserve pitch; older files default to natural pitch; user seeks re-cue audio'
  );
  assert.deepEqual(errors, [], 'Unexpected editor errors');
} finally {
  await browser?.close();
  await server.close();
}
