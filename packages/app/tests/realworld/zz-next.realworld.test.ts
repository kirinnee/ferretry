/** Throwaway: the item's page on the real daemon with the real Board, in pictures. Made-up words. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { LEAD_FERRET } from './bad-network/seed.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
const shots = process.env.FY_ITEM174_SHOTS_DIR ?? '/tmp/marcell-174-real';
const say = (line: string): void => void process.stderr.write(`[item] ${line}\n`);
let world: World;
const as = async (method: string, path: string, body?: unknown, ferret: string | null = LEAD_FERRET) => {
  let answer = await world.adminCall(method, path, body, ferret ?? undefined);
  if (answer.status === 400 && /too thin/u.test(answer.text))
    answer = await world.adminCall(method, path, body, ferret ?? undefined);
  if (answer.status > 299) throw new Error(`${method} ${path}: ${answer.status} ${answer.text.slice(0, 500)}`);
  return JSON.parse(answer.text) as Record<string, never>;
};
const ids: Record<string, string> = {};
beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 28, relay: true, talk: true, board: false });
  const topic = ((await as('POST', '/v1/topics', { topic: { title: 'The gate', premise: 'A new colour.', context: '', tabs: [] } })) as { id: string }).id;
  const idea = ((await as('POST', '/v1/agendas', { item: { topic, links: { tasks: [], artifacts: [] }, tabs: 'not-needed', title: 'Paint the old gate moss green', type: 'choice',
    overview: [{ label: 'My idea', text: 'Paint the old gate moss green' }, { label: 'Now', text: 'The old paint peels and the rust comes through at the hinges' }],
    now: 'The gate at your garden has old paint that peels, and rust comes through. I came past it while I measured the fence.\n\nSay whether I paint it.',
    options: [{ label: 'Paint it', detail: 'One evening of work.' }, { label: 'Leave it', detail: 'Nothing happens.' }], recommended: 'Paint it', why: 'It lasts longer.', after: 'I buy the paint.' }, newItem: { reason: 'a different thing' } })) as { id: string }).id;
  ids.idea = `${LEAD_FERRET}/${idea}`;
  await Bun.write(`${world.daemon.home}/config/plugins.yaml`, 'work: on\nplugins:\n  git-accounts: off\n  shells: off\n  ferretry-harness: off\n');
  for (let turn = 0; turn < 6 && ids.held === undefined; turn += 1) {
    const open = await world.adminCall('GET', '/v1/machine/agenda');
    const board = JSON.parse(open.text) as { items?: { id: string; subject: string }[] };
    const held = board.items?.find(item => /Allow a change/u.test(item.subject));
    if (held !== undefined) ids.held = `machine-agenda/${held.id}`;
    else await Bun.sleep(500);
  }
  say(JSON.stringify(ids));
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});
const atOffer = async (): Promise<Page> => {
  const target = await world.pairTarget();
  const { page } = await world.phone();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.locator('[data-first-passkey-offer]').waitFor({ timeout: 90_000 });
  return page;
};
const look = (page: Page) => page.evaluate(() => {
  const free = (words: string): boolean | string => {
    const button = [...document.querySelectorAll('button')].find(each => each.textContent?.trim() === words);
    if (button === undefined) return 'no such button';
    const r = button.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit === button || button.contains(hit);
  };
  return { path: location.pathname, window: document.querySelector('[data-requests-modal]') !== null, bar: document.querySelector('[data-requests-bar-away]') !== null, add: free('Add a passkey now'), notNow: free('Not now') };
});
test('Not now, then the window by itself', async () => {
  const page = await atOffer();
  const seen: string[] = [];
  for (let second = 0; second <= 15; second += 1) { const now = JSON.stringify(await look(page)); if (seen.at(-1) !== now) { seen.push(now); say('offer, second ' + second + ' ' + now); } await page.waitForTimeout(1_000); }
  await page.screenshot({ path: shots + '/offer-390.png' });
  const last = await look(page);
  expect(last).toMatchObject({ window: false, add: true, notNow: true });
  const pressed = Date.now();
  await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 20_000 });
  say('left the offer after ONE press, ms ' + (Date.now() - pressed));
  await page.locator('[data-requests-modal]').waitFor({ timeout: 30_000 });
  say('the window came by itself, ms after the press ' + (Date.now() - pressed));
  await page.waitForTimeout(800);
  await page.screenshot({ path: shots + '/window-after-390.png' });
}, 300_000);
test('a tap on the bar opens it at once', async () => {
  const page = await atOffer();
  await page.locator('[data-requests-bar-away]').waitFor({ timeout: 20_000 });
  const pressed = Date.now();
  await page.getByRole('button', { name: 'Open', exact: true }).first().click({ timeout: 10_000 });
  await page.locator('[data-requests-modal]').waitFor({ timeout: 10_000 });
  say('a tap opened the window, ms ' + (Date.now() - pressed));
  await page.waitForTimeout(800);
  await page.locator('[data-requests-later]').click({ timeout: 10_000 });
  await page.waitForTimeout(1_000);
  await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 20_000 });
  await page.waitForTimeout(8_000);
  const late = await look(page);
  say('put off with Later, 8 s after the offer ' + JSON.stringify(late));
  expect(late.window).toBe(false);
}, 300_000);
