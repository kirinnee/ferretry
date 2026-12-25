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

const btns = (): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('button')]
      .filter(b => b.getBoundingClientRect().width > 0)
      .map(b => `${(b.textContent ?? '').trim().slice(0, 20)}|${b.getAttribute('aria-label') ?? ''}|${Math.round(b.getBoundingClientRect().height)}`),
  );

describe('area 7 walk 4 (390)', () => {
  test('S1 open walk-a tab', async () => {
    mkdirSync(WORK, { recursive: true });
    await phone(390, 844, true);
    await world.adminCall('POST', `/v1/ferrets/${F}/terminals`, { title: 'walk-a', cols: 60, rows: 20 });
    await page.goto(`${base()}/ferrets/${F}/chat`);
    await page.waitForTimeout(5000);
    await page.locator('button:has-text("Not now")').first().click({ timeout: 8000, force: true }).catch(e => say('S1 card', String(e).slice(0, 80)));
    await page.waitForTimeout(800);
    await page.locator('[aria-label="Show all 2 tabs"]').count().then(c => say('S1 tabs button', c));
    await page.getByText('walk-a').first().click({ timeout: 8000 });
    await page.waitForTimeout(3000);
    say('S1 buttons in terminal', JSON.stringify(await btns()).slice(0, 1800));
    say('S1 xterm', await page.evaluate(() => `${document.querySelectorAll('.xterm').length} xterm, ${document.querySelectorAll('canvas').length} canvas, ${document.querySelectorAll('.xterm-rows').length} rows`));
    await shot('s1-terminal');
  });
  test('S2 type and files', async () => {
    await typeLine(`echo hello > ${WORK}/f1; seq 1 80 > ${WORK}/f2; echo done-s2`);
    say('S2 f1', existsSync(`${WORK}/f1`) ? readFileSync(`${WORK}/f1`, 'utf8').trim() : 'MISSING', 'f2 lines', existsSync(`${WORK}/f2`) ? readFileSync(`${WORK}/f2`, 'utf8').trim().split('\n').length : 'MISSING');
    await shot('s2-typed');
  });
  test('S3 key bar: interrupt a running command', async () => {
    await typeLine('sleep 6008');
    const before = sh('ps -eo args | grep -c "[s]leep 6008"');
    const names = (await btns()).map(b => b.toLowerCase());
    say('S3 key bar candidates', JSON.stringify(names.filter(n => /ctrl|esc|tab|⌃|\^c|arrow|↑/u.test(n))));
    const ctrl = page.getByRole('button', { name: /ctrl/iu }).first();
    await ctrl.click({ timeout: 4000 }).catch(e => say('S3 no ctrl button', String(e).slice(0, 80)));
    await page.keyboard.type('c');
    await page.waitForTimeout(1500);
    say('S3 sleep before/after', before, sh('ps -eo args | grep -c "[s]leep 6008"; true'));
    await shot('s3-keybar');
  });
  test('S4 New tab menu', async () => {
    await page.locator('[aria-label="New tab"]').first().click({ timeout: 6000 }).catch(e => say('S4 new tab click', String(e).slice(0, 80)));
    await page.waitForTimeout(1200);
    say('S4 menu', await page.evaluate(() => [...document.querySelectorAll('[role=menuitem], [role=menu] *, [role=dialog] button, [role=option]')].map(el => (el.textContent ?? '').trim().slice(0, 40)).filter(Boolean).slice(0, 20).join(' | ')));
    await shot('s4-newtab');
  });
  test('S5 a second terminal from the menu', async () => {
    await page.getByRole('menuitem', { name: /terminal/iu }).first().click({ timeout: 5000 }).catch(async () => {
      await page.getByText(/terminal/iu).last().click({ timeout: 5000 }).catch(e => say('S5 no terminal item', String(e).slice(0, 80)));
    });
    await page.waitForTimeout(3500);
    say('S5 tabs', JSON.stringify(await tabs()));
    await typeLine(`echo second > ${WORK}/s5.txt`).catch(e => say('S5 type failed', String(e).slice(0, 80)));
    say('S5 file', existsSync(`${WORK}/s5.txt`) ? readFileSync(`${WORK}/s5.txt`, 'utf8').trim() : 'MISSING');
    const list = await world.adminCall('GET', `/v1/ferrets/${F}/terminals`);
    say('S5 api', (JSON.parse(list.text).terminals ?? []).map((t: { title: string; state: string }) => `${t.title}:${t.state}`).join(','));
    await shot('s5-second');
  });
  test('S6 exit in the shell', async () => {
    await typeLine('exit').catch(() => undefined);
    await page.waitForTimeout(2500);
    const list = await world.adminCall('GET', `/v1/ferrets/${F}/terminals`);
    say('S6 api after exit', (JSON.parse(list.text).terminals ?? []).map((t: { title: string; state: string }) => `${t.title}:${t.state}`).join(','));
    say('S6 buttons', JSON.stringify(await btns()).slice(0, 1200));
    await shot('s6-exited');
  });
  test('S7 reload', async () => {
    await page.reload();
    await page.waitForTimeout(6000);
    say('S7 tabs', JSON.stringify(await tabs()));
    await page.getByText('walk-a').first().click({ timeout: 6000 }).catch(() => undefined);
    await page.waitForTimeout(2500);
    await shot('s7-reload-terminal');
  });
  test('S8 attach a file in the chat', async () => {
    writeFileSync(`${WORK}/note.txt`, 'made-up note for the walk\n');
    await page.getByText('Chat').first().click({ timeout: 6000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    await page.locator('[aria-label="Add a photo, file or location"]').first().click({ timeout: 6000 }).catch(e => say('S8 plus', String(e).slice(0, 80)));
    await page.waitForTimeout(800);
    const chooser = page.waitForEvent('filechooser', { timeout: 6000 }).catch(() => undefined);
    await page.getByText('Files', { exact: false }).filter({ hasText: /Documents/u }).first().click({ timeout: 5000 }).catch(e => say('S8 files item', String(e).slice(0, 80)));
    const fc = await chooser;
    if (fc) await fc.setFiles(`${WORK}/note.txt`);
    await page.waitForTimeout(2500);
    say('S8 after attach', await text(400), JSON.stringify((await btns()).slice(0, 14)));
    await shot('s8-attached');
  });
  test('S9 projects page: add a project', async () => {
    mkdirSync(`${WORK}/proj`, { recursive: true });
    writeFileSync(`${WORK}/proj/readme.md`, '# walk project\nmade-up\n');
    writeFileSync(`${WORK}/proj/notes.txt`, 'one\n');
    await page.goto(`${base()}/projects`);
    await page.waitForTimeout(3500);
    await page.getByRole('button', { name: /add project/iu }).first().click({ timeout: 6000 }).catch(e => say('S9 add click', String(e).slice(0, 80)));
    await page.waitForTimeout(1500);
    say('S9 after add click', await text(500), JSON.stringify((await btns()).slice(0, 12)));
    await shot('s9-add-project');
  });
});
