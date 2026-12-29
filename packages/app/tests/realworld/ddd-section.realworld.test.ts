/**
 * THE CONTEXT SECTION IN THE SHIPPED APP, over a real daemon, at 390 and 1280: the plugin starts off, so a task's page looks as it always did and
 * the daemon does not serve its route; the owner switches it on in Settings, Plugins; and a task with a mark then shows the section, while a
 * task with none still shows nothing and takes no room.
 *
 * What this cannot see is the request itself: a page talks to its daemon through a sealed session, so no URL is visible from outside. "No request
 * while off" is proved by the unit row (the layout places no panel, so nothing is asked) and, here, by the daemon not serving the route and by no
 * slot, no section and no moved box on the page. The task, the mark and the contexts are invented (a made-up shop).
 * Off unless `FY_DDD_WALK=1` (it pairs a browser per case). Loopback only.
 *
 *   FY_DDD_WALK=1 [FY_DDD_WALK_OUT=<folder>] bun test --config=bunfig.realworld.toml --timeout 3000000 packages/app/tests/realworld/ddd-section.realworld.test.ts
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { realDaemonRegistry } from '../../../../scripts/test/two-release/real-release.ts';
import { sharedChromium } from '../support/browser/index.ts';
import { buildSite, serveSite } from './bad-network/site.ts';
import { type Computer, VIEWPORTS, type Vp, boot, pair, sleep } from './dead-computer/rig.ts';

setDefaultTimeout(10 * 60_000);

const on = process.env.FY_DDD_WALK === '1';

const MARK = {
  format: 1,
  contexts: [
    {
      name: 'Orders',
      desc: 'What a customer asked for, from the basket to the delivery day.',
      folders: ['services/orders', 'web/checkout'],
      uses: [{ context: 'Stock', for: 'the free amount of a thing', through: 'services/stock/api' }],
    },
  ],
  crossings: [{ context: 'Stock', why: 'needs the free amount' }],
};

/** A task made as the owner at the machine; its id. */
const makeTask = async (computer: Computer, title: string): Promise<string> => {
  const made = await computer.admin('POST', '/v1/board/tasks', {
    kind: 'feature',
    title,
    ask: { text: `${title}, please`, source: 'owner' },
  });
  if (made.status < 200 || made.status > 299)
    throw new Error(`making a task answered ${made.status}: ${made.text.slice(0, 200)}`);
  const body = JSON.parse(made.text) as { task?: { id: string }; card?: { id: string } };
  const id = (body.task ?? body.card)?.id ?? '';
  expect(id).toMatch(/^[A-Z][0-9]+$/u);
  return id;
};

/** What the head of the task's page occupies: the whole content box, and where its Ask part stands. */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
    return {
      content: Math.round(box('.fy-board-detail__content')?.height ?? -1),
      ask: Math.round(box('[data-section="ask"]')?.top ?? -1),
    };
  });

