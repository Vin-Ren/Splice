import assert from 'node:assert/strict';
import {
  closeCheckHarness,
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  createIsolatedPage,
  createDeterministicImageFixture
} from './check-harness.mjs';

const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser();
  const page = await createIsolatedPage(browser);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
    const query = FileSystemFileHandle.prototype.queryPermission;
    FileSystemFileHandle.prototype.queryPermission = function (...args) {
      return localStorage.getItem('test.deny')
        ? Promise.resolve('prompt')
        : query.apply(this, args);
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  const fixture = await createDeterministicImageFixture(page);
  // OPFS supplies a real serializable file handle for automation. Only this test
  // creates fixture bytes there; production stores handles to user-picked files.
  await page.evaluate(async (bytes) => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('smoke.png', { create: true });
    const writer = await handle.createWritable();
    await writer.write(new Uint8Array(bytes));
    await writer.close();
    window.showOpenFilePicker = async () => [handle];
  }, Array.from(fixture.buffer));
  await page.getByRole('button', { name: 'IMPORT', exact: true }).click();
  const ready = () =>
    page.waitForFunction(async () => {
      const { assets } = await import('/src/state/document.svelte.ts');
      return assets.length === 1 && !assets[0].loading && !assets[0].missing;
    });
  await ready();
  const projectId = await page.evaluate(async () => {
    const d = await import('/src/state/document.svelte.ts');
    d.setAssetDuration(d.assets[0].id, 9);
    d.addAssetToTimeline(d.assets[0], 0);
    d.flushProjectSave();
    const handles = await import('/src/engine/mediaHandles.ts');
    if (!(await handles.recoverMediaFile(d.project.id, d.assets[0].id)))
      throw new Error('Handle was not saved');
    return d.project.id;
  });
  await page.reload();
  await ready();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(
    await page.evaluate(async () => {
      const d = await import('/src/state/document.svelte.ts');
      const { fileStore } = await import('/src/engine/mediaStore.ts');
      return {
        duration: d.assets[0].duration,
        clips: d.doc.clips.length,
        file: fileStore.get(d.assets[0].id)?.name
      };
    }),
    { duration: 9, clips: 1, file: 'smoke.png' }
  );
  console.log('✓ refresh restores a serialized handle, timeline and image duration');

  await page.evaluate(async (id) => {
    const d = await import('/src/state/document.svelte.ts');
    d.newProject();
    d.openProject(id);
    d.newProject(); // Cancel restoration while its IndexedDB read is pending.
  }, projectId);
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.asset-row').count(), 0);
  await page.evaluate(async (id) => {
    (await import('/src/state/document.svelte.ts')).openProject(id);
  }, projectId);
  await ready();
  console.log('✓ switching projects cancels stale recovery and restores on return');

  await page.evaluate(() => localStorage.setItem('test.deny', '1'));
  await page.reload();
  await page.getByRole('dialog').filter({ hasText: 'Relink Media' }).waitFor();
  assert.equal(await page.locator('.rl-item').count(), 1);
  console.log('✓ expired permission falls back to the existing relink prompt');

  await page.evaluate(async () => {
    localStorage.removeItem('test.deny');
    await (await navigator.storage.getDirectory()).removeEntry('smoke.png');
  });
  await page.reload();
  await page.getByRole('dialog').filter({ hasText: 'Relink Media' }).waitFor();
  console.log('✓ deleted original falls back to manual relinking');

  await page.getByRole('button', { name: 'LATER', exact: true }).click();
  await page.locator('input[type=file][multiple]').setInputFiles(fixture);
  await ready();
  await page.evaluate(async () => {
    (await import('/src/state/document.svelte.ts')).flushProjectSave();
  });
  await page.reload();
  await page.getByRole('dialog').filter({ hasText: 'Relink Media' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('✓ ordinary file inputs keep the current manual relink behavior');
  assert.deepEqual(
    await page.evaluate(async () => {
      const { pickMediaFiles } = await import('/src/engine/mediaHandles.ts');
      let fallbacks = 0;
      window.showOpenFilePicker = undefined;
      await pickMediaFiles(() => fallbacks++);
      window.showOpenFilePicker = async () => {
        throw new DOMException('', 'AbortError');
      };
      await pickMediaFiles(() => fallbacks++);
      window.showOpenFilePicker = async () => {
        throw new DOMException('', 'SecurityError');
      };
      await pickMediaFiles(() => fallbacks++);
      return { fallbacks };
    }),
    { fallbacks: 2 }
  );
  console.log('✓ unsupported/blocked picker falls back; cancellation does not reopen a picker');
} finally {
  await closeCheckHarness(server, browser);
}
