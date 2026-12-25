/** Throwaway: the Board page opened while the computer is off, over a real daemon and a real browser. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const shots = process.env.OFF_SHOTS ?? '/tmp/off-shots';
let world: World;
let page: Page;
let context: BrowserContext;
const say = (line: string) => console.log(`WALK ${line}`);
const words = async (): Promise<string> =>
  (await page.locator('body').innerText().catch(() => '(no body)')).replace(/\s+/g, ' ').slice(0, 900);
const shot = async (name: string) => page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 75 });

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
  for (const title of ['Paint the shed', 'Water the tomatoes']) {
    const made = await world.adminCall('POST', '/v1/board/tasks', {
      kind: 'feature',
      title,
      ask: { text: title, source: 'chat' },
      projectId: 'unfiled',
      assignee: 'nova',
      visibility: 'public',
    });
    say(`task ${made.status} ${made.status >= 300 ? made.text.slice(0, 200) : ''}`);
  }
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
  say(`paired page: ${page.url().replace(/#.*/, '')} ${await words()}`);
  await shot('paired');
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  const skip = page.getByText('Skip for now').first();
  if (await skip.isVisible().catch(() => false)) {
    await skip.click();
    await page.waitForTimeout(2_000);
    say(`after skip: ${await words()}`);
  }
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});
afterAll(async () => {
  await context?.close().catch(() => undefined);
  await world?.stop().catch(error => say(`stop: ${String(error).slice(0, 120)}`));
});

const board = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/board`;
const TASK = 'Paint the shed';

/** Opens the Board again and reads it at 2, 5, 12, 25 and 45 seconds. */
const openAndWatch = async (name: string): Promise<{ at: number; task: boolean; line: boolean; cannot: boolean }[]> => {
  const seen: { at: number; task: boolean; line: boolean; cannot: boolean }[] = [];
  const from = Date.now();
  await page.goto(board());
  for (const at of [2, 5, 12, 25, 45]) {
    await page.waitForTimeout(Math.max(0, at * 1000 - (Date.now() - from)));
    const text = await words();
    seen.push({ at, task: text.includes(TASK), line: text.includes('is offline'), cannot: /Can.t read what/.test(text) });
    await shot(`${name}-${at}`);
  }
  say(`${name}: ${JSON.stringify(seen)}`);
  say(`${name} words: ${await words()}`);
  say(`${name} loaders: ${await page.locator('[data-loading]:visible').count()}`);
  return seen;
};

test('the Board page while the computer is off', async () => {
  await page.goto(board());
  await page
    .getByText(TASK)
    .first()
    .waitFor({ timeout: 30_000 })
    .catch(async error => {
      await shot('no-task');
      say(`no task: ${page.url()} ${await words()}`);
      say(`find: ${(await world.adminCall('GET', '/v1/board/find?lane=doing')).text.slice(0, 300)} counts: ${(await world.adminCall('GET', '/v1/board/counts')).text.slice(0, 300)}`);
      throw error;
    });
  await page.waitForTimeout(4_000);
  await shot('up');
  say(`up: ${await words()}`);

  await page.locator('[role="tab"][data-lane="discovery"]').first().click();
  await page.waitForTimeout(3_000);
  await shot('up-empty-lane');
  say(`an empty lane, up: ${await words()}`);
  await page.goto(board());
  await page.getByText(TASK).first().waitFor({ timeout: 30_000 });
  world.blackout(); // nothing answers and nothing is refused: a sleeping computer
  // The app itself comes from the installed release, so the page opens with the site gone too.
  const silent = await openAndWatch('silent');
  world.endBlackout();
  const back = Date.now();
  await page.waitForFunction(() => !document.body.innerText.includes('is offline'), null, { timeout: 120_000 }).catch(() => undefined);
  say(`back after ${Math.round((Date.now() - back) / 1000)} s: ${await words()}`);
  await shot('back');

  await world.daemon.stop(); // the port is closed: a computer that is off
  const off = await openAndWatch('off');
  const wide = await page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(6_000);
  await shot('off-1280');
  say(`wide: ${await words()}`);
  expect(await words()).toContain(TASK);
  await page.reload();
  await page.waitForTimeout(20_000);
  await shot('off-1280-reload');
  say(`wide, opened again: ${await words()}`);
  expect(await words()).toContain(TASK);
  if (wide !== null) await page.setViewportSize(wide);
  await page.goto(board());
  await page.getByText(TASK).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(15_000);
  await page.locator('[role="tab"][data-lane="discovery"]').first().click();
  await page.waitForTimeout(3_000);
  await shot('off-empty-lane');
  say(`an empty lane, off: ${await words()}`);
  const settings = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
  await page.goto(settings);
  await page.waitForTimeout(25_000);
  say(`first page: ${await words()}`);
  await shot('off-home');
  for (const each of [...silent, ...off]) expect(each.cannot).toBe(false);
  for (const each of [...silent, ...off].filter(one => one.at >= 5)) expect(each.task).toBe(true);
  for (const each of [...silent, ...off].filter(one => one.at >= 25)) expect(each.line).toBe(true);
});
