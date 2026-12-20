import { expect, test } from 'bun:test';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { resolve } from 'node:path';

test('20,000 loaded rows sustain 50 updates per second below 8 ms p95 in Chrome', async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, '../fixtures/conversation-update.ts')],
    target: 'browser',
    minify: true,
  });
  if (!build.success) throw new Error(build.logs.join('\n'));
  const browser = await sharedChromium();
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ type: 'module', content: await build.outputs[0]!.text() });
    await page.waitForFunction(() => 'measureConversationUpdates' in globalThis);
    const measurement = await page.evaluate(async () => {
      const measure = (
        globalThis as unknown as {
          measureConversationUpdates: () => Promise<{
            p95: number;
            finalRows: number;
            finalEntries: number;
          }>;
        }
      ).measureConversationUpdates;
      return await measure();
    });
    console.log('CHAT-SWITCH Chrome', browser.version(), JSON.stringify(measurement));
    expect(measurement.finalRows).toBe(20_150);
    expect(measurement.finalEntries).toBe(20_150);
    expect(measurement.p95).toBeLessThan(8);
  } finally {
    await page.close();
  }
}, 120_000);
