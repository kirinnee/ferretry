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
let stepName = 'start';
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
  page.on('pageerror', e => errors.push(`[${stepName}] PAGEERROR ${String(e).slice(0, 220)}`));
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
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch, screenOrientation: width < height ? { type: 'portraitPrimary', angle: 0 } : { type: 'landscapePrimary', angle: 90 } });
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
  const ok = await page.evaluate(() => {
    for (const ta of document.querySelectorAll<HTMLTextAreaElement>('textarea.xterm-helper-textarea')) {
      const host = ta.closest('.xterm')?.getBoundingClientRect();
      if (host !== undefined && host.width > 100 && host.height > 50) {
        ta.focus();
        return true;
      }
    }
    return false;
  });
  if (!ok) throw new Error('no visible terminal to type in');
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

const btns = (): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('button')]
      .filter(b => b.getBoundingClientRect().width > 0)
      .map(b => `${(b.textContent ?? '').trim().slice(0, 20)}|${b.getAttribute('aria-label') ?? ''}|${Math.round(b.getBoundingClientRect().height)}`),
  );

const tl = async (): Promise<string> => {
  const r = await world.adminCall('GET', `/v1/ferrets/${F}/terminals`);
  return (JSON.parse(r.text).terminals ?? []).map((t: { title: string; state: string }) => `${t.title}:${t.state}`).join(',');
};
const rd = (f: string): string => (existsSync(`${WORK}/${f}`) ? readFileSync(`${WORK}/${f}`, 'utf8').trim().replace(/\n/gu, '/').slice(0, 80) : 'MISSING');

const body = (n = 500): Promise<string> => page.evaluate(k => document.body.innerText.replace(/\s+/gu, ' ').slice(0, k), n);
const newTab = async (item: string): Promise<void> => {
  await page.locator('[aria-label="New tab"]').first().click({ timeout: 6000 });
  await page.waitForTimeout(800);
  await page.getByText(item, { exact: true }).first().click({ timeout: 5000 });
  await page.waitForTimeout(3500);
};

const routes = (re: RegExp): string =>
  world
    .routeEntries()
    .filter(e => re.test(JSON.stringify(e)))
    .slice(-8)
    .map(e => JSON.stringify(e).slice(0, 220))
    .join('\n   ');
const tabClick = async (name: string): Promise<void> => {
  await page.locator('[data-tab-title]', { hasText: name }).first().click({ timeout: 6000 });
  await page.waitForTimeout(2000);
};

const reload = async (): Promise<void> => {
  await page.getByRole('button', { name: 'Reload' }).click({ timeout: 4000 }).catch(() => undefined);
  await page.waitForTimeout(2500);
};
const openFile = async (name: string, label: string): Promise<void> => {
  await page.getByText(name, { exact: true }).first().click({ timeout: 6000 }).catch(e => say(label, 'click failed', name, String(e).slice(0, 60)));
  await page.waitForTimeout(3000);
  say(label, name, 'tabs', JSON.stringify(await tabs()), 'view:', (await page.evaluate(() => document.querySelector('.kt-fs-body, .kt-fs-scroll')?.textContent ?? '')).replace(/\s+/gu, ' ').slice(0, 200));
};

describe('area 7 walk 8 (390)', () => {
  test('F0 make files', async () => {
    stepName = 'F0';
    mkdirSync(WORK, { recursive: true });
    await phone(390, 844, true);
    await world.adminCall('POST', `/v1/ferrets/${F}/terminals`, { title: 'walk-a', cols: 60, rows: 20 });
    await page.goto(`${base()}/ferrets/${F}/chat`);
    await page.waitForTimeout(5000);
    await page.locator('button:has-text("Not now")').first().click({ timeout: 8000 }).catch(() => undefined);
    await page.getByText('walk-a').first().click({ timeout: 8000 });
    await page.waitForTimeout(2500);
    await typeLine(`mkdir -p sub; printf '# Title\\nmade-up line\\n' > readme.md; seq 1 3000 > big.txt; : > empty.txt; echo hi > sub/inner.txt; head -c 3000000 /dev/zero | tr '\\0' x > huge.txt; pwd > ${WORK}/cwd.txt; echo made > ${WORK}/made.txt`);
    await page.waitForTimeout(2500);
    say('F0 made', rd('made.txt'), 'cwd', rd('cwd.txt'));
  });
  test('F1 Files tab, open readme (no git repo)', async () => {
    stepName = 'F1';
    await newTab('Files');
    await reload();
    say('F1 list', (await page.evaluate(() => document.querySelector('.kt-fs-body')?.textContent ?? '')).replace(/\s+/gu, ' ').slice(0, 300));
    await openFile('readme.md', 'F1');
    await shot('f1-readme-nogit');
    await openFile('empty.txt', 'F1').catch(() => undefined);
  });
  test('F2 after git init in the terminal', async () => {
    stepName = 'F2';
    await page.getByText('walk-a', { exact: true }).first().click({ timeout: 6000 });
    await page.waitForTimeout(2000);
    await typeLine(`git init -q . && git add readme.md && git -c user.name=a -c user.email=a@a commit -q -m first && echo inited > ${WORK}/gi.txt`);
    await page.waitForTimeout(2000);
    say('F2 git', rd('gi.txt'));
    await page.getByText('Browse files', { exact: false }).first().click({ timeout: 6000 }).catch(e => say('F2 browse tab', String(e).slice(0, 60)));
    await page.waitForTimeout(1500);
    await reload();
    say('F2 list', (await page.evaluate(() => document.querySelector('.kt-fs-body')?.textContent ?? '')).replace(/\s+/gu, ' ').slice(0, 300));
    await shot('f2-list-git');
    await openFile('readme.md', 'F2');
    await shot('f2-readme-git');
  });
  test('F3 big and outside change', async () => {
    stepName = 'F3';
    const cwd = rd('cwd.txt');
    writeFileSync(`${cwd}/outside.txt`, 'made outside the app\n');
    writeFileSync(`${cwd}/readme.md`, '# Title\nchanged outside\n');
    await page.getByRole('button', { name: 'Reload' }).click({ timeout: 4000 }).catch(() => undefined);
    await page.waitForTimeout(3000);
    say('F3 readme view after outside change', (await page.evaluate(() => document.querySelector('.kt-fs-body')?.textContent ?? '')).replace(/\s+/gu, ' ').slice(0, 200));
    await shot('f3-outside');
    await page.getByRole('button', { name: /back|←/iu }).first().click({ timeout: 3000 }).catch(() => undefined);
    await openFile('big.txt', 'F3');
    await shot('f3-big');
    await openFile('huge.txt', 'F3').catch(() => undefined);
    await shot('f3-huge');
  });
});
