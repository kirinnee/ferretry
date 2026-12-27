/** Throwaway: one real press of "Delete older copies" over a compiled daemon, cut off in the middle (daemon and rm killed), then again. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { cp, mkdir, readdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Page } from 'playwright-core';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const say = (line: string): void => void process.stdout.write(`PRESS ${line}\n`);
const shots = process.env.PRESS_SHOTS ?? '';
/** The app's official address, served here from this checkout's own copy: nothing is asked of the real one. */
const APP = 'https://ferretry-v5.pages.dev';
const day = (n: number): string => `2026122${String(n)}-121100`;
let world: World;
let page: Page;
let copy: (n: number) => string;
let parent: string;
let sums: Record<number, string>;

const sumOf = async (folder: string): Promise<string> => {
  const child = Bun.spawn(['bash', '-c', 'cd "$1" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum', 'sum', folder], { stdout: 'pipe' });
  return (await new Response(child.stdout).text()).slice(0, 16);
};
const beside = async (): Promise<string[]> => (await readdir(parent)).filter(name => name.includes('-before-')).sort();
const childrenOf = (pid: number): { pid: number; name: string }[] =>
  readdirSync('/proc').filter(name => /^\d+$/u.test(name)).flatMap(name => {
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return Number(rest[1]) === pid ? [{ pid: Number(name), name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')) }] : [];
    } catch {
      return [];
    }
  });
/** What a person does with the passkey window: reads it, presses its button. Says its words. */
const confirm = async (): Promise<void> => {
  const dialog = page.locator('[data-step-up-dialog]');
  for (let round = 0; round < 3; round += 1) {
    if (!(await dialog.waitFor({ timeout: round === 0 ? 15_000 : 1500 }).then(() => true, () => false))) return;
    say(`passkey window: ${(await dialog.innerText()).replace(/\s+/gu, ' ')}`);
    if (round === 0) await page.screenshot({ path: join(shots === '' ? '/tmp' : shots, 'passkey-390.jpg'), type: 'jpeg', quality: 78 });
    const button = dialog.getByRole('button', { name: /^(Add|Use|Confirm|Continue)/u }).filter({ visible: true }).first();
    say(`passkey button: ${await button.innerText({ timeout: 5000 })}`);
    await button.click({ timeout: 10_000 });
    await dialog.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => undefined);
  }
};
const settings = async (): Promise<void> => {
  await page.goto(`${APP}/d/${encodeURIComponent(world.daemonId)}/settings/updates/updates`);
  await page.locator('[data-older-copies]').waitFor({ timeout: 90_000 }).catch(async () => {
    say(`NO ROW at ${new URL(page.url()).pathname.replace(/\/d\/[^/]+/u, '/d/…')}: ${(await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 600)}`);
    throw new Error('the row of the copies was never drawn');
  });
};
const row = async (): Promise<string> => (await page.locator('[data-older-copies]').first().evaluate(at => at.parentElement?.innerText ?? '')).replace(/\s+/gu, ' ');
const shot = async (name: string): Promise<void> => {
  if (shots === '') return;
  await mkdir(shots, { recursive: true });
  for (const [width, height] of [[390, 844], [1280, 900]] as const) {
    await page.setViewportSize({ width, height });
    await page.locator('[data-older-copies]').scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(shots, `${name}-${String(width)}.jpg`), type: 'jpeg', quality: 78 });
  }
  await page.setViewportSize({ width: 390, height: 844 });
};
const state = async (): Promise<Record<string, unknown>> => JSON.parse((await world.adminCall('GET', '/v1/daemon/update/copies')).text) as Record<string, unknown>;

