// Opt-in research harness; does not change the application's export behavior.
// Usage: node scripts/research-export.mjs [results.json]
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { createCheckServer, listenCheckServer, closeCheckHarness } from './check-harness.mjs';

const outputPath = path.resolve(process.argv[2] ?? '/tmp/splice-export-experiments.json');
const results = {
  date: new Date().toISOString(),
  limitations: [
    'Synthetic short clips; timings are local observations, not production speedup guarantees.',
    'JS heap readings exclude native codec/GPU allocations and are not peak process memory.',
    'No large allocations or disk-filling tests; quota failures are injected.',
    'Headless lifecycle tests do not establish mobile or OS sleep behavior.'
  ],
  browsers: []
};
const server = await createCheckServer();
let browser;
try {
  await listenCheckServer(server);
  for (const [name, browserType] of Object.entries({ chromium, firefox, webkit })) {
    const record = { name, experiments: [] };
    results.browsers.push(record);
    try {
      const executablePath =
        name === 'chromium' ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH : undefined;
      browser = await browserType.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {})
      });
      record.version = browser.version();
    } catch (error) {
      record.unavailable = String(error);
      continue;
    }
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(30_000);
      page.on('console', (message) => {
        if (message.type() === 'error') console.error(`[browser ${name}] ${message.text()}`);
      });
      await page.goto(server.resolvedUrls.local[0]);
      await page.evaluate(async () => {
        window.research = await import('/scripts/research-export-browser.mjs');
      });
      record.environment = await page.evaluate(() => window.research.environment());
      const steps = [
        'codecProbes',
        'destinations',
        'routing',
        'throughput',
        'pipelineStrategyBenchmark',
        'mp4PipelineBenchmark',
        'workerComparison',
        'backpressure',
        'softwareAndCancellation'
      ];
      for (const step of steps) {
        console.log(`${name}: ${step}`);
        try {
          const value = await page.evaluate((method) => window.research[method](), step);
          record.experiments.push({ name: step, value });
        } catch (error) {
          record.experiments.push({ name: step, error: String(error) });
        }
        await fs.writeFile(outputPath, JSON.stringify(results, null, 2) + '\n');
      }
      // A second visible page lets us observe document visibility without promising OS background behavior.
      const other = await browser.newPage();
      await other.goto('about:blank');
      await other.bringToFront();
      record.headlessVisibility = await page.evaluate(() => document.visibilityState);
      await other.close();
      if (name === 'chromium') {
        const cdp = await page.context().newCDPSession(page);
        try {
          await page.evaluate(() => {
            window.lifecycleTask = window.research.lifecycleProbe();
          });
          await new Promise((resolve) => setTimeout(resolve, 100));
          await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
          await new Promise((resolve) => setTimeout(resolve, 500));
          await cdp.send('Page.setWebLifecycleState', { state: 'active' });
          record.forcedFreeze = await page.evaluate(() => window.lifecycleTask);
          record.forcedFreeze.requestedFreezeMs = 500;
          record.forcedFreeze.observedFreezeEvent = record.forcedFreeze.events.some(
            (event) => event.type === 'freeze'
          );
          record.forcedFreeze.conclusion = record.forcedFreeze.observedFreezeEvent
            ? 'Observed forced freeze/resume only; not an OS/background survival guarantee.'
            : 'Inconclusive: protocol command accepted but no freeze event observed.';
        } catch (error) {
          record.forcedFreeze = { error: String(error) };
        } finally {
          await cdp.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
          await cdp.detach();
        }
      }
      await page.close();
    } finally {
      await browser.close();
      browser = null;
    }
  }
} finally {
  await closeCheckHarness(server, browser);
  await fs.writeFile(outputPath, JSON.stringify(results, null, 2) + '\n');
}
console.log(`Results: ${outputPath}`);
const tested = results.browsers.filter((x) => !x.unavailable);
const failures = tested.flatMap((x) =>
  x.experiments.filter((step) => step.error || step.value?.error || step.value?.cleanupError)
);
if (!tested.length || failures.length) process.exitCode = 1;
for (const browserResult of results.browsers) {
  console.log(
    JSON.stringify({
      browser: browserResult.name,
      unavailable: browserResult.unavailable?.split('\n').slice(0, 3).join('\n'),
      steps: browserResult.experiments.map((x) => ({ name: x.name, error: x.error }))
    })
  );
}
