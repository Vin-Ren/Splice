import { waitForResolvedFunction } from './check-harness.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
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
  browser = await launchCheckBrowser(chromium);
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
    const { assets, dispatch } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    assets.push({ id: 'image', name: 'Still', kind: 'image', duration: 10, width: 32, height: 32 });
    dispatch({
      type: 'RESET',
      doc: {
        tracks: [{ id: 'v', name: 'Video', kind: 'video', muted: false }],
        clips: [
          {
            id: 'c',
            sourceId: 'image',
            trackId: 'v',
            trackStart: 0,
            in: 0,
            out: 10,
            speed: 1,
            gain: 1
          }
        ],
        selectedClipId: 'c',
        selectedClipIds: ['c']
      }
    });
    ui.zoom = 40;
  });
  await page.locator('.btn--play').click();
  await waitForResolvedFunction(
    page,
    async () => {
      const { ui } = await import('/src/state/ui.svelte.ts');
      return ui.playing && ui.playhead > 0.1;
    },
    undefined,
    { timeout: 3000 }
  );
  console.log('✓ still-image playback advances without requesting nonexistent audio');

  for (const selector of ['.tl-ruler', '.scrub']) {
    const target = page.locator(selector);
    const box = await target.boundingBox();
    assert.ok(box, selector);
    await target.dispatchEvent('pointerdown', {
      pointerId: 42,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2
    });
    assert.equal(
      await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.scrubbing),
      true
    );
    await page.evaluate(() =>
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 42 }))
    );
    assert.equal(
      await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.scrubbing),
      false
    );
  }
  console.log('✓ canceled ruler and preview scrubs release the playback clock');
  await page.evaluate(async () => {
    (await import('/src/state/ui.svelte.ts')).ui.playing = false;
  });

  const rejected = await page.evaluate(async () => {
    const { importProjectJSON, project, exportProjectJSON } =
      await import('/src/state/document.svelte.ts');
    const before = project.id;
    const data = JSON.parse(exportProjectJSON());
    data.clips.push({ ...data.clips[0] });
    const error = importProjectJSON(JSON.stringify(data));
    return { error, unchanged: project.id === before };
  });
  assert.equal(typeof rejected.error, 'string');
  assert.equal(rejected.unchanged, true);
  console.log('✓ malformed project import is rejected without replacing the active project');

  const edge = page.locator('.clip-trim--r');
  const box = await edge.boundingBox();
  await edge.dispatchEvent('pointerdown', {
    pointerId: 43,
    pointerType: 'pen',
    isPrimary: true,
    button: 0,
    clientX: box.x + 2,
    clientY: box.y + 20
  });
  await page.evaluate(async () => {
    const { newProject } = await import('/src/state/document.svelte.ts');
    newProject();
  });
  await waitForResolvedFunction(page, async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    return doc.clips.length === 0;
  });
  console.log('✓ switching projects during a trim cannot restore the previous timeline');
  const saveResults = await page.evaluate(async () => {
    const { flushProjectSave } = await import('/src/state/document.svelte.ts');
    const stored = flushProjectSave();
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function () {
      throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
    };
    let failed;
    try {
      failed = flushProjectSave();
    } finally {
      Storage.prototype.setItem = original;
    }
    return { stored, failed };
  });
  assert.deepEqual(saveResults, { stored: true, failed: false });
  console.log('✓ save flush reports storage failures without throwing');
  assert.deepEqual(errors, []);
} finally {
  await closeCheckHarness(server, browser);
}
