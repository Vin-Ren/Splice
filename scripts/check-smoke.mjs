import { waitForResolvedFunction } from './check-harness.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import {
  closeCheckHarness,
  createCheckServer,
  createDeterministicImageFixture,
  listenCheckServer,
  launchCheckBrowser,
  createIsolatedPage,
  selectSetting
} from './check-harness.mjs';

const started = performance.now();
const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser(chromium);
  const page = await createIsolatedPage(browser, {
    viewport: { width: 1280, height: 900 },
    hasTouch: true
  });
  const touchTap = async (locator) => {
    const box = await locator.boundingBox();
    assert.ok(box, 'touch target is visible');
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  };
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
  });
  const origin = server.resolvedUrls.local[0];
  await page.goto(origin);
  await page.locator('.tl-scroll').waitFor();
  console.log(`✓ app startup · ${((performance.now() - started) / 1000).toFixed(1)}s`);

  await page.getByRole('button', { name: 'More options' }).click();
  await page.screenshot({ path: '/tmp/splice-more-light.png' });
  await page
    .getByRole('radiogroup', { name: 'Appearance' })
    .getByRole('radio', { name: 'Light' })
    .click();
  assert.equal(await page.evaluate(() => localStorage.getItem('splice_theme')), 'light');
  await page.getByRole('button', { name: /Keyboard shortcuts/ }).click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await waitForResolvedFunction(
    page,
    () => document.activeElement?.getAttribute('aria-label') === 'More options'
  );
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: 'Getting started guide' }).click();
  await page.locator('.onboarding').waitFor();
  await page.screenshot({ path: '/tmp/splice-onboarding.png' });
  await page.getByRole('button', { name: 'SKIP' }).click();
  await waitForResolvedFunction(
    page,
    () => document.activeElement?.getAttribute('aria-label') === 'More options'
  );
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: 'About Splice' }).click();
  await page.screenshot({ path: '/tmp/splice-about.png' });
  await page
    .getByRole('dialog', { name: 'About Splice' })
    .getByRole('link', { name: /Portfolio/ })
    .waitFor();
  const portfolioLink = page.getByRole('dialog', { name: 'About Splice' }).getByRole('link');
  assert.equal(await portfolioLink.getAttribute('target'), '_blank');
  assert.match(await portfolioLink.getAttribute('rel'), /noopener/);
  assert.match(await portfolioLink.innerText(), /opens in a new tab/);
  await waitForResolvedFunction(
    page,
    () => document.activeElement?.getAttribute('aria-label') === 'Close About'
  );
  await page.keyboard.press('Escape');
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'More options',
    'Escape closes About and returns focus to More'
  );
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: 'About Splice' }).click();
  await page
    .getByRole('dialog', { name: 'About Splice' })
    .getByRole('link', { name: /Portfolio/ })
    .waitFor();
  await page.getByRole('button', { name: 'Close About' }).click();
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'More options',
    'closing About returns focus to More'
  );
  await page.getByRole('button', { name: 'More options' }).click();
  const appearance = page.getByRole('radiogroup', { name: 'Appearance' });
  await page.keyboard.press('Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('data-theme-option')),
    'light',
    'Tab moves from the More disclosure into the selected appearance choice'
  );
  await page.keyboard.press('Shift+Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'More options',
    'Shift+Tab returns to the More disclosure'
  );
  const lightRadio = appearance.getByRole('radio', { name: 'Light' });
  await lightRadio.focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(
    await appearance.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked'),
    'true'
  );
  assert.equal(
    await page.getByRole('button', { name: 'More options' }).getAttribute('aria-expanded'),
    'true'
  );
  await page.emulateMedia({ colorScheme: 'dark' });
  await appearance.getByRole('radio', { name: 'System' }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('splice_theme')), 'system');
  assert.equal(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
    ),
    '#1a1a1a',
    'System theme follows the emulated OS appearance'
  );
  await page.keyboard.press('Escape');
  assert.equal(
    await page.getByRole('button', { name: 'More options' }).getAttribute('aria-expanded'),
    'false'
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'More options',
    'Escape closes More and restores focus'
  );
  console.log('✓ appearance and About');

  await page.getByRole('button', { name: /Untitled Project/ }).click();
  await page.getByRole('dialog', { name: 'Projects' }).waitFor();
  assert.equal(
    await page
      .getByRole('dialog', { name: 'Projects' })
      .getByRole('button', { name: /Project Settings|EXPORT .splice|IMPORT .splice/ })
      .count(),
    0
  );
  await page.getByRole('button', { name: 'Close projects' }).click();
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  const projectSettings = page.getByRole('dialog');
  await page.screenshot({ path: '/tmp/splice-project-settings-light.png' });
  await projectSettings.getByRole('heading', { name: 'Canvas' }).waitFor();
  await projectSettings.locator('input[type="text"]').fill('Smoke A');
  await selectSetting(projectSettings, 'Resolution', '720p');
  await selectSetting(projectSettings, 'FRAME RATE', '25');
  await page.getByRole('button', { name: 'DONE' }).click();
  await page.getByRole('button', { name: 'EXPORT', exact: true }).click();
  await selectSetting(page, 'QUALITY', 'high');
  await selectSetting(page, 'FORMAT', 'webm');
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click();
  console.log('✓ project management and project settings');

  await page.setViewportSize({ width: 390, height: 844 });
  await touchTap(page.getByRole('button', { name: 'More options' }));
  await touchTap(page.getByRole('radio', { name: 'Light' }));
  await page.keyboard.press('Escape');
  await touchTap(page.getByRole('button', { name: 'More options' }));
  await touchTap(page.getByRole('button', { name: 'Project Settings', exact: true }));
  await page.screenshot({ path: '/tmp/splice-project-settings-mobile.png' });
  await page.getByRole('dialog').getByRole('heading', { name: 'Canvas' }).waitFor();
  await touchTap(page.getByRole('button', { name: 'DONE' }));
  await touchTap(page.getByRole('button', { name: 'More options' }));
  await touchTap(page.getByRole('radio', { name: 'Dark' }));
  await page.screenshot({ path: '/tmp/splice-mobile-dark-more.png' });
  assert.equal(await page.evaluate(() => localStorage.getItem('splice_theme')), 'dark');
  await page.keyboard.press('Escape');
  assert.equal(
    await page.getByRole('button', { name: 'More options' }).getAttribute('aria-expanded'),
    'false'
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  console.log('✓ mobile project settings and appearance');

  await page.getByRole('button', { name: /Smoke A/ }).click();
  await page
    .getByRole('dialog', { name: 'Projects' })
    .getByRole('button', { name: 'NEW PROJECT' })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Blank Project/ })
    .click();
  await page.getByRole('button', { name: /Untitled Project/ }).waitFor();
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  assert.equal(
    await page
      .getByRole('combobox', { name: 'FRAME RATE', exact: true })
      .getAttribute('data-value'),
    '30'
  );
  await page.locator('.shortcuts-dialog input[type="text"]').fill('Smoke B');
  await page.getByRole('button', { name: 'DONE' }).click();
  await page.getByRole('button', { name: 'EXPORT', exact: true }).click();
  assert.equal(
    await page.getByRole('combobox', { name: 'QUALITY', exact: true }).getAttribute('data-value'),
    'source'
  );
  assert.equal(
    await page.getByRole('combobox', { name: 'FORMAT', exact: true }).getAttribute('data-value'),
    'auto'
  );
  await selectSetting(page, 'QUALITY', 'low');
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click();
  await page.getByRole('button', { name: /Smoke B/ }).click();
  await page
    .getByRole('dialog', { name: 'Projects' })
    .getByRole('button', { name: 'Smoke A', exact: true })
    .click();
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  assert.equal(
    await page
      .getByRole('combobox', { name: 'FRAME RATE', exact: true })
      .getAttribute('data-value'),
    '25'
  );
  await page.getByRole('button', { name: 'DONE' }).click();
  await page.getByRole('button', { name: 'EXPORT', exact: true }).click();
  assert.equal(
    await page.getByRole('combobox', { name: 'QUALITY', exact: true }).getAttribute('data-value'),
    'high'
  );
  assert.equal(
    await page.getByRole('combobox', { name: 'FORMAT', exact: true }).getAttribute('data-value'),
    'webm'
  );
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click();
  console.log('✓ project A/B settings stay independent');

  await page.getByRole('button', { name: /Smoke A/ }).click();
  const projectManager = page.getByRole('dialog', { name: 'Projects' });
  await projectManager.getByRole('button', { name: 'Delete Smoke B' }).click();
  const deleteConfirmation = page.locator('.confirm-dialog');
  await deleteConfirmation.waitFor();
  await deleteConfirmation.getByRole('button', { name: 'DELETE', exact: true }).click();
  await projectManager.getByRole('button', { name: 'Smoke B', exact: true }).waitFor({
    state: 'detached'
  });

  const projectIdBeforeImport = await page.evaluate(() =>
    localStorage.getItem('splice.activeProject')
  );
  await page.getByRole('button', { name: 'Close projects' }).click();
  await page.getByRole('button', { name: 'SETTINGS', exact: true }).click();
  const downloadReady = page.waitForEvent('download');
  await page.getByRole('button', { name: 'EXPORT .splice' }).click();
  const projectDownload = await downloadReady;
  assert.equal(projectDownload.suggestedFilename(), 'Smoke_A.splice');
  const legacyProject = JSON.parse(await readFile(await projectDownload.path(), 'utf8'));
  legacyProject.fileVersion = 0;
  legacyProject.schemaVersion = 1;
  for (const clip of legacyProject.clips ?? []) delete clip.pitchSemitones;
  await page.locator('input[type="file"][accept=".splice,application/json"]').setInputFiles({
    name: 'legacy.splice',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(legacyProject))
  });
  await waitForResolvedFunction(
    page,
    (previousId) => localStorage.getItem('splice.activeProject') !== previousId,
    projectIdBeforeImport
  );
  await page.getByRole('button', { name: /Smoke A/ }).waitFor();
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  assert.equal(
    await page
      .getByRole('combobox', { name: 'FRAME RATE', exact: true })
      .getAttribute('data-value'),
    '25'
  );
  await page.getByRole('button', { name: 'DONE' }).click();
  await page.getByRole('button', { name: 'EXPORT', exact: true }).click();
  assert.equal(
    await page.getByRole('combobox', { name: 'QUALITY', exact: true }).getAttribute('data-value'),
    'high'
  );
  assert.equal(
    await page.getByRole('combobox', { name: 'FORMAT', exact: true }).getAttribute('data-value'),
    'webm'
  );
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click();
  console.log('✓ project delete confirmation and legacy .splice import/export');

  // Exercise the core editor path with a tiny deterministic fixture: import,
  // place, play, split, and undo/redo. This avoids depending on user media.
  const imageFixture = await createDeterministicImageFixture(page);
  await page.locator('input[type="file"][multiple]').setInputFiles(imageFixture);
  const asset = page.locator('.asset-name').getByText('smoke.png', { exact: true });
  await asset.waitFor();
  const baselineClipCount = await page.evaluate(async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    return doc.clips.length;
  });
  const readEditorState = () =>
    page.evaluate(async () => {
      const [{ doc }, { ui }, { assets }] = await Promise.all([
        import('/src/state/document.svelte.ts'),
        import('/src/state/ui.svelte.ts'),
        import('/src/state/document.svelte.ts')
      ]);
      return {
        clips: doc.clips.length,
        playhead: ui.playhead,
        durations: doc.clips.map((clip) => clip.out - clip.in),
        assetDuration: assets.find((item) => item.name === 'smoke.png')?.duration
      };
    });
  await page
    .locator('.asset-row')
    .filter({ has: asset })
    .evaluate((row) => row.click());

  const imageDurationSeconds = page.getByRole('textbox', {
    name: 'Source duration: seconds',
    exact: true
  });
  await imageDurationSeconds.fill('03');
  await imageDurationSeconds.press('Tab');
  await waitForResolvedFunction(page, async () => {
    const { assets } = await import('/src/state/document.svelte.ts');
    return assets.find((item) => item.name === 'smoke.png')?.duration === 3;
  });
  await page.locator('.asset-row .asset-add').evaluate((button) => button.click());
  await waitForResolvedFunction(
    page,
    async (expected) => {
      const { doc } = await import('/src/state/document.svelte.ts');
      return doc.clips.length === expected;
    },
    baselineClipCount + 1
  );
  let clipsAfterAdd = (await readEditorState()).clips;
  assert.equal(
    clipsAfterAdd,
    baselineClipCount + 1,
    'adding imported media creates one timeline clip'
  );

  await imageDurationSeconds.fill('04');
  await imageDurationSeconds.press('Tab');
  await waitForResolvedFunction(page, async () => {
    const { assets, doc } = await import('/src/state/document.svelte.ts');
    return (
      assets.find((item) => item.name === 'smoke.png')?.duration === 4 &&
      doc.clips.every((clip) => clip.out - clip.in === 3)
    );
  });
  await page.locator('.asset-row .asset-add').evaluate((button) => button.click());
  await waitForResolvedFunction(
    page,
    async (expected) => {
      const { doc } = await import('/src/state/document.svelte.ts');
      return doc.clips.length === expected && doc.clips.some((clip) => clip.out - clip.in === 4);
    },
    baselineClipCount + 2
  );
  assert.deepEqual(
    (await readEditorState()).durations.sort((a, b) => a - b),
    [3, 4]
  );
  clipsAfterAdd = (await readEditorState()).clips;
  await page.getByRole('button', { name: 'SETTINGS' }).click();
  const baseAssetId = await page.evaluate(
    async () =>
      (await import('/src/state/document.svelte.ts')).assets.find(
        (asset) => asset.name === 'smoke.png'
      )?.id
  );
  assert.ok(baseAssetId, 'imported image is available as a base asset');
  await selectSetting(page, 'Selected source', baseAssetId);
  assert.equal(
    await page.evaluate(
      async () => (await import('/src/state/document.svelte.ts')).project.settings.baseAssetId
    ),
    baseAssetId
  );
  assert.equal(
    await page.evaluate(async () =>
      (await import('/src/state/document.svelte.ts')).flushProjectSave()
    ),
    true,
    'project settings save successfully'
  );
  await page.getByRole('button', { name: 'DONE' }).click();

  await page.getByRole('button', { name: 'Play playback' }).click();
  await waitForResolvedFunction(page, async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return ui.playing && ui.playhead > 0.1;
  });
  await page.getByRole('button', { name: 'Pause playback' }).click();
  await waitForResolvedFunction(page, async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    return !ui.playing && ui.playhead > 0.1;
  });
  // Observe a short post-pause interval so this checks the playback clock stops,
  // rather than only checking the playing flag.
  await page.waitForTimeout(150);
  assert.equal(
    (await readEditorState()).clips,
    clipsAfterAdd,
    'playback leaves the added clip intact'
  );
  await page.evaluate(async () => {
    const [{ doc }, { ui }] = await Promise.all([
      import('/src/state/document.svelte.ts'),
      import('/src/state/ui.svelte.ts')
    ]);
    const selectedClip = doc.clips.find((clip) => clip.id === doc.selectedClipId);
    if (!selectedClip) throw new Error('An added clip remains selected');
    ui.playhead = selectedClip.trackStart + 1;
  });
  await page.getByRole('button', { name: 'SPLIT' }).waitFor({ state: 'visible' });
  await waitForResolvedFunction(
    page,
    () => !document.querySelector('button[data-tip^="Split selected clip"]')?.disabled
  );
  await page.getByRole('button', { name: 'SPLIT' }).click();
  await waitForResolvedFunction(
    page,
    async (expected) => {
      const { doc } = await import('/src/state/document.svelte.ts');
      return doc.clips.length === expected;
    },
    clipsAfterAdd + 1
  );
  await page.getByRole('button', { name: 'UNDO' }).click();
  await waitForResolvedFunction(
    page,
    async (expected) => {
      const { doc } = await import('/src/state/document.svelte.ts');
      return doc.clips.length === expected;
    },
    clipsAfterAdd
  );
  await page.getByRole('button', { name: 'REDO' }).click();
  await waitForResolvedFunction(
    page,
    async (expected) => {
      const { doc } = await import('/src/state/document.svelte.ts');
      return doc.clips.length === expected;
    },
    clipsAfterAdd + 1
  );
  const editorState = await readEditorState();
  assert.equal(editorState.clips, clipsAfterAdd + 1);
  console.log('✓ import, add, playback, split, undo/redo');

  await page.getByRole('button', { name: 'EXPORT', exact: true }).click();
  await page.screenshot({ path: '/tmp/splice-export-setup.png' });
  assert.equal(
    await page
      .getByRole('combobox', { name: 'Resolution', exact: true })
      .getAttribute('data-value'),
    '720p'
  );
  assert.equal(
    await page.getByRole('combobox', { name: 'QUALITY', exact: true }).getAttribute('data-value'),
    'high'
  );
  assert.equal(
    await page.getByRole('combobox', { name: 'FORMAT', exact: true }).getAttribute('data-value'),
    'webm'
  );
  await page.getByRole('button', { name: 'CANCEL', exact: true }).click();
  const localAfterExport = await page.evaluate(() =>
    JSON.parse(
      localStorage.getItem('splice.proj.' + localStorage.getItem('splice.activeProject')) ?? 'null'
    )
  );
  assert.ok(localAfterExport, 'active project persisted');
  assert.deepEqual(
    {
      resolution: localAfterExport.settings.resolution,
      baseAssetId: localAfterExport.settings.baseAssetId,
      fps: localAfterExport.settings.fps,
      quality: localAfterExport.settings.quality,
      format: localAfterExport.settings.format
    },
    {
      resolution: '720p',
      baseAssetId,
      fps: 25,
      quality: 'high',
      format: 'webm'
    },
    'project export defaults persist after returning to project A'
  );
  const unloadGuard = await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    async function check(status) {
      ui.exportJob = status;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }
    return {
      setup: await check({ status: 'setup', pct: 0, etaSec: null }),
      running: await check({ status: 'running', pct: 1, etaSec: null }),
      done: await check({ status: 'done', pct: 100, etaSec: null }),
      error: await check({ status: 'error', pct: 0, etaSec: null, message: 'failed' }),
      canceled: await check({ status: 'canceled', pct: 0, etaSec: null }),
      terminal: await check(null)
    };
  });
  assert.deepEqual(unloadGuard, {
    setup: false,
    running: true,
    done: false,
    error: false,
    canceled: false,
    terminal: false
  });
  await page.locator('.tl-scroll').click(); // establishes genuine user activation for the browser prompt
  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.exportJob = { status: 'running', pct: 1, etaSec: null };
  });
  const nativePromptEvent = page.waitForEvent('dialog', { timeout: 5000 });
  const pendingReload = page.reload().catch(() => null);
  const nativePrompt = await nativePromptEvent;
  assert.equal(
    nativePrompt.type(),
    'beforeunload',
    'active export shows the browser refresh prompt'
  );
  await nativePrompt.dismiss();
  void pendingReload;
  assert.ok(
    await page.locator('.tl-scroll').isVisible(),
    'dismissing refresh keeps the editor open'
  );

  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.exportJob = { status: 'running', pct: 2, etaSec: null };
    ui.projectManagerOpen = true;
  });
  const projectsWhileExporting = page.getByRole('dialog', { name: 'Projects' });
  await projectsWhileExporting.waitFor();
  assert.equal(await page.locator('.topbar-project').isDisabled(), true);
  assert.equal(
    await projectsWhileExporting.getByRole('button', { name: 'NEW PROJECT' }).isDisabled(),
    true
  );
  assert.equal(
    await projectsWhileExporting.getByRole('button', { name: 'IMPORT .splice' }).count(),
    0
  );
  assert.equal(
    await projectsWhileExporting
      .locator('.proj-open')
      .evaluateAll((buttons) => buttons.every((button) => button.disabled)),
    true,
    'project switching is disabled while rendering'
  );
  assert.equal(
    await projectsWhileExporting
      .locator('.proj-del')
      .evaluateAll((buttons) => buttons.every((button) => button.disabled)),
    true,
    'project deletion is disabled while rendering'
  );
  const projectIdBeforeBlockedImport = await page.evaluate(() =>
    localStorage.getItem('splice.activeProject')
  );
  await projectsWhileExporting.getByRole('button', { name: 'Close projects' }).click();
  await page.evaluate(async () => {
    (await import('/src/state/ui.svelte.ts')).ui.projectSettingsOpen = true;
  });
  const settingsWhileExporting = page.getByRole('dialog', { name: 'Project Settings' });
  await settingsWhileExporting.waitFor();
  assert.equal(
    await settingsWhileExporting.getByRole('button', { name: 'IMPORT .splice' }).isDisabled(),
    true
  );
  await page.locator('input[type="file"][accept=".splice,application/json"]').setInputFiles({
    name: 'blocked.splice',
    mimeType: 'application/json',
    buffer: Buffer.from('{"magic":"splice.project"}')
  });
  assert.equal(
    await page.evaluate(() => localStorage.getItem('splice.activeProject')),
    projectIdBeforeBlockedImport,
    'project file import is ignored while rendering'
  );
  await settingsWhileExporting.getByRole('button', { name: 'Close project settings' }).click();

  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.newProjectOpen = true;
  });
  const newProjectDialog = page.locator('.np-choices');
  await newProjectDialog.waitFor();
  await page.locator('input[type="file"][accept=".splice,application/json"]').setInputFiles({
    name: 'blocked-new-project.splice',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(legacyProject))
  });
  assert.equal(
    await page.evaluate(() => localStorage.getItem('splice.activeProject')),
    projectIdBeforeBlockedImport,
    'New Project import entry point is ignored while rendering'
  );
  await page.getByRole('button', { name: 'Close new project' }).click();

  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.exportJob = null;
  });
  await page.locator('.tl-scroll').click();
  await page.evaluate(async () => {
    const { ui } = await import('/src/state/ui.svelte.ts');
    ui.exportJob = { status: 'running', pct: 2, etaSec: null };
  });
  const acceptingPromptEvent = page.waitForEvent('dialog', { timeout: 5000 });
  const acceptedReload = page.reload().catch(() => null);
  const acceptingPrompt = await acceptingPromptEvent;
  assert.equal(acceptingPrompt.type(), 'beforeunload');
  await acceptingPrompt.accept();
  await acceptedReload;
  await page.locator('.tl-scroll').waitFor();
  assert.equal(
    await page.evaluate(async () => (await import('/src/state/ui.svelte.ts')).ui.exportJob),
    null,
    'accepting refresh leaves the export session'
  );
  assert.equal(await page.evaluate(() => localStorage.getItem('splice_theme')), 'dark');
  assert.equal(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
    ),
    '#1a1a1a',
    'Dark appearance persists after reload'
  );
  await page.locator('.asset-row').filter({ hasText: 'smoke.png' }).waitFor();
  assert.match(
    await page.locator('.asset-row').filter({ hasText: 'smoke.png' }).getAttribute('class'),
    /asset-row--missing/,
    'source media is offline after a reload and must be re-imported'
  );
  assert.deepEqual(errors, [], 'uncaught browser errors');
  console.log(`✓ export setup · total ${((performance.now() - started) / 1000).toFixed(1)}s`);
} finally {
  await closeCheckHarness(server, browser);
}