beforeAll(async () => {
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
  process.env.RIG_PORT = String(probe.port);
  await probe.stop(true);
  world = await startWorld({ seed: 7, board: false, daemonBinary: process.env.PRESS_DAEMON ?? '' });
  const browser = (await world.phone()).context.browser();
  if (browser === null) throw new Error('no browser');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  for (const name of ['local-network-access', 'loopback-network', 'local-network']) await context.grantPermissions([name], { origin: APP }).catch(() => undefined);
  await context.route(`${APP}/**`, async route => {
    const asked = new URL(route.request().url());
    const answer = await fetch(`${world.siteOrigin}${asked.pathname}${asked.search}`, { headers: { accept: route.request().headers().accept ?? '*/*' } });
    const headers = Object.fromEntries([...answer.headers].filter(([name]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(name)));
    await route.fulfill({ status: answer.status, headers, body: Buffer.from(await answer.arrayBuffer()) });
  });
  page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message.slice(0, 200)));
  page.on('console', line => (line.type() === 'error' || line.type() === 'warning' ? errors.push(line.text().slice(0, 200)) : undefined));
  const target = await world.pairTarget();
  const clean = (text: string): string => text.replaceAll(target.code, '[code]').replaceAll(target.fragment, '[link]').replace(/\s+/gu, ' ').slice(0, 700);
  await page.goto(`${APP}/pair`);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Connect' }).click();
  for (const wait of [1000, 4000, 10_000, 20_000]) {
    await page.waitForTimeout(wait);
    const path = new URL(page.url()).pathname.replace(/\/d\/[^/]+/u, '/d/…');
    say(`0 pairing, +${String(wait)} ms at ${path}: ${clean(await page.locator('body').innerText())}`);
    const later = page.getByRole('button', { name: 'Not now' }).first();
    if (await later.isVisible()) await later.click({ timeout: 10_000 }).catch((error: Error) => say(`not now: ${error.message.split('\n')[0] ?? ''}`));
    if (path !== '/pair') break;
  }
  say(`0 errors of the page: ${clean(JSON.stringify(errors.slice(0, 8)))}`);
  if (new URL(page.url()).pathname === '/pair') throw new Error('never paired');
  const home = world.daemon.home;
  parent = dirname(home);
  copy = n => join(parent, `${basename(home)}-before-${day(n)}`);
  for (const n of [1, 2, 3, 4, 5, 6]) {
    await mkdir(copy(n));
    for (const part of ['home.json', 'config', 'state']) await cp(join(home, part), join(copy(n), part), { recursive: true, filter: from => !from.endsWith('.sock') });
    await writeFile(join(copy(n), 'which'), `copy ${String(n)}`);
  }
  // Only the copy of the 22nd has its programs: the way back is older than the newest three.
  await mkdir(`${copy(2)}.programs`);
  for (const program of ['fy', 'fyd']) await writeFile(join(`${copy(2)}.programs`, program), 'program');
  for (const n of [1, 3])
    for (let folder = 0; folder < 40; folder += 1) {
      const at = join(copy(n), 'many', String(folder));
      await mkdir(at, { recursive: true });
      await Promise.all(Array.from({ length: 5000 }, async (_, file) => await writeFile(join(at, String(file)), 'x')));
    }
  await mkdir(join(copy(1), 'locked'));
  await writeFile(join(copy(1), 'locked', 'go.mod'), 'x');
  await chmod(join(copy(1), 'locked'), 0o500);
  sums = Object.fromEntries(await Promise.all([2, 4, 5, 6].map(async n => [n, await sumOf(copy(n))])));
});
afterAll(async () => {
  for (const name of parent === undefined ? [] : await readdir(parent)) if (name.includes('-before-')) await chmod(join(parent, name, 'locked'), 0o700).catch(() => undefined);
  await world?.stop();
});

test('a real press, cut off in the middle, then again', async () => {
  await settings();
  await page.getByRole('button', { name: /Delete older copies/u }).waitFor({ timeout: 90_000 });
  say(`1 first: ${await row()}`);
  await shot('1-first');
  await page.getByRole('button', { name: /Delete older copies/u }).click();
  say(`2 asked: ${await row()}`);
  await shot('2-asked');
  const run = JSON.parse(await readFile(join(world.daemon.home, 'run', 'daemon.json'), 'utf8')) as { pid: number };
  const pressed = performance.now();
  await page.getByRole('button', { name: 'Delete for good' }).click();
  const confirmed = confirm();
  let remover: { pid: number; name: string } | undefined;
  while (remover === undefined && performance.now() - pressed < 60_000) {
    remover = childrenOf(run.pid).find(child => child.name === 'rm');
    if (remover === undefined) await Bun.sleep(5);
  }
  say(`3 after the press: rm ${remover === undefined ? 'NEVER SEEN' : 'runs'}, ${String(Math.round(performance.now() - pressed))} ms; page: ${await row()}`);
  if (remover === undefined) say(`page at the end: ${(await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 900)}`);
  expect(remover).toBeDefined();
  void confirmed.catch(() => undefined);
  await Bun.sleep(150);
  // Cut off: the program first, so it cannot try again, then its rm. Both are children of this test.
  process.kill(run.pid, 'SIGKILL');
  try {
    process.kill(remover?.pid ?? -1, 'SIGKILL');
  } catch {
    say('rm had ended before the cut');
  }
  await Bun.sleep(300);
  const cut = await beside();
  say(`4 after the cut, on the disk: ${cut.map(name => name.replace(/^.*-before-/u, '')).join(' | ')}`);
  expect(cut.some(name => name.endsWith('.deleting'))).toBe(true);
  for (const n of [2, 4, 5, 6]) expect(await sumOf(copy(n)), `copy ${String(n)} is whole`).toBe(sums[n] ?? '');
  await (world.daemon as unknown as { restart(): Promise<void> }).restart();
  const after = await state();
  say(`5 started again, the program says: ${JSON.stringify(after)}`);
  expect([after.deleting, (after.unfinishedKilobytes as number) > 0]).toEqual([false, true]);
  await settings();
  await page.getByRole('button', { name: /Delete older copies/u }).waitFor({ timeout: 90_000 });
  say(`6 page after the start: ${await row()}`);
  await shot('3-after-cut');
  await page.getByRole('button', { name: /Delete older copies/u }).click();
  say(`7 asked again: ${await row()}`);
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await confirm();
  const until = performance.now() + 300_000;
  let last = await state();
  while ((last.deleting === true || (last.unfinishedKilobytes as number) > 0) && performance.now() < until) {
    await Bun.sleep(500);
    last = await state();
  }
  say(`8 done: ${JSON.stringify(last)}`);
  say(`9 on the disk: ${(await beside()).map(name => name.replace(/^.*-before-/u, '')).join(' | ')}`);
  expect((await beside()).map(name => name.replace(/^.*-before-/u, ''))).toEqual([day(2), `${day(2)}.programs`, day(4), day(5), day(6)]);
  for (const n of [2, 4, 5, 6]) expect(await sumOf(copy(n)), `copy ${String(n)} is whole`).toBe(sums[n] ?? '');
  expect(last.failed).toBe(false);
  await page.waitForTimeout(5000);
  say(`10 page at the end: ${await row()}`);
  await shot('4-done');
});
