import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';

const scene = visualScene({ entry: 'fixtures/zz-copy-scene.tsx', from: import.meta.dir, shots: 'COPYSHOTS' });
const CELLS = [
  { width: 390, scheme: 'light' as const },
  { width: 390, scheme: 'dark' as const },
  { width: 1280, scheme: 'light' as const },
  { width: 1280, scheme: 'dark' as const },
];
const pause = (page: Page, ms = 300) => page.waitForTimeout(ms);
const press = async (page: Page, selector: string) => {
  await page.locator(selector).first().click();
  await pause(page);
};
const next = async (page: Page) => {
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await pause(page);
};

const DESK = 'fy_daemon_' + 'D'.repeat(43);
const toSend = async (page: Page, run: { goto: (url: string) => Promise<void> }, url: string, accounts: boolean) => {
  await run.goto(url);
  await page.waitForSelector('[data-copy-machine]');
  await press(page, '[data-copy-machine="' + DESK + '"] button');
  await page.locator('[data-copy-row="OPENAI_API_KEY"] input').check();
  if (accounts) await page.locator('[data-copy-row="GITHUB"] input').check();
  await next(page);
};
describe('copy panel shots 2', () => {
  for (const cell of CELLS) {
    const tag = `${cell.width}-${cell.scheme}`;
    const query = (extra = '') => `/?theme=studio-${cell.scheme}${extra}`;
    it(`round 2 ${tag}`, async () => {
      await scene.open(cell, async (page, run) => {
        await toSend(page, run, query(), true);
        await run.shot(page, `04-send-${tag}`);
        await page.locator('[data-copy-press="1"] [data-copy-fingerprint] summary').click();
        await page.locator('[data-copy-press="2"] [data-copy-fingerprint] summary').click();
        await pause(page);
        await run.shot(page, `14-details-open-${tag}`);
        await page.locator('[data-copy-press="1"] [data-copy-fingerprint] summary').click();
        await press(page, '[data-copy-press="1"] button');
        await run.shot(page, `05-sent-${tag}`);
      });
      await scene.open(cell, async (page, run) => {
        await toSend(page, run, query('&file=slow'), true);
        await press(page, '[data-copy-press="1"] button');
        await page.locator('[data-copy-press="2"] button').first().click();
        await pause(page, 400);
        await run.shot(page, `13-saving-${tag}`);
      });
      for (const [name, extra] of [
        ['06-done-many', '&file=many'],
        ['08-partway-many', '&file=partmany'],
      ] as const)
        await scene.open(cell, async (page, run) => {
          await toSend(page, run, query(extra), true);
          await press(page, '[data-copy-press="1"] button');
          await press(page, '[data-copy-press="2"] button');
          await pause(page, 500);
          await run.shot(page, `${name}-${tag}`);
          await page.getByRole('button', { name: 'Show all' }).first().click();
          await pause(page);
          await run.shot(page, `${name}-all-${tag}`);
        });
      await scene.open(cell, async (page, run) => {
        await toSend(page, run, query('&file=partway'), true);
        await press(page, '[data-copy-press="1"] button');
        await press(page, '[data-copy-press="2"] button');
        await pause(page, 500);
        await run.shot(page, `08-partway-${tag}`);
      });
      await scene.open(cell, async (page, run) => {
        await toSend(page, run, query('&file=lost'), true);
        await press(page, '[data-copy-press="1"] button');
        await press(page, '[data-copy-press="2"] button');
        await pause(page, 500);
        await run.shot(page, `09-unknown-${tag}`);
      });
      await scene.open(cell, async (page, run) => {
        await toSend(page, run, query(), true);
        await press(page, '[data-copy-press="1"] button');
        await press(page, '[data-copy-press="2"] button');
        await pause(page, 500);
        await run.shot(page, `06-done-${tag}`);
      });
    });
  }
});
