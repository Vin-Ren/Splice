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
  const page = await createIsolatedPage(browser, {
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1
  });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('splice_welcome', '1');
    localStorage.setItem('splice_onboard', '1');
    localStorage.setItem('splice_last_version', '999.0.0');
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.canvas-wrap').waitFor();
  await waitForResolvedFunction(page, async () =>
    Boolean((await import('/src/engine/bridge.ts')).getWorker())
  );
  await page.evaluate(async () => {
    const { assets, dispatch, project } = await import('/src/state/document.svelte.ts');
    const { ui } = await import('/src/state/ui.svelte.ts');
    const { engineSend } = await import('/src/engine/bridge.ts');
    const image = new OffscreenCanvas(180, 320);
    const context = image.getContext('2d');
    context.fillStyle = '#e11d48';
    context.fillRect(0, 0, 180, 320);
    const bitmap = await createImageBitmap(image);
    assets.splice(0, assets.length, {
      id: 'portrait',
      name: 'Portrait fixture',
      duration: 5,
      width: 180,
      height: 320,
      kind: 'image',
      missing: false
    });
    project.settings.resolution = 'custom';
    project.settings.customWidth = 1280;
    project.settings.customHeight = 720;
    project.settings.aspectRatio = '16:9';
    dispatch({
      type: 'RESET',
      doc: {
        tracks: [
          { id: 'front', name: 'Front', kind: 'video', muted: false },
          { id: 'back', name: 'Back', kind: 'video', muted: false }
        ],
        clips: [
          {
            id: 'front-clip',
            sourceId: 'portrait',
            trackId: 'front',
            trackStart: 0,
            in: 0,
            out: 5,
            speed: 1,
            gain: 1,
            leftGain: 1,
            rightGain: 1,
            transform: {
              x: 0.35,
              y: 0.5,
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              flipX: false,
              flipY: false
            }
          },
          {
            id: 'back-clip',
            sourceId: 'portrait',
            trackId: 'back',
            trackStart: 0,
            in: 0,
            out: 5,
            speed: 1,
            gain: 1,
            leftGain: 1,
            rightGain: 1,
            transform: {
              x: 0.75,
              y: 0.5,
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              flipX: false,
              flipY: false
            }
          }
        ],
        selectedClipId: 'front-clip',
        selectedClipIds: ['front-clip'],
        markers: []
      }
    });
    ui.previewMode = 'timeline';
    ui.playhead = 0.5;
    ui.lastFocused = 'clip';
    engineSend({ type: 'load_image', assetId: 'portrait', bitmap }, [bitmap]);
  });
  const overlay = page.locator('.transform-overlay');
  await overlay.waitFor();
  await waitForResolvedFunction(
    page,
    () => document.querySelector('.transform-overlay')?.getBoundingClientRect().width > 0
  );
  assert.equal((await page.locator('.canvas-resolution').textContent()).trim(), '1280 × 720');

  await page.getByRole('button', { name: 'SETTINGS' }).click();
  const projectResolution = page.getByRole('combobox', { name: 'Resolution' });
  await projectResolution.click();
  assert.equal(await page.getByRole('option', { name: 'Source (180x320)' }).count(), 1);
  await page.getByRole('option', { name: 'Source (180x320)' }).click();
  assert.equal((await page.locator('.canvas-resolution').textContent()).trim(), '180 × 320');
  assert.equal((await page.getByTestId('canvas-aspect-ratio').textContent()).trim(), '9:16');
  await projectResolution.click();
  await page.getByRole('option', { name: '720p', exact: true }).click();
  assert.equal((await page.locator('.canvas-resolution').textContent()).trim(), '1280 × 720');
  assert.equal((await page.getByTestId('canvas-aspect-ratio').textContent()).trim(), '16:9');
  assert.equal(await page.getByRole('combobox', { name: 'Selected source' }).count(), 1);
  await projectResolution.click();
  await page.getByRole('option', { name: 'Custom', exact: true }).click();
  const customWidth = page.getByRole('spinbutton', { name: 'Canvas width pixels' });
  const customHeight = page.getByRole('spinbutton', { name: 'Canvas height pixels' });
  await customWidth.fill('1001');
  await customWidth.press('Tab');
  await customHeight.fill('1001');
  await customHeight.press('Tab');
  await waitForResolvedFunction(page, async () => {
    const { project } = await import('/src/state/document.svelte.ts');
    return project.settings.customWidth === 1002 && project.settings.customHeight === 1002;
  });
  assert.equal((await page.locator('.canvas-resolution').textContent()).trim(), '1002 × 1002');
  assert.equal((await page.getByTestId('canvas-aspect-ratio').textContent()).trim(), '1:1');
  await projectResolution.click();
  await page.getByRole('option', { name: '720p', exact: true }).click();
  assert.equal((await page.locator('.canvas-resolution').textContent()).trim(), '1280 × 720');
  const sourceAlignment = await page.evaluate(() => {
    const field = [...document.querySelectorAll('.project-field')].find(
      (candidate) =>
        candidate.querySelector('.project-field-label')?.textContent.trim() === 'SELECTED SOURCE'
    );
    const label = field?.querySelector('.project-field-label')?.getBoundingClientRect();
    const control = field?.querySelector('.ds-select-trigger')?.getBoundingClientRect();
    return label && control
      ? Math.abs(label.top + label.height / 2 - (control.top + control.height / 2))
      : Infinity;
  });
  assert.ok(sourceAlignment < 2, `Selected Source label is misaligned by ${sourceAlignment}px`);
  await page.getByRole('button', { name: 'Close project settings' }).click();

  await page.getByRole('button', { name: 'EXPORT', exact: true }).click();
  const exportResolution = page.getByRole('combobox', { name: 'Resolution' });
  assert.equal(await exportResolution.count(), 1);
  await exportResolution.click();
  await page.getByRole('option', { name: 'Canvas (180x320)' }).click();
  assert.equal((await page.locator('.canvas-resolution').textContent()).trim(), '180 × 320');
  await exportResolution.click();
  await page.getByRole('option', { name: '720p', exact: true }).click();
  assert.equal((await page.locator('.canvas-resolution').textContent()).trim(), '1280 × 720');
  await page.getByRole('button', { name: 'Close export' }).click();

  const aligned = await page.evaluate(() => {
    const canvas = document.querySelector('.comp-canvas').getBoundingClientRect();
    const svg = document.querySelector('.transform-overlay').getBoundingClientRect();
    const outline = document.querySelector('.transform-outline').getBoundingClientRect();
    return {
      canvas: { x: canvas.x, y: canvas.y, width: canvas.width, height: canvas.height },
      svg: { x: svg.x, y: svg.y, width: svg.width, height: svg.height },
      outline: { x: outline.x, y: outline.y, width: outline.width, height: outline.height }
    };
  });
  assert.ok(Math.abs(aligned.canvas.x - aligned.svg.x) < 0.75, JSON.stringify(aligned));
  assert.ok(Math.abs(aligned.canvas.y - aligned.svg.y) < 0.75, JSON.stringify(aligned));
  assert.ok(Math.abs(aligned.canvas.width - aligned.svg.width) < 0.75, JSON.stringify(aligned));
  assert.ok(Math.abs(aligned.canvas.height - aligned.svg.height) < 0.75, JSON.stringify(aligned));
  assert.ok(
    Math.abs(
      aligned.outline.x +
        aligned.outline.width / 2 -
        (aligned.canvas.x + aligned.canvas.width * 0.35)
    ) < 1,
    JSON.stringify(aligned)
  );
  assert.ok(
    Math.abs(
      aligned.outline.y +
        aligned.outline.height / 2 -
        (aligned.canvas.y + aligned.canvas.height * 0.5)
    ) < 1,
    JSON.stringify(aligned)
  );

  const canvasBox = await page.locator('.comp-canvas').boundingBox();
  await page.mouse.click(
    canvasBox.x + canvasBox.width * 0.75,
    canvasBox.y + canvasBox.height * 0.5
  );
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/document.svelte.ts')).doc.selectedClipId === 'back-clip'
  );
  await waitForResolvedFunction(page, () => {
    const rect = document.querySelector('.transform-outline')?.getBoundingClientRect();
    const canvas = document.querySelector('.comp-canvas')?.getBoundingClientRect();
    return (
      rect && canvas && Math.abs(rect.x + rect.width / 2 - (canvas.x + canvas.width * 0.75)) < 2
    );
  });

  // Keep subsequent rear-clip gesture fixtures unobscured; overlap is checked separately below.
  await page.evaluate(async () => {
    const { dispatch, doc } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'BEGIN_TRANSFORM', clipId: 'front-clip' });
    dispatch({
      type: 'SET_TRANSFORM',
      clipId: 'front-clip',
      transform: {
        ...doc.clips.find((clip) => clip.id === 'front-clip').transform,
        x: -2
      }
    });
    dispatch({ type: 'COMMIT_TRANSFORM' });
  });

  const xField = page.getByRole('spinbutton', { name: 'Media X position pixels' });
  const yField = page.getByRole('spinbutton', { name: 'Media Y position pixels' });
  const sizeX = page.getByRole('spinbutton', { name: 'Media horizontal scale percent' });
  const rotation = page.getByRole('spinbutton', { name: 'Media rotation degrees' });
  await xField.fill('700');
  await xField.press('Tab');
  await waitForResolvedFunction(
    page,
    async () =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x -
          700 / 1280
      ) < 1e-8
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  await waitForResolvedFunction(
    page,
    async () =>
      (await import('/src/state/document.svelte.ts')).doc.clips.find(
        (clip) => clip.id === 'back-clip'
      ).transform.x === 0.75
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'REDO' })
  );

  await yField.fill('400');
  await yField.press('Tab');
  await waitForResolvedFunction(
    page,
    async () =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.y -
          400 / 720
      ) < 1e-8
  );
  await rotation.fill('22.5');
  await rotation.press('Tab');
  await waitForResolvedFunction(
    page,
    async () =>
      (await import('/src/state/document.svelte.ts')).doc.clips.find(
        (clip) => clip.id === 'back-clip'
      ).transform.rotation === 22.5
  );

  assert.equal(
    await page
      .getByRole('button', { name: 'Toggle linked media scale' })
      .getAttribute('aria-pressed'),
    'true'
  );
  await sizeX.fill('150');
  await sizeX.press('Tab');
  await waitForResolvedFunction(page, async () => {
    const clip = (await import('/src/state/document.svelte.ts')).doc.clips.find(
      (item) => item.id === 'back-clip'
    );
    return (
      Math.abs(clip.transform.scaleX - 1.5) < 1e-8 && Math.abs(clip.transform.scaleY - 1.5) < 1e-8
    );
  });
  await page.getByRole('button', { name: 'Toggle linked media scale' }).click();
  await sizeX.fill('50');
  await sizeX.press('Tab');
  const sizeY = page.getByRole('spinbutton', { name: 'Media vertical scale percent' });
  await sizeY.fill('75');
  await sizeY.press('Tab');
  await waitForResolvedFunction(page, async () => {
    const transform = (await import('/src/state/document.svelte.ts')).doc.clips.find(
      (clip) => clip.id === 'back-clip'
    ).transform;
    return transform.scaleX === 0.5 && transform.scaleY === 0.75;
  });
  await page.getByRole('button', { name: 'Rotate media 90 degrees clockwise' }).click();
  await waitForResolvedFunction(
    page,
    async () =>
      (await import('/src/state/document.svelte.ts')).doc.clips.find(
        (clip) => clip.id === 'back-clip'
      ).transform.rotation === 112.5
  );
  await page.getByRole('button', { name: 'Fill project with media' }).click();
  await waitForResolvedFunction(
    page,
    async () =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.scaleX -
          1280 / 405
      ) < 0.02
  );
  await page.getByRole('button', { name: 'Fit media to project' }).click();
  await waitForResolvedFunction(page, async () => {
    const clip = (await import('/src/state/document.svelte.ts')).doc.clips.find(
      (item) => item.id === 'back-clip'
    );
    return (
      clip.transform.x === 0.5 &&
      clip.transform.y === 0.5 &&
      clip.transform.scaleX === 1 &&
      clip.transform.scaleY === 1 &&
      clip.transform.rotation === 0
    );
  });
  await page.getByRole('button', { name: 'Center media' }).click();
  await page.getByRole('button', { name: 'Reset media transform' }).click();

  const surface = page.locator('.transform-overlay');
  await surface.focus();
  await page.evaluate(async () => {
    const { engineSend, getWorker } = await import('/src/engine/bridge.ts');
    window.transformAcks = [];
    window.transformMessages = [];
    window.transformWorkerMessages = [];
    const worker = getWorker();
    const post = worker.postMessage.bind(worker);
    worker.postMessage = (message, ...transfer) => {
      if (message?.type === 'transform_draft') window.transformMessages.push(message);
      return post(message, ...transfer);
    };
    worker.addEventListener('message', (event) => {
      window.transformWorkerMessages.push(event.data?.type);
      if (event.data?.type === 'transform_draft_ack') window.transformAcks.push(event.data);
    });
    worker.addEventListener('error', (event) =>
      window.transformWorkerMessages.push(`error:${event.message}`)
    );
    engineSend({ type: 'seek', time: 0.5, requestId: 4455, includeBitmap: true });
  });
  const beforeNudge = await page.evaluate(
    async () =>
      (await import('/src/state/document.svelte.ts')).doc.clips.find(
        (clip) => clip.id === 'back-clip'
      ).transform.x
  );
  await page.keyboard.press('ArrowRight');
  await waitForResolvedFunction(
    page,
    async (before) =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x -
          (before + 1 / 1280)
      ) < 1e-8,
    beforeNudge
  );
  await waitForResolvedFunction(page, () =>
    window.transformWorkerMessages.includes('preview_pass_complete')
  );
  await page.waitForTimeout(250);
  const nudgeStatus = await overlay.evaluate((node) => ({
    active: node.getAttribute('data-gesture-active'),
    focused: node === document.activeElement,
    acks: window.transformAcks.length,
    messages: window.transformMessages.length,
    workerMessages: window.transformWorkerMessages
  }));
  assert.equal(nudgeStatus.active, 'false', JSON.stringify(nudgeStatus));
  assert.ok(
    nudgeStatus.acks > 0 && nudgeStatus.messages > 0 && nudgeStatus.messages <= 2,
    JSON.stringify(nudgeStatus)
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  await waitForResolvedFunction(
    page,
    async (expected) =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x - expected
      ) < 1e-8,
    beforeNudge
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'REDO' })
  );
  await waitForResolvedFunction(
    page,
    async (expected) =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x - expected
      ) < 1e-8,
    beforeNudge + 1 / 1280
  );

  const rotateHandle = page.getByRole('button', { name: 'Rotate media', exact: true });
  assert.equal(await overlay.getAttribute('data-gesture-active'), 'false');
  const rotateBox = await rotateHandle.boundingBox();
  assert.ok(rotateBox && rotateBox.width >= 24 && rotateBox.height >= 24);
  await page.mouse.move(rotateBox.x + rotateBox.width / 2, rotateBox.y + rotateBox.height / 2);
  const rotateCursor = await rotateHandle.evaluate((node) => getComputedStyle(node).cursor);
  assert.match(rotateCursor, /data:image\/svg\+xml/);
  const rotateHandleVisual = await page.locator('.rotation-handle').boundingBox();
  const rotateIconVisual = await page.locator('.rotation-icon').boundingBox();
  assert.ok(
    Math.abs(
      rotateHandleVisual.x +
        rotateHandleVisual.width / 2 -
        (rotateIconVisual.x + rotateIconVisual.width / 2)
    ) < 0.75 &&
      Math.abs(
        rotateHandleVisual.y +
          rotateHandleVisual.height / 2 -
          (rotateIconVisual.y + rotateIconVisual.height / 2)
      ) < 0.75,
    JSON.stringify({ rotateHandleVisual, rotateIconVisual })
  );
  assert.equal(
    await page.locator('.rotation-handle').evaluate((node) => getComputedStyle(node).fill),
    'rgb(138, 138, 138)'
  );
  await page.mouse.move(0, 0);
  assert.equal(
    await page.locator('.rotation-handle').evaluate((node) => getComputedStyle(node).fill),
    'rgb(16, 19, 19)'
  );
  const selectedBounds = await page.locator('.transform-outline').boundingBox();
  const rotateCenter = {
    x: selectedBounds.x + selectedBounds.width / 2,
    y: selectedBounds.y + selectedBounds.height / 2
  };
  const rotateStart = {
    x: rotateBox.x + rotateBox.width / 2,
    y: rotateBox.y + rotateBox.height / 2
  };
  const rotateRadius = Math.hypot(rotateStart.x - rotateCenter.x, rotateStart.y - rotateCenter.y);
  await page.mouse.move(rotateStart.x, rotateStart.y);
  await page.mouse.down();
  await page.mouse.move(
    rotateCenter.x + rotateRadius / Math.sqrt(2),
    rotateCenter.y - rotateRadius / Math.sqrt(2),
    { steps: 5 }
  );
  await page.mouse.up();
  await waitForResolvedFunction(
    page,
    async () =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.rotation - 45
      ) < 1
  );
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5);

  const moveHandle = page.getByRole('button', { name: 'Move media' });
  const moveBox = await moveHandle.boundingBox();
  const currentCanvas = await page.locator('.comp-canvas').boundingBox();
  const from = { x: moveBox.x + moveBox.width / 2, y: moveBox.y + moveBox.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 24, from.y + 12, { steps: 5 });
  await page.mouse.up();
  await waitForResolvedFunction(
    page,
    async (target) =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x - target
      ) < 1e-8,
    beforeNudge + 1 / 1280 + 24 / currentCanvas.width
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  await waitForResolvedFunction(
    page,
    async () =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x -
          (0.5 + 1 / 1280)
      ) < 1e-8
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'REDO' })
  );

  await page.getByRole('button', { name: 'Reset media transform' }).click();
  const resetCanvas = await page.locator('.comp-canvas').boundingBox();
  const initialMove = await page.getByRole('button', { name: 'Move media' }).boundingBox();
  const initialCenter = {
    x: initialMove.x + initialMove.width / 2,
    y: initialMove.y + initialMove.height / 2
  };
  const halfFitWidth =
    (180 * Math.min(resetCanvas.width / 180, resetCanvas.height / 320)) / (2 * resetCanvas.width);
  const snappedCenterX = halfFitWidth + 3 / resetCanvas.width;
  await page.mouse.move(initialCenter.x, initialCenter.y);
  await page.mouse.down();
  await page.mouse.move(
    initialCenter.x + (snappedCenterX - 0.5) * resetCanvas.width,
    initialCenter.y,
    { steps: 6 }
  );
  await waitForResolvedFunction(page, () => document.querySelector('.snap-guide'));
  assert.ok((await page.locator('.snap-guide').count()) >= 1);
  await page.mouse.up();
  await waitForResolvedFunction(
    page,
    async (x) =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x - x
      ) < 1e-8,
    halfFitWidth
  );

  const cancelStart = await page.getByRole('button', { name: 'Move media' }).boundingBox();
  const cancelPoint = {
    x: cancelStart.x + cancelStart.width / 2,
    y: cancelStart.y + cancelStart.height / 2
  };
  const beforeCancel = await page.evaluate(
    async () =>
      (await import('/src/state/document.svelte.ts')).doc.clips.find(
        (clip) => clip.id === 'back-clip'
      ).transform.x
  );
  await page.mouse.move(cancelPoint.x, cancelPoint.y);
  await page.mouse.down();
  await page.mouse.move(cancelPoint.x + 20, cancelPoint.y + 10, { steps: 3 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await waitForResolvedFunction(
    page,
    () =>
      document.querySelector('.transform-overlay')?.getAttribute('data-gesture-active') === 'false'
  );
  assert.equal(
    await page.evaluate(
      async () =>
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x
    ),
    beforeCancel
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'UNDO' })
  );
  await waitForResolvedFunction(
    page,
    async () =>
      (await import('/src/state/document.svelte.ts')).doc.clips.find(
        (clip) => clip.id === 'back-clip'
      ).transform.x === 0.5
  );
  await page.evaluate(async () =>
    (await import('/src/state/document.svelte.ts')).dispatch({ type: 'REDO' })
  );
  await waitForResolvedFunction(
    page,
    async (expected) =>
      Math.abs(
        (await import('/src/state/document.svelte.ts')).doc.clips.find(
          (clip) => clip.id === 'back-clip'
        ).transform.x - expected
      ) < 1e-8,
    beforeCancel
  );

  const corners = page.getByRole('button', { name: 'Scale media' });
  const cornerBox = await corners.first().boundingBox();
  const cornerPoint = {
    x: cornerBox.x + cornerBox.width / 2,
    y: cornerBox.y + cornerBox.height / 2
  };
  await page.mouse.move(cornerPoint.x, cornerPoint.y);
  const cornerCursor = await corners.first().evaluate((node) => getComputedStyle(node).cursor);
  assert.ok(['nwse-resize', 'nesw-resize'].includes(cornerCursor), cornerCursor);
  const side = page.getByRole('button', { name: 'Scale width' });
  const sideBox = await side.last().boundingBox();
  await page.mouse.move(sideBox.x + sideBox.width / 2, sideBox.y + sideBox.height / 2);
  assert.equal(await side.last().evaluate((node) => getComputedStyle(node).cursor), 'ew-resize');
  const verticalSide = page.getByRole('button', { name: 'Scale height' });
  const verticalSideBox = await verticalSide.first().boundingBox();
  await page.mouse.move(
    verticalSideBox.x + verticalSideBox.width / 2,
    verticalSideBox.y + verticalSideBox.height / 2
  );
  assert.equal(
    await verticalSide.first().evaluate((node) => getComputedStyle(node).cursor),
    'ns-resize'
  );
  await page.mouse.move(sideBox.x + sideBox.width / 2, sideBox.y + sideBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(sideBox.x + sideBox.width / 2 + 18, sideBox.y + sideBox.height / 2, {
    steps: 4
  });
  await page.mouse.up();
  await waitForResolvedFunction(page, async () => {
    const transform = (await import('/src/state/document.svelte.ts')).doc.clips.find(
      (clip) => clip.id === 'back-clip'
    ).transform;
    return transform.scaleX > 1.05 && transform.scaleY === 1;
  });

  for (const angle of [0, 37]) {
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1]
    ]) {
      await page.evaluate(async (rotation) => {
        const { dispatch } = await import('/src/state/document.svelte.ts');
        dispatch({ type: 'BEGIN_TRANSFORM', clipId: 'back-clip' });
        dispatch({
          type: 'SET_TRANSFORM',
          clipId: 'back-clip',
          transform: {
            x: 0.5,
            y: 0.5,
            scaleX: 1,
            scaleY: 1,
            rotation,
            flipX: false,
            flipY: false
          }
        });
        dispatch({ type: 'COMMIT_TRANSFORM' });
      }, angle);
      await waitForResolvedFunction(
        page,
        async (rotation) =>
          (await import('/src/state/document.svelte.ts')).doc.clips.find(
            (clip) => clip.id === 'back-clip'
          ).transform.rotation === rotation,
        angle
      );
      const start = await page.locator('.transform-hitbox').evaluate(
        (node, point) => {
          const box = node.getBBox();
          const local = new DOMPoint(box.width * point[0] * 0.25, box.height * point[1] * 0.25);
          const screen = local.matrixTransform(node.getScreenCTM());
          return { x: screen.x, y: screen.y };
        },
        [sx, sy]
      );
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x + 20, start.y + 10, { steps: 3 });
      await page.mouse.up();
      const frame = await page.locator('.comp-canvas').boundingBox();
      await waitForResolvedFunction(
        page,
        async ({ x, y }) => {
          const transform = (await import('/src/state/document.svelte.ts')).doc.clips.find(
            (clip) => clip.id === 'back-clip'
          ).transform;
          return Math.abs(transform.x - x) < 1e-8 && Math.abs(transform.y - y) < 1e-8;
        },
        { x: 0.5 + 20 / frame.width, y: 0.5 + 10 / frame.height }
      );
    }
  }
  assert.equal(
    await page
      .getByRole('button', { name: 'Scale width' })
      .first()
      .evaluate((node) => getComputedStyle(node).cursor),
    'nwse-resize'
  );
  assert.equal(
    await page
      .getByRole('button', { name: 'Scale height' })
      .first()
      .evaluate((node) => getComputedStyle(node).cursor),
    'nesw-resize'
  );

  // A selected rear hitbox must still select the frontmost overlapping clip.
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    for (const clipId of ['front-clip', 'back-clip']) {
      dispatch({ type: 'BEGIN_TRANSFORM', clipId });
      dispatch({
        type: 'SET_TRANSFORM',
        clipId,
        transform: {
          x: 0.5,
          y: 0.5,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          flipX: false,
          flipY: false
        }
      });
      dispatch({ type: 'COMMIT_TRANSFORM' });
    }
    dispatch({ type: 'SELECT', id: 'back-clip' });
  });
  const overlapCanvas = await page.locator('.comp-canvas').boundingBox();
  await page.mouse.click(
    overlapCanvas.x + overlapCanvas.width / 2,
    overlapCanvas.y + overlapCanvas.height / 2
  );
  await waitForResolvedFunction(
    page,
    async () => (await import('/src/state/document.svelte.ts')).doc.selectedClipId === 'front-clip'
  );

  // Undo must cancel the pointer draft before undoing the previous committed edit.
  await page.evaluate(async () => {
    document.activeElement?.blur();
    const { dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'BEGIN_TRANSFORM', clipId: 'front-clip' });
    dispatch({
      type: 'SET_TRANSFORM',
      clipId: 'front-clip',
      transform: {
        x: 0.6,
        y: 0.5,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        flipX: false,
        flipY: false
      }
    });
    dispatch({ type: 'COMMIT_TRANSFORM' });
  });
  await waitForResolvedFunction(page, () => {
    const box = document.querySelector('.transform-outline').getBoundingClientRect();
    const canvas = document.querySelector('.comp-canvas').getBoundingClientRect();
    return Math.abs(box.x + box.width / 2 - (canvas.x + canvas.width * 0.6)) < 1;
  });
  const dragX = overlapCanvas.x + overlapCanvas.width * 0.6;
  const dragY = overlapCanvas.y + overlapCanvas.height / 2;
  await page.mouse.move(dragX, dragY);
  await page.mouse.down();
  await page.mouse.move(dragX + 30, dragY + 10, { steps: 4 });
  await page.keyboard.press('Control+z');
  await page.mouse.up();
  await waitForResolvedFunction(page, async () => {
    const { doc } = await import('/src/state/document.svelte.ts');
    return doc.clips.find((clip) => clip.id === 'front-clip').transform.x === 0.5;
  });
  assert.equal(await overlay.getAttribute('data-gesture-active'), 'false');
  // Resize the front clip's right edge onto the project edge.
  await page.evaluate(async () => {
    const { dispatch } = await import('/src/state/document.svelte.ts');
    dispatch({ type: 'BEGIN_TRANSFORM', clipId: 'front-clip' });
    dispatch({
      type: 'SET_TRANSFORM',
      clipId: 'front-clip',
      transform: {
        x: 0.5,
        y: 0.5,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        flipX: false,
        flipY: false
      }
    });
    dispatch({ type: 'COMMIT_TRANSFORM' });
  });
  const scaleEdge = page.getByRole('button', { name: 'Scale width', exact: true }).last();
  const scaleEdgeBounds = await scaleEdge.boundingBox();
  const rulerCanvas = await page.locator('.comp-canvas').boundingBox();
  await page.mouse.move(
    scaleEdgeBounds.x + scaleEdgeBounds.width / 2,
    scaleEdgeBounds.y + scaleEdgeBounds.height / 2
  );
  await page.mouse.down();
  await page.mouse.move(
    rulerCanvas.x + rulerCanvas.width - 3,
    scaleEdgeBounds.y + scaleEdgeBounds.height / 2,
    { steps: 6 }
  );
  await waitForResolvedFunction(page, () => document.querySelector('.snap-guide'));
  await page.mouse.up();
  await waitForResolvedFunction(page, () => {
    const outline = document.querySelector('.transform-outline').getBoundingClientRect();
    const canvas = document.querySelector('.comp-canvas').getBoundingClientRect();
    return Math.abs(outline.right - canvas.right) < 0.5;
  });
  const rulers = await page.evaluate(() => {
    const canvas = document.querySelector('.comp-canvas').getBoundingClientRect();
    const horizontal = document.querySelector('.preview-ruler.horizontal').getBoundingClientRect();
    const vertical = document.querySelector('.preview-ruler.vertical').getBoundingClientRect();
    return {
      x: horizontal.left - canvas.left,
      y: vertical.top - canvas.top,
      width: horizontal.width - canvas.width,
      height: vertical.height - canvas.height
    };
  });
  for (const difference of Object.values(rulers))
    assert.ok(Math.abs(difference) < 0.75, JSON.stringify(rulers));
  assert.equal(
    await page.getByRole('img', { name: 'Horizontal canvas ruler in pixels' }).count(),
    1
  );
  assert.equal(await page.getByRole('img', { name: 'Vertical canvas ruler in pixels' }).count(), 1);
  await waitForResolvedFunction(
    page,
    () =>
      document.querySelector('.transform-overlay').getAttribute('data-gesture-active') === 'false'
  );
  await page.screenshot({ path: '/tmp/splice-preview-rulers.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await waitForResolvedFunction(page, () => {
    const canvas = document.querySelector('.comp-canvas').getBoundingClientRect();
    const horizontal = document.querySelector('.preview-ruler.horizontal').getBoundingClientRect();
    const vertical = document.querySelector('.preview-ruler.vertical').getBoundingClientRect();
    return (
      canvas.width > 0 &&
      canvas.width < 390 &&
      Math.abs(horizontal.left - canvas.left) < 0.75 &&
      Math.abs(horizontal.width - canvas.width) < 0.75 &&
      Math.abs(vertical.top - canvas.top) < 0.75 &&
      Math.abs(vertical.height - canvas.height) < 0.75
    );
  });
  await page.screenshot({ path: '/tmp/splice-preview-rulers-mobile.png' });

  assert.deepEqual(errors, []);
  console.log(
    `✓ aligned SVG bounds, frontmost media hit-test, numeric/linked scales, presets, rotation, pixel nudging, move gesture and hover cursors ${JSON.stringify(aligned)}`
  );
} finally {
  await closeCheckHarness(server, browser);
}
