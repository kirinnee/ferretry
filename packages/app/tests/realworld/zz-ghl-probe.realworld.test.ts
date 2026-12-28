import { it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(180_000);
const scene = visualScene({ entry: new URL('../integration/fixtures/d7-scene.tsx', import.meta.url).pathname, shots: 'GITHUB_LINKS' });
it('probe', () =>
  scene.open({ width: 1280, scheme: 'dark' }, async (page, run) => {
    page.on('console', message => console.log('PROBE console', message.type(), message.text().slice(0, 300)));
    await run.goto('/d/ws/ferrets/zoe/chat?github=1&theme=watercolour-dark&style=paint&mode=dark');
    await page.waitForSelector('a[data-own-page]', { timeout: 30_000 });
    await settled(page, { within: 30_000 }).catch(() => undefined);
    await page.locator('a[data-own-page][href="https://github.com/octo-fake/garden/pull/42"]').first().click();
    await page.waitForSelector('[data-pull-header]', { timeout: 20_000 });
    await page.waitForTimeout(3_000);
    console.log('PROBE body links', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[data-pull-page] a')].map(a => [a.getAttribute('href'), a.hasAttribute('data-own-page')]).slice(0, 8))));
    console.log('PROBE tabs', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[data-pull-tab]')].map(b => [b.getAttribute('data-pull-tab'), b.textContent, (b as HTMLElement).offsetWidth]))));
    await page.locator('[data-pull-tab="ci"]').first().click();
    await page.waitForTimeout(4_000);
    console.log('PROBE ci', String(await page.evaluate(() => document.querySelector('[data-pull-ci-tab]')?.outerHTML ?? 'NO CI TAB')).slice(0, 2500));
    console.log('PROBE page', String(await page.evaluate(() => (document.querySelector('[data-pull-page]') as HTMLElement | null)?.innerText ?? 'none')).slice(0, 800));
    console.log('PROBE errors', JSON.stringify(run.errors));
  }));
