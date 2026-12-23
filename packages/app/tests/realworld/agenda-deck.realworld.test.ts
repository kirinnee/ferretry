/**
 * SORT QUICKLY IN A REAL BROWSER, over the real daemon: a real touch drag (Chrome's own touch events) on the card deck.
 *
 * - a swipe sends one answer, once, after the undo window (nothing reaches the machine while it waits);
 * - Undo sends none; ↓ sends none and the item stays open;
 * - a swipe on an approval sends none (only ↓ works there);
 * - X inside the undo window sends exactly one.
 *
 * The words are made up. With FY_AGENDA_SHOTS_DIR set it also saves pictures of the deck at 390, 720x900 and 1280.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
let world: World;
let page: Page;
let context: BrowserContext;
const ids: Record<string, string> = {};

type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);

const raise = async (key: string, title: string, ask: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  const answered = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, {
    action: 'add',
    title,
    subject: title,
    why: 'Made-up words for a picture of the deck.',
    premise: 'The family trip is almost planned.',
    context: 'Nothing else waits on it.',
    howToResolve: 'Pick one.',
    ask,
    ...extra,
  });
  if (answered.status !== 200)
    throw new Error(`raising ${key} answered ${answered.status}: ${answered.text.slice(0, 300)}`);
  const items = (JSON.parse(answered.text) as { items: { id: string; subject: string }[] }).items;
  const fresh = items.find(item => item.subject === title);
  if (fresh === undefined) throw new Error(`raising ${key} made no item`);
  ids[key] = fresh.id;
};

/** A made-up recommendation with its reason, and the question in words, as a ferret writes them. */
const asking = (question: string, decision: string, why: string): Record<string, unknown> => ({
  howToResolve: question,
  recommendation: { decision, why },
});

const opts = (...labels: string[]) => ({ kind: 'multiple-choice', options: labels.map(label => ({ label })) });

/**
 * What the machine holds of one item: whether it is answered (it sits once on the resolved list) and whether it is still open.
 * "Exactly once" is the daemon's: a second answer to a closed item is refused, and the undo hold's own unit tests count the sends.
 */
