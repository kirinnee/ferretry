/**
 * SETTINGS › MACHINES in a real browser, at a phone (390) and a desktop (1280), light and dark, over fake data
 * (`fixtures/machines-scene.tsx`): the list, the revoke ask, Add machine with its code, and the empty state. Each shows its
 * words, and none scrolls sideways. Set `FY_MACHINES_SHOTS_DIR` to keep `<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { cells, settled, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const visual = visualScene({ entry: 'fixtures/machines-scene.tsx', from: import.meta.dir, shots: 'MACHINES' });

const shotsDir = process.env.FY_MACHINES_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('Settings › Machines', () => {
  for (const viewport of cells(VIEWPORTS.flatMap(v => (['light', 'dark'] as const).map(scheme => ({ ...v, scheme })))))
    for (const scheme of (['light', 'dark'] as const).filter(item => item === viewport.scheme))
      it(`draws the list, the ask, the code and the empty state, and never scrolls sideways (${viewport.name}, ${scheme})`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: scheme,
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = visual.origin();
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const open = async (state: string): Promise<Page> => {
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${scheme}&state=${state}`);
          await tab.waitForSelector('[data-machines-tab]', { timeout: 15_000 });
          return tab;
        };
        const noSidewaysScroll = async (tab: Page): Promise<void> =>
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        const shot = async (tab: Page, state: string): Promise<void> => {
          await noSidewaysScroll(tab);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}-${state}.png`) });
        };
        try {
          const list = await open('list');
          expect(await list.locator('[data-machine-state="online"]').count()).toBe(2);
          expect(await list.locator('[data-machine-start]').count()).toBe(1);
          await shot(list, 'list');
          await list.getByRole('button', { name: 'Revoke Mac mini (home)' }).click();
          await list.waitForSelector('[data-machine-revoke-ask]');
          expect(await list.locator('[data-machine-revoke-ask]').innerText()).toContain(
            'Mac mini (home) will disconnect now',
          );
          await settled(list);
          await shot(list, 'ask');
          await list.getByRole('button', { name: 'Cancel' }).click();
          await list.getByRole('button', { name: 'Add machine' }).click();
          await list.waitForSelector('[data-machine-install]');
          expect(await list.locator('[data-machine-install]').getAttribute('aria-hidden')).toBe('true');
          expect(await list.locator('[data-machine-qr]').count()).toBe(1);
          await settled(list);
          await shot(list, 'add');
          const empty = await open('empty');
          expect(await empty.locator('body').innerText()).toContain('No remote machines yet');
          await shot(empty, 'empty');
        } finally {
          await context.close();
        }
      });
});
