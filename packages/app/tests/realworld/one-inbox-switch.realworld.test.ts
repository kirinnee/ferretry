/**
 * THE ONE INBOX WHILE THE AGENDA IS SWITCHED, in a real phone-sized Chrome over the real daemon: the Inbox entry stays where it is, the page under it
 * changes by itself (the Agenda's list with Requests first -> the plain list of what waits on the owner -> the Agenda's list again), with no reload.
 *
 * The words are made up. With FY_INBOX_SWITCH_SHOTS_DIR set it also saves a picture of each of the three states at 390 and at 1280, in the look the app opens on.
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

/** A picture of the page as it stands, at 390 and then at 1280 (the viewport goes back to the phone's). */
const shot = async (name: string): Promise<void> => {
  if (shots === undefined) return;
  await closeBanners();
  await sleep(600);
  await page.screenshot({ path: `${shots}/${name}-390.png` });
  await page.setViewportSize({ width: 1280, height: 800 });
  await sleep(1_200);
  await page.screenshot({ path: `${shots}/${name}-1280.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await sleep(800);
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

/** Goes to another page of the app WITHOUT loading the document again (the router listens to the history). */
const goInApp = async (path: string): Promise<void> => {
  await page.evaluate(target => {
    window.history.pushState({}, '', target);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await sleep(1_500);
};

/** The Inbox entry of the menu (the drawer on a phone): where it leads, read from the ferret list with the drawer open and shut again. */
const inboxEntry = async (): Promise<string | null> => {
  await goInApp(`/d/${encodeURIComponent(world.daemonId)}/ferrets`);
  await page.click('button[aria-label="Menu"]');
  await page.waitForSelector('nav[data-nav="dock"] .fy-nav__item', { timeout: 30_000 });
  const entry = page.locator('nav[data-nav="dock"] .fy-nav__item', { hasText: 'Inbox' });
  expect(await entry.count(), 'one Inbox entry, never two').toBe(1);
  const href = await entry.first().evaluate(node => (node.closest('a') ?? node).getAttribute('href'));
  await page.keyboard.press('Escape');
  return href;
};

test('the Inbox entry stays, and the open page follows the Agenda switch on -> off -> on with no reload', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(inboxUrl());
  await page.locator('[data-ask]').first().waitFor({ timeout: 90_000 });
  await sleep(1_500);
  await closeBanners();
  await page.waitForSelector(WITH_AGENDA, { timeout: 60_000 });
  expect((await page.locator('.fy-asks__title').first().innerText()).trim()).toBe('Inbox');
  await shot('switch-1-agenda-on');
  // A marker that a reload would clear: the pages change under it, the document is never loaded again.
  await page.evaluate(() => {
    (window as unknown as { __noReload: boolean }).__noReload = true;
  });

  // THE PAGE IS OPEN while the switch is thrown: it becomes the plain list by itself.
  await switchAgenda('off');
  await page.waitForSelector(WITHOUT_AGENDA, { timeout: 45_000 }).catch(async error => {
    // Say what the page shows instead, so a red run names the state it was in.
    const said = await page.evaluate(() => document.body.innerText.slice(0, 600));
    console.log(`AFTER OFF the page says: ${said}\nURL ${page.url()}`);
    if (shots !== undefined) await page.screenshot({ path: `${shots}/switch-2-failed.png` });
    throw error;
  });
  expect((await page.locator('h1').first().innerText()).trim()).toBe('Inbox');
  expect(await page.locator(WITH_AGENDA).count()).toBe(0);
  await sleep(1_000);
  await shot('switch-2-agenda-off');
  // The one menu entry stays and leads to the page without an Agenda.
  expect(await inboxEntry()).toMatch(/\/inbox$/u);

  await switchAgenda('on');
  let entryBack = await inboxEntry();
  for (let tries = 0; tries < 20 && !/\/agenda$/u.test(entryBack ?? ''); tries += 1) {
    await sleep(3_000);
    entryBack = await inboxEntry();
  }
  expect(entryBack, "the entry leads to the Agenda's Inbox again").toMatch(/\/agenda$/u);
  await goInApp(`/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await page.waitForSelector(WITH_AGENDA, { timeout: 60_000 });
  expect(await page.locator(WITHOUT_AGENDA).count()).toBe(0);
  await sleep(1_000);
  await shot('switch-3-agenda-on-again');
  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
});
