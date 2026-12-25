/** Throwaway walk (never merged): area 7 walk 3: terminals, browser tab, files via the + menu on the real signed app over a real sandbox daemon. */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { TALK_FERRET } from './bad-network/talk.ts';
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
  world = await startWorld({ seed: 11, talk: true, board: false });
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
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
  say('AFTER-PAIR', page.url().replace(/#.*/u, ''));
});
afterAll(async () => {
  say('ERRORS', JSON.stringify(errors.slice(0, 30)));
  say('BAD', JSON.stringify(bad.slice(0, 30)));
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



const F = TALK_FERRET;
const base = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
const WORK = '/tmp/a7-walk';
const tabs = (): Promise<string[]> =>
  page.evaluate(() => [...document.querySelectorAll('[role=tab], [data-tab]')].map(el => (el.textContent ?? '').trim().slice(0, 30)));
const screen = (): Promise<string> =>
  page.evaluate(() => {
    const rows = document.querySelector('.xterm-rows');
    return (rows?.textContent ?? document.body.innerText).replace(/\s+/gu, ' ').slice(0, 600);
  });
const sideways = (): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
const typeLine = async (line: string): Promise<void> => {
  const input = page.locator('textarea.xterm-helper-textarea').first();
  await input.focus({ timeout: 8000 });
  await page.keyboard.type(line, { delay: 12 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1500);
};
const sh = (cmd: string): string => {
  try {
    return execSync(cmd, { encoding: 'utf8' }).trim();
  } catch (e) {
    return `ERR ${String(e).slice(0, 100)}`;
  }
};

describe('area 7 walk 3 (390)', () => {
  test('S1 open the ferret, dismiss the name card', async () => {
    mkdirSync(WORK, { recursive: true });
    await phone(390, 844, true);
    await world.adminCall('POST', `/v1/ferrets/${F}/terminals`, { title: 'walk-a', cols: 60, rows: 20 });
    await page.goto(`${base()}/ferrets/${F}/chat`);
    await page.waitForTimeout(5000);
    await page.getByRole('button', { name: 'Not now' }).click({ timeout: 8000 }).catch(() => say('S1 no name card'));
    await page.waitForTimeout(1000);
    say('S1 text', await text(300));
    await shot('s1-chat');
  });
  test('S2 plus menu', async () => {
    const plus = page.getByRole('button', { name: /^\+$|new|add/iu }).last();
    say('S2 plus count', await page.getByRole('button', { name: /^\+$/u }).count());
    const all = await page.evaluate(() => [...document.querySelectorAll('button')].map(b => `${(b.textContent ?? '').trim()}|${b.getAttribute('aria-label') ?? ''}|${Math.round(b.getBoundingClientRect().y)}`).filter(s => s.length > 2));
    say('S2 all buttons', JSON.stringify(all).slice(0, 1500));
    await plus.click({ timeout: 8000 }).catch(e => say('S2 plus click failed', String(e).slice(0, 100)));
    await page.waitForTimeout(1200);
    say('S2 menu', await page.evaluate(() => [...document.querySelectorAll('[role=menuitem], [role=menu] button, [role=dialog] button, [role=option]')].map(el => `${(el.textContent ?? '').trim().slice(0, 40)}:${Math.round(el.getBoundingClientRect().height)}`).join(' | ')));
    await shot('s2-menu');
  });
  test('S3 new terminal from the menu', async () => {
    const item = page.getByRole('menuitem', { name: /terminal/iu }).first();
    await item.click({ timeout: 6000 }).catch(async () => {
      await page.getByText(/new terminal|terminal/iu).last().click({ timeout: 6000 }).catch(e => say('S3 no terminal item', String(e).slice(0, 100)));
    });
    await page.waitForTimeout(3500);
    say('S3 tabs', JSON.stringify(await tabs()), await text(250));
    const list = await world.adminCall('GET', `/v1/ferrets/${F}/terminals`);
    say('S3 api list', list.text.replace(/\s+/gu, ' ').slice(0, 400));
    await shot('s3-new-terminal');
  });
  test('S4 type in the new terminal', async () => {
    await typeLine(`echo typed-ok > ${WORK}/typed.txt; seq 1 60`);
    say('S4 file', existsSync(`${WORK}/typed.txt`) ? readFileSync(`${WORK}/typed.txt`, 'utf8').trim() : 'MISSING', 'screen', await screen());
    await shot('s4-typed');
  });
  test('S5 first terminal walk-a, type, switch back', async () => {
    await page.getByText('walk-a').first().click({ timeout: 8000 }).catch(e => say('S5 click failed', String(e).slice(0, 100)));
    await page.waitForTimeout(2500);
    await typeLine(`echo in-walk-a > ${WORK}/a.txt; sleep 6007 &`);
    say('S5 a.txt', existsSync(`${WORK}/a.txt`) ? readFileSync(`${WORK}/a.txt`, 'utf8').trim() : 'MISSING');
    await shot('s5-walk-a');
  });
  test('S6 reload keeps terminals and history', async () => {
    await page.reload();
    await page.waitForTimeout(6000);
    say('S6 tabs', JSON.stringify(await tabs()), await text(200));
    say('S6 screen', await screen());
    await shot('s6-reload');
    const list = await world.adminCall('GET', `/v1/ferrets/${F}/terminals`);
    say('S6 api', list.status, (JSON.parse(list.text).terminals ?? []).map((t: { title: string; state: string }) => `${t.title}:${t.state}`).join(','));
  });
  test('S7 rename via api shows on the tab', async () => {
    const list = JSON.parse((await world.adminCall('GET', `/v1/ferrets/${F}/terminals`)).text).terminals as { id: string; title: string }[];
    const a = list.find(t => t.title === 'walk-a');
    if (a) say('S7 rename', JSON.stringify(await world.adminCall('PATCH', `/v1/ferrets/${F}/terminals/${a.id}`, { title: 'renamed-a' })).slice(0, 120));
    await page.waitForTimeout(3000);
    say('S7 tab text', await text(250));
  });
  test('S8 close from the tab x', async () => {
    const before = sh('ps -eo args | grep -c "[s]leep 6007"');
    const closeBtn = page.getByRole('button', { name: /close|×/iu }).first();
    await closeBtn.click({ timeout: 6000 }).catch(e => say('S8 close click failed', String(e).slice(0, 100)));
    await page.waitForTimeout(3000);
    say('S8 sleep before/after', before, sh('ps -eo args | grep -c "[s]leep 6007"'), 'tabs', JSON.stringify(await tabs()), await text(200));
    await shot('s8-closed');
    const list = await world.adminCall('GET', `/v1/ferrets/${F}/terminals`);
    say('S8 api', (JSON.parse(list.text).terminals ?? []).map((t: { title: string; state: string }) => `${t.title}:${t.state}`).join(','));
  });
  test('S9 at 1280 once', async () => {
    await phone(1280, 800, false);
    await page.goto(`${base()}/ferrets/${F}/chat`);
    await page.waitForTimeout(5000);
    say('S9 1280 sideways', await sideways(), 'tabs', JSON.stringify(await tabs()), await text(200));
    await shot('s9-1280');
    await phone(390, 844, true);
  });
  test('S10 browser tab: a local page', async () => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('<title>walk-page</title><h1>hello browser</h1><p id=x>one</p>', { headers: { 'content-type': 'text/html' } }) });
    const url = `http://127.0.0.1:${server.port}/`;
    const call = world.adminCall as (m: string, p: string, b: unknown, f: string) => Promise<{ status: number; text: string }>;
    const act = await call('POST', `/v1/ferrets/${F}/browser`, { action: 'open', url }, F);
    say('S10 open', act.status, act.text.replace(/\s+/gu, ' ').slice(0, 500));
    const st = await world.adminCall('GET', `/v1/ferrets/${F}/browser`);
    say('S10 status', st.status, st.text.replace(/\s+/gu, ' ').slice(0, 500));
    await page.goto(`${base()}/ferrets/${F}/chat`);
    await page.waitForTimeout(6000);
    say('S10 tabs', JSON.stringify(await tabs()), await text(300));
    await shot('s10-browser');
    server.stop(true);
  });
});
