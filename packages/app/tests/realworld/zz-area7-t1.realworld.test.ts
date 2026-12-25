/** Throwaway walk (never merged): area 7 walk 1: terminals on the real signed app over a real sandbox daemon. */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_AREA7_SHOTS_DIR ?? '';
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];
const say = (...parts: unknown[]): void => console.log('A7', ...parts);
const errors: string[] = [];
const bad: string[] = [];

beforeAll(async () => {
  if (shots !== '') await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, board: false });
  await mkdir(join(world.daemon.home, 'config'), { recursive: true });
  await writeFile(join(world.daemon.home, 'config', 'connections.yaml'), 'relay:\n  - source: discovery\n    enabled: false\n');
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 220));
  });
  page.on('pageerror', e => errors.push(`PAGEERROR ${String(e).slice(0, 220)}`));
  page.on('response', r => {
    if (r.status() >= 400) bad.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.waitForFunction(() => !window.location.pathname.endsWith('/pair'), null, { timeout: 90_000 });
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: /Skip for now/u }).click({ timeout: 10_000 });
  await page.waitForTimeout(2500);
  say('AFTER-PAIR', page.url().replace(/#.*/u, ''));
});
afterAll(async () => {
  say('ERRORS', JSON.stringify(errors.slice(0, 30)));
  say('BAD', JSON.stringify(bad.slice(0, 30)));
  await world?.stop();
});

const shot = async (name: string): Promise<void> => {
  if (shots !== '') await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 72 });
};
const text = (limit = 700): Promise<string> => page.evaluate(n => document.body.innerText.replace(/\s+/gu, ' ').slice(0, n), limit);
const buttons = (): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('button, a[href], [role=tab], textarea, input')]
      .filter(el => el.getBoundingClientRect().width > 0)
      .map(el => `${el.tagName}:${(el.textContent ?? el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? '').trim().slice(0, 28)}:${Math.round(el.getBoundingClientRect().height)}`)
      .slice(0, 40),
  );
const phone = async (width: number, height: number, touch: boolean): Promise<void> => {
  await page.setViewportSize({ width, height });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
};

describe('area 7 terminals', () => {
  test('T1-T8 at 390', async () => {
    await phone(390, 844, true);
    const base = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
    await page.goto(`${base}/terminals`);
    await page.waitForTimeout(2500);
    say('T1 empty page', await text(300), JSON.stringify(await buttons()));
    await shot('t1-empty');
    const made = await world.adminCall('POST', '/v1/terminals', { title: 'walk-a', cols: 60, rows: 20 });
    say('T2 create via API', made.status, made.text.slice(0, 300));
    await page.waitForTimeout(2500);
    say('T2 page after create', await text(400), JSON.stringify(await buttons()));
    await shot('t2-listed');
    await page.getByText('walk-a').first().click({ timeout: 10_000 }).catch(e => say('T3 click title failed', String(e).slice(0, 120)));
    await page.waitForTimeout(3500);
    say('T3 opened', page.url().replace(world.siteOrigin, ''), await text(500), JSON.stringify(await buttons()));
    await shot('t3-opened');
    const input = page.locator('textarea.xterm-helper-textarea, .xterm textarea, [role=textbox]').first();
    say('T4 input count', await page.locator('textarea.xterm-helper-textarea, .xterm textarea, [role=textbox]').count());
    await input.focus({ timeout: 8000 }).catch(e => say('T4 focus failed', String(e).slice(0, 120)));
    await page.keyboard.type('echo hello-a7; seq 1 40; pwd', { delay: 15 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(2500);
    say('T4 after typing', await page.evaluate(() => (document.querySelector('.xterm-rows')?.textContent ?? document.body.innerText).replace(/\s+/gu, ' ').slice(0, 500)));
    await shot('t4-typed');
    await page.reload();
    await page.waitForTimeout(4500);
    say('T5 after reload', await page.evaluate(() => (document.querySelector('.xterm-rows')?.textContent ?? document.body.innerText).replace(/\s+/gu, ' ').slice(0, 500)));
    await shot('t5-reload');
    const list = await world.adminCall('GET', '/v1/terminals');
    say('T6 list api', list.status, list.text.slice(0, 400));
  });
});
