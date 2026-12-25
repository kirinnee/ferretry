/** Throwaway walk (never merged): area 7 discovery, Terminals / Browser / Files pages on the real signed app over a real sandbox daemon. */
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

describe('area 7 discovery', () => {
  test('links', async () => {
    const links = await page.evaluate(() =>
      [...document.querySelectorAll('a[href]')].map(a => `${(a.textContent ?? '').trim().slice(0, 30)} -> ${a.getAttribute('href')}`).slice(0, 80),
    );
    say('HOME-LINKS', JSON.stringify(links));
    say('HOME-TEXT', await page.evaluate(() => document.body.innerText.replace(/\s+/gu, ' ').slice(0, 900)));
    if (shots !== '') await page.screenshot({ path: `${shots}/home.jpg`, type: 'jpeg', quality: 70 });
    const base = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
    for (const path of ['terminals', 'files', 'browser', 'browsers', 'projects', 'shells']) {
      await page.goto(`${base}/${path}`);
      await page.waitForTimeout(2500);
      say('PAGE', path, page.url().replace(world.siteOrigin, ''), await page.evaluate(() => document.body.innerText.replace(/\s+/gu, ' ').slice(0, 300)));
    }
    say('ADMIN-TERMINALS', JSON.stringify(await world.adminCall('GET', '/v1/terminals')).slice(0, 300));
  });
});