const stateOf = async (key: string): Promise<{ applied: number; open: boolean }> => {
  const board = JSON.parse((await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda`)).text) as {
    items: { id: string }[];
    resolved?: { id: string }[];
  };
  return {
    applied: (board.resolved ?? []).filter(item => item.id === ids[key]).length,
    open: board.items.some(item => item.id === ids[key]),
  };
};

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  // Raised in this order, all the same urgency: the deck takes them oldest first.
  await raise(
    'a',
    'Where the holiday photos live',
    opts('Home server', 'Cloud folder', 'Both'),
    asking(
      'Which place should the 2,140 holiday photos move to before Friday?',
      'Home server',
      'it is free and ready today.',
    ),
  );
  await raise(
    'b',
    'Which day for the picnic',
    opts('Saturday', 'Sunday'),
    asking('Which day should the picnic be on?', 'Saturday', 'the forecast is dry.'),
  );
  await raise(
    'c',
    'Who brings the lemonade',
    opts('Mia', 'Ravi', 'Noor'),
    asking('Who should bring the lemonade?', 'Ravi', 'he has the big jug.'),
  );
  await raise('p', 'Let the ferret install the photo tool', { kind: 'permission' });
  await raise(
    'q',
    'Colour for the garden door',
    opts('Green', 'Blue'),
    asking('Which colour should the garden door be?', 'Green', 'it matches the hedge.'),
  );
  await raise('s', 'Name for the big tent', opts('Red', 'Yellow'));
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
  await world?.stop();
});

const agendaUrl = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;

let cdp: CDPSession;
const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: y ?? 0 }] });

/** A finger drag from the middle of `selector` by (dx, dy); `release: false` leaves the finger down. */
const drag = async (selector: string, dx: number, dy: number, release = true): Promise<void> => {
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) throw new Error(`nothing to drag: ${selector}`);
  // The head's title is a button across the row, so its bare part is the padding at the left edge: that is where a finger can pull.
  const x = selector === HEAD ? box.x + 5 : box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await touch('touchStart', x, y);
  for (let step = 1; step <= 10; step += 1) await touch('touchMove', x + (dx * step) / 10, y + (dy * step) / 10);
  if (release) await touch('touchEnd');
};

const title = async (): Promise<string> =>
  (await page.locator('[data-deck] [data-ask-page] h1').first().innerText()).trim();
const count = async (): Promise<string> => (await page.locator('[data-deck-count]').innerText()).trim();
/** The head of the card: the one part that does not scroll, so a pull up or down on it is ours. */
const HEAD = '[data-deck] .fy-ask-head';
/** The meta line under the head: a place in the body that is no control. */
/** The real scrolling body: the "what this is about" text. A sideways swipe from here is the common one. */
const BODY = '[data-deck] [data-ask-why]';

const sleep = (ms: number) => page.waitForTimeout(ms);

/** Closes the first-run banners ("Connected", "Notifications are off") so a picture shows the deck, not them. */
const closeBanners = async (): Promise<void> => {
  const naming = page.getByRole('button', { name: 'Not now' });
  if ((await naming.count()) > 0 && (await naming.first().isVisible()))
    await naming
      .first()
      .click()
      .catch(() => undefined);
  for (let round = 0; round < 4; round += 1) {
    const close = page.locator('button[aria-label^="Dismiss" i], button[aria-label^="Close" i]').first();
    if ((await close.count()) === 0 || !(await close.isVisible())) return;
    await close.click().catch(() => undefined);
    await sleep(300);
  }
};

test('a real touch drag sorts the deck', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.goto(agendaUrl());
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 90_000 });
  await sleep(3_000);
  await closeBanners();
  await page.locator('[data-sort-quickly]').click();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(2_000);
  expect(await title()).toBe('Where the holiday photos live');
  expect(await count()).toBe('1 of 6');
  if (shots !== undefined) await page.screenshot({ path: `${shots}/deck-390.jpg`, type: 'jpeg', quality: 80 });

  // The finger says what letting go does: a real swipe to the right, and a real pull down, each shown under the card.
  await drag(BODY, 90, 0, false);
  await sleep(300);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/deck-swipe-right-390.jpg`, type: 'jpeg', quality: 80 });
  await touch('touchEnd');
  await sleep(500);
  expect(await title()).toBe('Where the holiday photos live');
  await drag(HEAD, 0, 90, false);
  await sleep(300);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/deck-pull-down-390.jpg`, type: 'jpeg', quality: 80 });
  await touch('touchEnd');
  await sleep(500);
  expect(await title()).toBe('Where the holiday photos live');

  // → on three options is the third answer. It is HELD: nothing reaches the machine, and Undo takes it back.
  await drag(BODY, 200, 0);
  await page.locator('[data-deck-undo]').waitFor({ timeout: 10_000 });
  expect(await count()).toBe('2 of 6');
  expect(await stateOf('a')).toEqual({ applied: 0, open: true });
  await page.locator('[data-deck-undo-button]').click();
  await sleep(6_500);
  expect(await title()).toBe('Where the holiday photos live');
  expect(await stateOf('a')).toEqual({ applied: 0, open: true });

  // The same swipe again, left alone past the window: one answer, once.
  await drag(BODY, 200, 0);
  await page.locator('[data-deck-undo]').waitFor({ timeout: 10_000 });
  await sleep(7_000);
  expect(await stateOf('a')).toEqual({ applied: 1, open: false });

  // ↓ is Skip: the next card, nothing sent, the item stays open.
  expect(await title()).toBe('Which day for the picnic');
  await drag(HEAD, 0, 200);
  await sleep(800);
  expect(await title()).toBe('Who brings the lemonade');
  expect(await stateOf('b')).toEqual({ applied: 0, open: true });

  // Skip the last plain one too, to reach the approval.
  await drag(HEAD, 0, 200);
  await sleep(800);
  expect(await title()).toBe('Let the ferret install the photo tool');
  if (shots !== undefined) await page.screenshot({ path: `${shots}/deck-approval-390.jpg`, type: 'jpeg', quality: 80 });
  // A swipe on an approval sends none, every way.
  for (const [dx, dy] of [
    [200, 0],
    [-200, 0],
  ] as const) {
    await drag(BODY, dx, dy);
    await sleep(800);
    expect(await title()).toBe('Let the ferret install the photo tool');
  }
  await drag(HEAD, 0, -200);
  await sleep(800);
  expect(await title()).toBe('Let the ferret install the photo tool');
  expect(await stateOf('p')).toEqual({ applied: 0, open: true });
  expect(await page.locator('[data-deck-undo]').count()).toBe(0);
  await drag(HEAD, 0, 200);
  await sleep(800);
  expect(await title()).toBe('Colour for the garden door');

  // X inside the undo window sends exactly one.
  await drag(BODY, -200, 0);
  await page.locator('[data-deck-undo]').waitFor({ timeout: 10_000 });
  expect(await title()).toBe('Name for the big tent');
  expect(await stateOf('q')).toEqual({ applied: 0, open: true });
  await page.locator('[data-deck] [data-ask-close]').first().click();
  await sleep(4_000);
  expect(await stateOf('q')).toEqual({ applied: 1, open: false });
  // Nothing else was sent by all of this.
  expect(await stateOf('b')).toEqual({ applied: 0, open: true });
  expect(await stateOf('c')).toEqual({ applied: 0, open: true });
  expect(await stateOf('p')).toEqual({ applied: 0, open: true });
});

test('an item rewritten in the middle of a drag sends nothing', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  cdp ??= await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await raise('r', 'Which snack for the trip', opts('Apples', 'Pears', 'Plums'));
  await page.goto(agendaUrl());
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 90_000 });
  await page.locator('[data-sort-quickly]').click();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  // Next, Next, Next: the three items left over from the first test, then the new one.
  for (let step = 0; step < 8 && (await title()) !== 'Which snack for the trip'; step += 1) {
    await page.locator('[data-ask-skip]').click();
    await sleep(700);
  }
  expect(await title()).toBe('Which snack for the trip');
  // The finger goes down and moves right; meanwhile the ferret rewrites the question under it.
  await drag(BODY, 200, 0, false);
  // The ferret rewrites the whole document: the same words, other choices behind the same keys.
  const read = await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda/${ids.r}/document`);
  expect(read.status, read.text.slice(0, 300)).toBe(200);
  const { document } = JSON.parse(read.text) as { document: Record<string, unknown> };
  const rewritten = JSON.parse(
    JSON.stringify(document).replaceAll('Apples', 'Figs').replaceAll('Pears', 'Dates').replaceAll('Plums', 'Grapes'),
  );
  const edited = await asTalk('PUT', `/v1/ferrets/${TALK_FERRET}/agenda/${ids.r}`, rewritten);
  expect(edited.status, edited.text.slice(0, 300)).toBe(200);
  await page.locator('[data-answer="choice-2"]').filter({ hasText: 'Grapes' }).waitFor({ timeout: 30_000 });
  await touch('touchEnd');
  await sleep(1_000);
  expect(await page.locator('[data-deck-undo]').count()).toBe(0);
  expect(await title()).toBe('Which snack for the trip');
  await sleep(7_000);
  expect(await stateOf('r')).toEqual({ applied: 0, open: true });
});

for (const size of [
  { name: 'fold', width: 720, height: 900, touch: true },
  { name: '1280', width: 1280, height: 800, touch: false },
] as const)
  test(`picture at ${size.name}`, async () => {
    if (shots === undefined) return;
    await page.setViewportSize({ width: size.width, height: size.height });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: size.touch });
    await page.goto(agendaUrl());
    await page.locator('[data-sort-quickly]').waitFor({ timeout: 90_000 });
    await sleep(3_000);
    await closeBanners();
    await page.locator('[data-sort-quickly]').click();
    await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
    await sleep(2_000);
    await page.screenshot({ path: `${shots}/deck-${size.name}.jpg`, type: 'jpeg', quality: 80 });
    expect(true).toBe(true);
  });
