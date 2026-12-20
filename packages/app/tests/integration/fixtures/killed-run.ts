/** A browser test that never ends: `killed-run.test.ts` runs it as a bare `bun test` and kills it. Not collected by name. */
import { test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { sharedChromium } from '../../support/browser/chromium.ts';

test('opens a page and waits to be killed', async () => {
  const page = await (await sharedChromium()).newPage();
  await page.setContent('<p>open</p>');
  writeFileSync(process.env.FY_TEST_READY_FILE ?? '', 'open');
  await Bun.sleep(300_000);
}, 310_000);
