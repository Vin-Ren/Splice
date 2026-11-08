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
  const page = await createIsolatedPage(browser, { viewport: { width: 1280, height: 900 } });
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
    const { dispatch } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    dispatch({ type: 'CLEAR_MARKERS' });
    for (const [index, time] of [2, 8, 16, 90].entries()) {
      dispatch({
        type: 'ADD_MARKER',
        id: `loop-${index}`,
        time,
        label: ['Intro', 'Verse', 'Chorus', 'Outro'][index],
        color: 'purple'
      });
    }
    ui.zoom = 20;
    ui.playing = false;
    ui.loopMarkerIds = null;
    ui.pendingLoopEndpoint = null;
    ui.loop = false;
  });
  const markers = page.locator('.tl-marker');
  await markers.nth(0).locator('.tl-marker-flag').click({ button: 'right' });
  await page.getByRole('button', { name: 'Set as loop start', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Loop start: Intro' }).waitFor();
  assert.equal(await page.locator('.tl-loop-badge').innerText(), 'IN');
  await page.screenshot({ path: '/tmp/splice-loop-pending.png' });
  await page.locator('.tl-scroll').evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await page.getByRole('status').filter({ hasText: 'Loop start: Intro' }).waitFor();
  await markers.nth(3).locator('.tl-marker-flag').click({ button: 'right' });
  await page.getByRole('button', { name: 'Set as loop end', exact: true }).click();
  await page.locator('.tl-loop-hint').waitFor({ state: 'detached' });
  assert.deepEqual(
    await page.evaluate(async () => {
      const { ui, getLoopRange } = await import('/src/state/ui.svelte.ts');
      return { range: getLoopRange(), playing: ui.playing, loop: ui.loop };
    }),
    { range: { start: 2, end: 90 }, playing: false, loop: true }
  );
  await page.locator('.tl-scroll').evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await page.getByRole('button', { name: /Show loop start: Intro/ }).click();
  await page.getByRole('button', { name: 'Loop playback', exact: true }).click();
  await page.locator('.tl-loop-range.is-muted').waitFor();
  assert.equal(await page.locator('.tl-loop-badge').count(), 2);
  await page.getByRole('button', { name: /Show loop end: Outro/ }).waitFor();
  await page.screenshot({ path: '/tmp/splice-loop-muted.png' });
  await page.getByRole('button', { name: 'Loop playback', exact: true }).click();
  await page.getByRole('button', { name: 'FIT', exact: true }).click();
  await page.mouse.move(500, 300);
  await page.screenshot({ path: '/tmp/splice-loop-complete.png' });
  await page.locator('.playhead-grip').click({ button: 'right' });
  await page
    .locator('.ctxmenu')
    .getByRole('button', { name: 'Clear loop range', exact: true })
    .click();
  await markers.nth(3).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Set as loop end', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel loop selection' }).click();
  assert.equal(await page.locator('.tl-loop-badge').count(), 0);
  await markers.nth(0).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Set as loop start', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.locator('.tl-loop-hint').waitFor({ state: 'detached' });
  await markers.nth(1).focus();
  await page.keyboard.press('Enter');
  const colors = page.locator('.ctxmenu').getByRole('group', { name: 'Marker color' });
  assert.equal(await colors.getByRole('button').count(), 6);
  assert.equal(
    await colors.getByRole('button', { name: 'purple color' }).getAttribute('aria-pressed'),
    'true'
  );
  await page.mouse.move(500, 300);
  await page.screenshot({ path: '/tmp/splice-marker-menu-light.png' });
  await colors.getByRole('button', { name: 'orange color' }).click();
  await markers.nth(1).focus();
  await page.keyboard.press('Enter');
  assert.equal(
    await colors.getByRole('button', { name: 'orange color' }).getAttribute('aria-pressed'),
    'true'
  );
  await page.locator('.ctxmenu').getByRole('button', { name: 'Edit Marker…', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit marker', exact: true });
  const editorColors = editor.getByRole('group', { name: 'Marker color' });
  assert.equal(
    await editorColors.getByRole('button', { name: 'orange color' }).getAttribute('aria-pressed'),
    'true'
  );
  assert.equal(
    await editorColors
      .getByRole('button')
      .first()
      .evaluate((el) => getComputedStyle(el).borderRadius),
    '0px'
  );
  await editorColors.getByRole('button', { name: 'blue color' }).focus();
  await page.keyboard.press('Enter');
  await editor.waitFor();
  await page.screenshot({ path: '/tmp/splice-marker-editor-light.png' });
  await editor.getByRole('button', { name: 'SAVE', exact: true }).click();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  await markers.nth(1).focus();
  await page.keyboard.press('Enter');
  assert.equal(
    await colors.getByRole('button', { name: 'blue color' }).getAttribute('aria-pressed'),
    'true'
  );
  await page.screenshot({ path: '/tmp/splice-marker-menu-dark.png' });
  await page.locator('.ctxmenu').getByRole('button', { name: 'Edit Marker…', exact: true }).click();
  await page.screenshot({ path: '/tmp/splice-marker-editor-dark.png' });
  await editor.getByRole('button', { name: 'CANCEL', exact: true }).click();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.mobilePanel = 'timeline';
    ui.zoom = 8;
  });
  await page.locator('.tl-scroll').evaluate((el) => {
    el.scrollLeft = 0;
  });
  const touchMarker = markers.nth(1).locator('.tl-marker-flag');
  const box = await touchMarker.boundingBox();
  assert.ok(box);
  await touchMarker.dispatchEvent('pointerdown', {
    pointerId: 42,
    pointerType: 'touch',
    isPrimary: true,
    button: 0,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2
  });
  await page
    .locator('.ctxmenu')
    .getByRole('button', { name: 'Set as loop start', exact: true })
    .waitFor();
  await touchMarker.dispatchEvent('pointerup', {
    pointerId: 42,
    pointerType: 'touch',
    isPrimary: true
  });
  const menuBox = await page.locator('.ctxmenu').boundingBox();
  assert.ok(menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= 375);
  await page.screenshot({ path: '/tmp/splice-marker-menu-mobile.png' });
  await page.getByRole('button', { name: 'Set as loop start', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel loop selection' }).waitFor();
  await page.screenshot({ path: '/tmp/splice-marker-pending-mobile.png' });
  await page.getByRole('button', { name: 'Cancel loop selection' }).click();
  assert.deepEqual(errors, []);
  console.log(
    '✓ distant marker selection, offscreen cues, muted range, keyboard menu, cancellation, and shared color picker'
  );
} finally {
  await closeCheckHarness(server, browser);
}