describe.skipIf(!on)('the context section in the shipped app', () => {
  const out = process.env.FY_DDD_WALK_OUT ?? join(tmpdir(), `ddd-walk-${process.pid}`);
  mkdirSync(out, { recursive: true });
  for (const vp of ['390', '1280'] as Vp[])
    test(`at ${vp}: off shows nothing and asks nothing, on shows the mark of a task and nothing for one with none`, async () => {
      const registry = await realDaemonRegistry();
      const built = await buildSite('off');
      const site = serveSite(built.files);
      const siteOrigin = `http://127.0.0.1:${site.port}`;
      const computer = await boot({ name: 'Maple', version: '5.0.0', registry });
      const browser = await sharedChromium();
      const context = await browser.newContext({ ...VIEWPORTS[vp], serviceWorkers: 'allow' });
      try {
        const setup = await context.newPage();
        await pair(siteOrigin, setup, computer, out);
        await setup.close();
        const marked = await makeTask(computer, 'Let a customer change the delivery day');
        const plain = await makeTask(computer, 'Tidy the stockroom shelves');
        // The mark is a small file of the daemon's own state: as a ferret's `fy ddd set` would leave it (docs/ddd.md).
        await mkdir(join(computer.daemon.home, 'state', 'ddd', 'marks'), { recursive: true });
        await Bun.write(join(computer.daemon.home, 'state', 'ddd', 'marks', `${marked}.json`), JSON.stringify(MARK));

        const page = await context.newPage();
        await page.goto(`${siteOrigin}/app/`);
        await page
          .getByRole('button', { name: 'Skip for now' })
          .click({ timeout: 60_000 })
          .catch(() => undefined);
        const open = async (task: string): Promise<void> => {
          await page.goto(`${siteOrigin}/d/${computer.id}/task/${task}`);
          await page.waitForSelector('[data-section="ask"]', { timeout: 60_000 });
          await sleep(2500);
        };

        // 1. OFF: the page as it was, and the machine does not serve the route.
        await open(marked);
        const offMarked = await boxes(page);
        expect(await page.$('[data-ddd]'), 'no section while the plugin is off').toBeNull();
        expect(await page.$('[data-panel^="ddd."]'), 'no panel of the plugin is placed while it is off').toBeNull();
        expect(
          (await computer.admin('GET', `/v1/ddd/marks/${marked}`)).status,
          'the route is not served while off',
        ).not.toBe(200);
        await page.screenshot({ path: join(out, `ddd-off-${vp}.png`) });
        await open(plain);
        const offPlain = await boxes(page);

        // 2. SWITCHED ON in Settings, Plugins, as the owner does.
        await page.goto(`${siteOrigin}/d/${computer.id}/settings/kernel/plugins`);
        await page.getByRole('switch').first().waitFor({ timeout: 60_000 });
        const row = page.getByRole('switch', { name: /^DDD/u });
        await row.click({ timeout: 30_000 });
        // A plugin put on may wait for the owner's yes at the machine: say it, as the owner does.
        const deadline = performance.now() + 60_000;
        while (performance.now() < deadline && (await row.getAttribute('aria-checked')) !== 'true') {
          const status = await computer.admin('GET', '/v1/config/status');
          const pending = (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
          for (const held of pending.filter(item => /plugins/u.test(item.path)))
            await computer.admin('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
          await sleep(1000);
        }
        expect(await row.getAttribute('aria-checked'), 'the plugin is on').toBe('true');
        await sleep(1500);

        // 3. ON: a task with a mark shows the section.
        await open(marked);
        await page.waitForSelector('[data-ddd]', { timeout: 60_000 });
        const section = page.locator('[data-ddd]');
        const text = (await section.innerText()).replace(/\s+/gu, ' ');
        expect(text).toContain('Orders');
        expect(text).toContain('What a customer asked for');
        expect(text).toContain('What belongs to it: services/orders, web/checkout');
        expect(text).toContain('Crosses into Stock: needs the free amount');
        expect(await page.locator('.kt-badge', { hasText: 'Orders' }).getAttribute('title')).toBe(
          'Stands in the bounded context Orders',
        );
        expect(await section.locator('button, a, input').count(), 'no control: a change is said in words').toBe(0);
        const crossing = await section
          .locator('li[data-crossing]')
          .evaluate(node => Number(getComputedStyle(node).fontWeight));
        const ordinary = await section
          .locator('li:not([data-crossing])')
          .first()
          .evaluate(node => Number(getComputedStyle(node).fontWeight));
        expect(crossing).toBeGreaterThan(ordinary);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.screenshot({ path: join(out, `ddd-on-marked-${vp}.png`) });
        expect((await boxes(page)).content, 'the section adds to the page').toBeGreaterThan(offMarked.content);

        // 4. ON, no mark: nothing is drawn and the page keeps its measure.
        await open(plain);
        expect(await page.$('[data-ddd]'), 'a task with no mark shows no section').toBeNull();
        expect(await page.textContent('body')).not.toMatch(/Bounded context/u);
        expect(await boxes(page), 'a task with no mark looks as it did while the plugin was off').toEqual(offPlain);
        await page.screenshot({ path: join(out, `ddd-on-plain-${vp}.png`) });
      } finally {
        await context.close().catch(() => undefined);
        computer.shaper.stop();
        await computer.daemon.stop().catch(() => undefined);
        site.stop();
      }
    });
});
