import { expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(120_000);
const host = visualScene({ entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname, shots: 'LOOK_PAGES' });
for (const width of [390, 1280])
  it('the line at ' + width, () => host.open({ width, scheme: 'light' }, async (page, run) => {
    await run.goto('/d/ws?theme=studio-light&style=studio');
    const line = page.locator('a.fy-quiet', { hasText: 'Ferrets have no memory limit' });
    await line.waitFor({ timeout: 60_000 });
    await settled(page, { within: 30_000 });
    await line.scrollIntoViewIfNeeded();
    await settled(page, { within: 30_000 });
    const box = await line.boundingBox();
    process.stdout.write('LINE ' + width + ' ' + JSON.stringify(box) + ' over ' + (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) + '\n');
    await run.shot(page, width + '-home');
    await line.click();
    await page.waitForSelector('[data-testid="limits-card"]', { timeout: 30_000 });
    await settled(page, { within: 30_000 });
    await run.shot(page, width + '-limits');
    expect(run.errors).toEqual([]);
  }));
