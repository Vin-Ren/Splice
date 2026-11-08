import { chromium } from 'playwright';
import { createServer } from 'vite';

const writeLog = console.log.bind(console);
let previousLogAt = performance.now();
console.log = (...args) => {
  const now = performance.now();
  writeLog(`[+${((now - previousLogAt) / 1000).toFixed(2)}s]`, ...args);
  previousLogAt = now;
};

export function createCheckServer() {
  return createServer({
    server: { host: '127.0.0.1', port: 0 },
    optimizeDeps: {
      include: [
        'mediabunny',
        '@soundtouchjs/core',
        '@lucide/svelte/icons/minus',
        '@lucide/svelte/icons/plus'
      ]
    }
  });
}

export async function listenCheckServer(server) {
  const started = performance.now();
  await server.listen();
  console.log(`setup: Vite server ready in ${((performance.now() - started) / 1000).toFixed(2)}s`);
  return server;
}

export function launchCheckBrowser(browserType = chromium) {
  const isChromium = browserType === chromium;
  const executablePath = isChromium ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH : undefined;
  const started = performance.now();
  return browserType
    .launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
    .then((browser) => {
      console.log(
        `setup: ${isChromium ? 'Chromium' : 'Firefox'} launched in ${((performance.now() - started) / 1000).toFixed(2)}s`
      );
      return browser;
    });
}

// Playwright's browser.newPage creates a fresh isolated context for each suite.
export function createIsolatedPage(browser, options) {
  const started = performance.now();
  return browser.newPage(options).then((page) => {
    console.log(
      `setup: isolated page ready in ${((performance.now() - started) / 1000).toFixed(2)}s`
    );
    return page;
  });
}

export async function createDeterministicImageFixture(page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D is unavailable in the browser');
    context.fillStyle = '#38bdf8';
    context.fillRect(0, 0, 2, 2);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (image) => (image ? resolve(image) : reject(new Error('PNG generation failed'))),
        'image/png'
      );
    });
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  return { name: 'smoke.png', mimeType: 'image/png', buffer: Buffer.from(bytes) };
}

export async function closeCheckHarness(server, browser) {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}

// Exercise the shared select through its public keyboard/pointer UI.
export async function selectSetting(root, label, value) {
  await root.getByRole('combobox', { name: label, exact: true }).click();
  await root.locator(`[role="option"][data-value=${JSON.stringify(String(value))}]`).click();
}

/** Poll resolved predicate values, including asynchronous module/state reads. */
export async function waitForResolvedFunction(page, predicate, arg, options = {}) {
  const timeout = options.timeout ?? 15000;
  const deadline = Date.now() + timeout;
  while (true) {
    const value = await page.evaluate(predicate, arg);
    if (value) return value;
    if (Date.now() >= deadline)
      throw new Error(`Predicate did not become true within ${timeout}ms: ${predicate}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
