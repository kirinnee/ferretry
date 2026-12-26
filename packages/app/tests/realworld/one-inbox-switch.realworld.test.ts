/**
 * THE ONE INBOX WHILE THE AGENDA IS SWITCHED, in a real phone-sized Chrome over the real daemon: the Inbox entry stays where it is, the page under it
 * changes by itself (the Agenda's list with Requests first -> the plain list of what waits on the owner -> the Agenda's list again), with no reload.
 *
 * The words are made up. With FY_INBOX_SWITCH_SHOTS_DIR set it also saves a picture of each of the three states at 390.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
const shots = process.env.FY_INBOX_SWITCH_SHOTS_DIR;
let world: World;
let page: Page;
let context: BrowserContext;

const sleep = (ms: number) => page.waitForTimeout(ms);
const inboxUrl = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;

/** Closes the first-run banners so a picture shows the page, not them. */
const closeBanners = async (): Promise<void> => {
  const card = page
    .getByText('Name this machine')
    .first()
    .locator('xpath=ancestor::*[.//button[normalize-space()="Not now"]][1]')
    .getByRole('button', { name: 'Not now' });
  await card.waitFor({ timeout: 8_000 }).catch(() => undefined);
  if ((await card.count()) > 0) await card.click({ timeout: 5_000 }).catch(() => undefined);
  for (let round = 0; round < 4; round += 1) {
    const close = page.locator('button[aria-label^="Dismiss" i], button[aria-label^="Close" i]').first();
    if ((await close.count()) === 0 || !(await close.isVisible())) return;
    await close.click().catch(() => undefined);
    await sleep(300);
  }
};

const shot = async (name: string): Promise<void> => {
  if (shots === undefined) return;
  await closeBanners();
  await sleep(600);
  await page.screenshot({ path: `${shots}/${name}.png` });
};

/** Switches the Agenda plugin and, when the daemon asks to take its dependents (or needs) along, says yes. */
const switchAgenda = async (to: 'on' | 'off'): Promise<void> => {
  let answer = await world.adminCall('POST', '/v1/plugins/switch', { id: 'agenda', to });
  if (answer.status === 409)
    answer = await world.adminCall('POST', '/v1/plugins/switch', {
      id: 'agenda',
      to,
      withDependents: true,
      withNeeds: true,
    });
  if (answer.status !== 200)
    throw new Error(`switching the agenda ${to} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
};

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 17, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
  await world.raiseQuestion('Which day for the picnic');
  await world.raiseQuestion('Who brings the lemonade');
  await world.raiseAs?.(
    'mcp',
    { kind: 'permission', title: 'Let the ferret install the photo tool', why: 'Made-up words for a picture.' },
    'req-switch-1',
    `mcp.repo-files:${'ab'.repeat(12)}`,
  );
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});

afterAll(async () => {
  await context?.close().catch(() => undefined);
  await world?.stop();
});

const WITH_AGENDA = '[data-asks-page]';
const WITHOUT_AGENDA = '[data-waiting-on-you]';

test('the Inbox stays, and the page under it follows the Agenda switch on -> off -> on with no reload', async () => {
  await page.goto(inboxUrl());
  await pageSettled(page);
  await closeBanners();
  await page.waitForSelector(WITH_AGENDA, { timeout: 60_000 });
  expect((await page.locator('.fy-asks__title').first().innerText()).trim()).toBe('Inbox');
  await shot('switch-1-agenda-on');
  const entries = () => page.getByRole('link', { name: /^Inbox/u }).count();
  const before = await entries();
  expect(before).toBeGreaterThan(0);
  // A marker that a reload would clear: the page must change under it, not be loaded again.
  await page.evaluate(() => {
    (window as unknown as { __noReload: boolean }).__noReload = true;
  });

  await switchAgenda('off');
  await page.waitForSelector(WITHOUT_AGENDA, { timeout: 90_000 });
  expect((await page.locator('h1').first().innerText()).trim()).toBe('Inbox');
  expect(await entries(), 'the entry stays while the Agenda is off').toBe(before);
  expect(await page.locator(WITH_AGENDA).count()).toBe(0);
  await shot('switch-2-agenda-off');

  await switchAgenda('on');
  await page.waitForSelector(WITH_AGENDA, { timeout: 90_000 });
  expect(await page.locator(WITHOUT_AGENDA).count()).toBe(0);
  expect(await entries(), 'the entry stays when the Agenda is back').toBe(before);
  await shot('switch-3-agenda-on-again');
  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
});
