/**
 * WHEN ONLY THE WAY A PERSON CHOSE GETS NO ANSWER, THE COMPUTER IS NOT CALLED GONE, proved in a real Chromium over a real
 * daemon at 390 and 1280, light and dark. Two computers are made silent the same way (their daemons stop); one of them was
 * chosen to be reached over "Tunnel only" on this device, the other was not. The page must say what this device can say for the
 * first ("can't reach it over that way, it may be on, try another way", with "Back to Relay" first, before Remove) and what it
 * always said for the second. A press goes to Relay, says Trying, and when Relay gets no answer either the words are the old
 * ones and the press is not offered again. Pictures are kept for a person to look at.
 *
 * Off unless `FY_WAY_PROOF=1`. Loopback only; every name is invented.
 *
 *   FY_WAY_PROOF=1 FY_WAY_OUT=<folder> bun test --config=bunfig.realworld.toml --timeout 3000000 \
 *     packages/app/tests/realworld/dead-computer/way-shut.realworld.test.ts
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { sharedChromium } from '../../support/browser/index.ts';
import { buildSite, serveSite } from '../bad-network/site.ts';
import { type Computer, VIEWPORTS, type Vp, boot, breakIt, pair, sleep } from './rig.ts';

setDefaultTimeout(30 * 60_000);

const on = process.env.FY_WAY_PROOF === '1';
const PREFERENCE_KEY = 'fy-carrier-preference-v1';
const SHUT_WORDS = (name: string): string =>
  `This device can’t reach ${name} over “Tunnel only”. ${name} may be on: try another way.`;

const words = (page: Page, selector: string): Promise<string> =>
  page.$$eval(selector, nodes => nodes.map(node => (node.textContent ?? '').replace(/\s+/gu, ' ').trim()).join(' | '));

const until = async (page: Page, selector: string, capMs: number): Promise<boolean> => {
  const started = performance.now();
  while (performance.now() - started < capMs) {
    if (
      (await page
        .locator(selector)
        .count()
        .catch(() => 0)) > 0
    )
      return true;
    await sleep(250);
  }
  return false;
};

describe.skipIf(!on)('the way a person chose is not the computer', () => {
  const out = process.env.FY_WAY_OUT ?? join(tmpdir(), `way-shut-${process.pid}`);
  const vps = (process.env.FY_WAY_VPS ?? '390,1280').split(',') as Vp[];
  const schemes = (process.env.FY_WAY_SCHEMES ?? 'light,dark').split(',') as ('light' | 'dark')[];
  mkdirSync(out, { recursive: true });
  let registry: Awaited<ReturnType<typeof realDaemonRegistry>>;
  let built: Awaited<ReturnType<typeof buildSite>>;
  let site: ReturnType<typeof serveSite>;
  let siteOrigin = '';
  const started: Computer[] = [];

  const world = async () => {
    if (site === undefined) {
      registry = await realDaemonRegistry();
      built = await buildSite('off');
      site = serveSite(built.files);
      siteOrigin = `http://127.0.0.1:${site.port}`;
    }
  };
  const stopAll = async (): Promise<void> => {
    for (const computer of started.splice(0)) {
      computer.shaper.stop();
      await computer.daemon.stop().catch(() => undefined);
    }
  };

  const open = async (
    vp: Vp,
    scheme: 'light' | 'dark',
    computers: readonly Computer[],
    chosen: readonly Computer[],
  ): Promise<{ context: BrowserContext; page: Page }> => {
    const browser = await sharedChromium();
    const context: BrowserContext = await browser.newContext({
      ...VIEWPORTS[vp],
      colorScheme: scheme,
      serviceWorkers: 'allow',
    });
    const setup = await context.newPage();
    for (const computer of computers) await pair(siteOrigin, setup, computer, out);
    // This device's own choice: "Tunnel only" for the chosen ones, read by the app at its next start.
    await setup.evaluate(
      ([key, ids]) => localStorage.setItem(key, JSON.stringify(Object.fromEntries(ids.map(id => [id, 'tunnel'])))),
      [PREFERENCE_KEY, chosen.map(computer => computer.id)] as const,
    );
    await setup.close();
    return { context, page: await context.newPage() };
  };

  for (const vp of vps) {
    for (const scheme of schemes) {
      test(`a chosen way with no answer, over a page that kept what it drew (${vp}, ${scheme})`, async () => {
        await world();
        const maple = await boot({ name: 'Maple', version: '5.0.0', registry });
        started.push(maple);
        const { context, page } = await open(vp, scheme, [maple], [maple]);
        try {
          await page.goto(`${siteOrigin}/app/`);
          await sleep(4000);
          await breakIt('a', maple, registry);
          expect(await until(page, '[data-dead-bar], [data-machine-stop]', 30_000)).toBe(true);
          await sleep(1500);
          await page.screenshot({ path: join(out, `shut-${vp}-${scheme}.png`) });
          const said = await words(page, '[data-dead-bar] .fy-dead__line, [data-stop-since], [data-carrier-escape]');
          expect(said, said).toContain(SHUT_WORDS('Maple'));
          expect(said).not.toContain('has not answered');
          const buttons = await page.$$eval('[data-dead-ways] .fy-dead__row > *', nodes =>
            nodes.map(node => (node.textContent ?? '').trim()),
          );
          expect(buttons[0]).toBe('Back to Relay');
          expect(buttons.at(-1)).toBe('Remove this computer');
          // The plugin's own line stands down while the shell's says it: one press, once.
          expect(await page.locator('[data-carrier-escape-action]').count()).toBe(0);
          // THE PRESS: goes to Relay, says Trying and never the old words in between; then, with no answer from Relay either,
          // the words are the old ones and the press is gone.
          await page.getByRole('button', { name: 'Back to Relay' }).first().click();
          const seen: string[] = [];
          const deadline = performance.now() + 30_000;
          let settled = false;
          while (performance.now() < deadline && !settled) {
            const now = await words(page, '[data-dead-bar] .fy-dead__line, [data-stop-since]');
            seen.push(now);
            settled = now.includes('has not answered');
            await sleep(100);
          }
          await page.screenshot({ path: join(out, `after-press-${vp}-${scheme}.png`) });
          expect(settled, seen.slice(-5).join(' || ')).toBe(true);
          expect(seen.some(now => now.includes('Trying Relay…'))).toBe(true);
          // Never the old offer back, and never two presses of the same kind.
          const first = seen.findIndex(now => now.includes('Trying Relay…'));
          expect(seen.slice(first).some(now => now.includes('Tunnel only') && !now.includes('Trying'))).toBe(false);
          expect(await page.locator('[data-way-shut-act]').count()).toBe(0);
        } finally {
          await context.close().catch(() => undefined);
          await stopAll();
        }
      });

      test(`a computer that is really off is said as before (${vp}, ${scheme})`, async () => {
        await world();
        const maple = await boot({ name: 'Maple', version: '5.0.0', registry });
        started.push(maple);
        const { context, page } = await open(vp, scheme, [maple], []);
        try {
          await page.goto(`${siteOrigin}/app/`);
          await sleep(4000);
          await breakIt('a', maple, registry);
          expect(await until(page, '[data-dead-bar], [data-machine-stop]', 30_000)).toBe(true);
          await sleep(1500);
          await page.screenshot({ path: join(out, `off-${vp}-${scheme}.png`) });
          const said = await words(page, '[data-dead-bar] .fy-dead__line, [data-stop-since]');
          expect(said).toContain('Maple has not answered since');
          expect(said).not.toContain('Tunnel only');
          expect(await page.locator('[data-way-shut-act]').count()).toBe(0);
        } finally {
          await context.close().catch(() => undefined);
          await stopAll();
        }
      });

      test(`both computers side by side in Settings' list (${vp}, ${scheme})`, async () => {
        await world();
        const birch = await boot({ name: 'Birch', version: '5.0.0', registry });
        const maple = await boot({ name: 'Maple', version: '5.0.0', registry });
        started.push(birch, maple);
        const { context, page } = await open(vp, scheme, [birch, maple], [maple]);
        try {
          await breakIt('a', maple, registry);
          await breakIt('a', birch, registry);
          await page.goto(`${siteOrigin}/settings`);
          expect(await until(page, '[data-computers]', 20_000)).toBe(true);
          await sleep(9000);
          await page.screenshot({ path: join(out, `list-${vp}-${scheme}.png`) });
          const rows = await words(page, '[data-computer]');
          expect(rows).toContain('No answer over “Tunnel only”. It may be on.');
          expect(rows).toContain('Not answering since');
        } finally {
          await context.close().catch(() => undefined);
          await stopAll();
        }
      });
    }
  }

  test('clean-up', async () => {
    if (site !== undefined) {
      await site.stop();
      await rm(built.work, { recursive: true, force: true });
    }
  });
});
