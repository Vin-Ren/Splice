import assert from 'node:assert/strict';
import {
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  closeCheckHarness
} from './check-harness.mjs';

const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${server.resolvedUrls.local[0]}graphics-prototype.html`);
  await page.locator('#preview').waitFor();

  const textRow = page.locator('#text-row .clip');
  await textRow.click();
  await page.locator('#text-value').fill('Prototype title');
  await page.locator('#text-value').press('Tab');
  assert.equal(
    await page
      .locator('#text-row')
      .innerText()
      .then((text) => text.includes('Prototype title')),
    true
  );

  await page.locator('#x-value').fill('400');
  await page.locator('#x-value').press('Tab');
  assert.equal(await page.locator('#x-value').inputValue(), '400');
  await page.locator('#undo').click();
  assert.equal(await page.locator('#x-value').inputValue(), '335');
  await page.locator('#redo').click();
  assert.equal(await page.locator('#x-value').inputValue(), '400');

  await page.locator('#add-shape').click();
  assert.equal(await page.locator('#shape-row .clip').count(), 1);

  const dialogPromise = page.waitForEvent('dialog');
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#export').click();
  const [download, dialog] = await Promise.all([downloadPromise, dialogPromise]);
  const exportMessage = dialog.message();
  await dialog.accept();
  assert.equal(download.suggestedFilename(), 'splice-graphics-prototype.png');
  assert.match(exportMessage, /pixel differences.*: 0/);
  console.log(
    'graphics prototype pass',
    JSON.stringify({
      textEditable: true,
      timelineSelection: true,
      undoRedo: true,
      shapeInsertion: true,
      exportPixelParity: exportMessage
    })
  );
} finally {
  await closeCheckHarness(server, browser);
}
