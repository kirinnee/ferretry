/** A throwaway look: the bar on top with a long login name, on a phone and on a wide window. Made-up names. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { askWords } from '../../../plugins/logins/daemon/lib/health/ask-ahead-plan.ts';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
const shots = process.env.ZZ_SHOTS ?? '/tmp/zz-login-bar';
let world: World;
const pages: Page[] = [];
const paired = async (width: number): Promise<void> => {
  const target = await world.pairTarget();
  const { page } = await world.phone();
  await page.setViewportSize({ width, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page.waitForFunction(() => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null, null, { timeout: 90_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }).catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  pages.push(page);
};
beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 41, relay: true, talk: true, board: false });
  await paired(390);
  await paired(1280);
});
afterAll(async () => { await world?.stop().catch(() => undefined); });

const item = (label: string, minutes: number) => ({ group: 'agent' as const, key: `agent:${label}`, loginId: label, label, expiresAt: Date.now() + minutes * 60_000 });
for (const [name, items] of [
  ['one', [item('maple-garden-shop-main-account', 20)]],
  ['three', [item('maple-garden-shop-main-account', 15), item('b', 20), item('c', 25)]],
] as const)
  test(`the bar: ${name}`, async () => {
    const words = askWords(items, 'Thu, Dec 31, 5:31 PM PST');
    console.log(`TITLE ${name}: ${words.title} (${String(words.title.length)})`);
    const ref = await (world.raiseAs as NonNullable<World['raiseAs']>)('logins', { request: true, title: words.title, premise: words.premise, context: '- maple-garden-shop-main-account: ends about Thu, Dec 31, 5:31 PM PST.\n\nOpen Settings › Logins.', expiresAt: items[0]?.expiresAt } as never, `zz-${name}`, `zz-${name}`);
    console.log(`RAISED ${name} ${ref}`);
    for (const page of pages) {
      const later = page.locator('[data-requests-later]');
      const bar = page.locator('[data-requests-bar]');
      await Promise.race([later.waitFor({ timeout: 60_000 }), bar.waitFor({ timeout: 60_000 })]);
      const width = String(page.viewportSize()?.width);
      if (await later.isVisible()) { await page.screenshot({ path: `${shots}/${name}-window-${width}.png` }); await later.click(); }
      await bar.waitFor({ timeout: 60_000 });
      await page.waitForTimeout(900);
      const box = await bar.evaluate(el => { const p = el.querySelector('p') as HTMLElement; const r = el.getBoundingClientRect(); return { words: p.textContent, cut: p.scrollWidth > p.clientWidth, side: document.documentElement.scrollWidth - document.documentElement.clientWidth, height: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), lines: Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)) }; });
      console.log(`BAR ${name} ${width}: ${JSON.stringify(box)}`);
      await page.screenshot({ path: `${shots}/${name}-bar-${width}.png` });
      expect(box.words).toContain("maple-garden");
    }
    const ended = await (world.raiseAs as NonNullable<World['raiseAs']>)('logins', { endRequest: ref } as never, `zz-end-${name}`, 'x');
    console.log(`ENDED ${name} ${ended}`);
    for (const page of pages) await page.locator('[data-requests-bar]').waitFor({ state: 'detached', timeout: 60_000 });
  });
