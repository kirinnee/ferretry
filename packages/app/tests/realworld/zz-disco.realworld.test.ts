import { describe, setDefaultTimeout, test } from 'bun:test';
import { startWorld } from './bad-network/world.ts';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(1_200_000);
const SHOTS = process.env.WALK_SHOTS ?? '';
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
describe('discovery', () => {
  test('look at the real pages', async () => {
    const world = await startWorld({ seed: 7, talk: true, board: false });
    const browser = await sharedChromium();
    for (const [name, width, height] of [['390', 390, 844], ['1280', 1280, 900]] as const) {
      const context = await browser.newContext({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
      const page = await context.newPage();
      const target = await world.pairTarget();
      await page.goto(target.url);
      await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
      await pageSettled(page);
      await page.getByRole('button', { name: 'Connect' }).click();
      const offer = page.locator('[data-first-passkey-offer]');
      await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
      if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
      const d = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
      console.log(`WALK|landed|${name}|${page.url()}`);
      for (const [key, path] of [['home', ''], ['insights', '/insights'], ['logins', '/settings/runtimes/logins'], ['runtimes', '/settings/runtimes/runtimes'], ['new', '/new']] as const) {
        await page.goto(`${d}${path}`);
        await sleep(5000);
        const info = await page.evaluate(() => {
          const txt = (document.body.innerText ?? '').replace(/\s+/g, ' ').slice(0, 900);
          const nav = [...document.querySelectorAll('nav a, nav button, [role=tab], aside a, aside button')].slice(0, 30).map(e => `${e.tagName}:${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}:${e.getAttribute('href') ?? ''}`).join(' ; ');
          const marks = [...document.querySelectorAll('[data-insights-body],[data-quota-card],[class*=together],[data-home],main')].slice(0, 12).map(e => `${e.tagName}.${(e.className?.toString() ?? '').slice(0, 60)}[${[...e.attributes].map(a => a.name).slice(0, 5).join(',')}]`).join(' ; ');
          return JSON.stringify({ url: location.pathname, txt, nav, marks });
        });
        console.log(`WALK|page|${name}|${key}|${info}`);
        await page.screenshot({ path: `${SHOTS}/${name}-${key}.jpg`, type: 'jpeg', quality: 70 });
      }
      if (name === '390') {
        await page.goto(d); await sleep(3000);
        const menu = page.locator('button[aria-label*="enu" i], button[aria-label*="rawer" i], button[aria-label*="idebar" i]').first();
        console.log(`WALK|menu|${await menu.count()}`);
        if (await menu.count()) { await menu.click(); await sleep(1000); await page.screenshot({ path: `${SHOTS}/${name}-drawer.jpg`, type: 'jpeg', quality: 70 }); console.log(`WALK|drawer|${await page.evaluate(() => (document.body.innerText ?? '').replace(/\s+/g, ' ').slice(0, 600))}`); }
      }
      await context.close();
    }
    await world.stop();
  });
});
