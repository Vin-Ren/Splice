import assert from 'node:assert/strict';
import {
  createCheckServer,
  listenCheckServer,
  launchCheckBrowser,
  closeCheckHarness
} from './check-harness.mjs';

// A small browser spike for the graphics milestone. It checks the browser APIs
// the planned compositor depends on, without introducing graphics into the app.
const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  browser = await launchCheckBrowser();
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  const result = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(320, 180);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');

    // Exercise the same basic content operations needed by editable text and
    // generated shapes, including the media transform matrix contract.
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(0, 0, 320, 180);
    ctx.save();
    ctx.translate(160, 90);
    ctx.rotate(Math.PI / 12);
    ctx.scale(0.75, 0.75);
    ctx.fillStyle = '#f97316';
    ctx.fillRect(-60, -32, 120, 64);
    ctx.font = '24px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('Splice', 0, 0);
    ctx.restore();

    const metrics = ctx.measureText('Splice');
    const textBitmap = await createImageBitmap(canvas);
    const composed = new OffscreenCanvas(320, 180);
    const out = composed.getContext('2d');
    out.fillStyle = '#16a34a';
    out.fillRect(0, 0, 320, 180); // video/background layer
    out.drawImage(textBitmap, 0, 0); // generated graphic in the middle
    out.fillStyle = '#dc2626';
    out.fillRect(145, 75, 30, 30); // foreground media covers the graphic
    textBitmap.close();
    const blob = await composed.convertToBlob({ type: 'image/png' });
    const pixels = out.getImageData(0, 0, 320, 180).data;
    const pixel = (x, y) => Array.from(pixels.slice((y * 320 + x) * 4, (y * 320 + x) * 4 + 3));
    return {
      textWidth: metrics.width,
      fontReady: document.fonts.check('24px sans-serif'),
      bitmapTransfer: blob.size > 100,
      center: pixel(160, 90),
      outside: pixel(8, 8)
    };
  });

  assert.ok(result.textWidth > 0, 'Canvas text metrics should be available');
  assert.ok(result.fontReady, 'fallback font should be ready before rendering');
  assert.ok(result.bitmapTransfer, 'generated layers should encode for export');
  assert.deepEqual(result.center, [220, 38, 38], 'front layer should composite over graphic');
  assert.deepEqual(result.outside, [37, 99, 235], 'background layer should remain visible');
  console.log('graphics feasibility pass', JSON.stringify(result));
} finally {
  await closeCheckHarness(server, browser);
}
