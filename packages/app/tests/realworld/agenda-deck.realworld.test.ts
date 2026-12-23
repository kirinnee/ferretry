/**
 * SORT QUICKLY IN A REAL BROWSER, over the real daemon: a real touch drag (Chrome's own touch events) on the card deck.
 *
 * - a swipe NEVER answers: left is Skip (nothing sent, the item stays open), right is Later (a snooze, sent at once, with Undo and Change);
 * - a pressed answer is sent at once and the card leaves by itself;
 * - a drag that starts on a button does nothing; a card rewritten under the finger is not put off.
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
const stateOf = async (key: string): Promise<{ applied: number; open: boolean; snoozed: boolean }> => {
  const board = JSON.parse((await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda`)).text) as {
    items: { id: string }[];
    resolved?: { id: string }[];
  };
  const item = board.items.find(each => each.id === ids[key]);
  return {
    applied: (board.resolved ?? []).filter(each => each.id === ids[key]).length,
    open: item !== undefined,
    snoozed: item !== undefined && /snooz/iu.test(JSON.stringify(item)),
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
  // A field that had the keyboard may have scrolled the page: the place to put the finger is brought back into view first.
  await page.locator(selector).first().scrollIntoViewIfNeeded();
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) throw new Error(`nothing to drag: ${selector}`);
  const x = box.x + box.width / 2;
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
  // The machine-name card above the page: "Save name" keeps the host name and closes it.
  const save = page.locator('button:has-text("Save name")').first();
  if ((await save.count()) > 0) {
    await save.click({ timeout: 5_000 }).catch(() => undefined);
    await sleep(500);
  }
  for (let round = 0; round < 4; round += 1) {
    const close = page.locator('button[aria-label^="Dismiss" i], button[aria-label^="Close" i]').first();
    if ((await close.count()) === 0 || !(await close.isVisible())) return;
    await close.click().catch(() => undefined);
    await sleep(300);
  }
};

const laterBar = () => page.locator('[data-deck-later]');

test('a real touch swipe only skips or puts off, and a pressed answer leaves by itself', async () => {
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

  // The finger says what letting go does, and a short drag does nothing.
  await drag(BODY, -90, 0, false);
  await sleep(300);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/deck-swipe-left-390.jpg`, type: 'jpeg', quality: 80 });
  await touch('touchEnd');
  await sleep(500);
  await drag(BODY, 90, 0, false);
  await sleep(300);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/deck-swipe-right-390.jpg`, type: 'jpeg', quality: 80 });
  await touch('touchEnd');
  await sleep(500);
  expect(await title()).toBe('Where the holiday photos live');
  expect(await stateOf('a')).toEqual({ applied: 0, open: true, snoozed: false });

  // A drag that starts on an answer button does nothing: the item stays, nothing is sent.
  await drag('[data-deck] [data-answer="choice-0"]', 200, 0);
  await sleep(500);
  expect(await title()).toBe('Where the holiday photos live');
  expect(await stateOf('a')).toEqual({ applied: 0, open: true, snoozed: false });

  // A touch that starts at the very edge of the screen is the phone's own back gesture: left alone.
  await touch('touchStart', 8, 500);
  for (let step = 1; step <= 10; step += 1) await touch('touchMove', 8 + step * 25, 500);
  await touch('touchEnd');
  await sleep(500);
  expect(await title()).toBe('Where the holiday photos live');

  // Words typed on this card stay with it: the next card's box is empty, and they are back when this card is.
  const box = page
    .locator(
      '[data-deck] [data-ask-reply] textarea, [data-deck] [data-ask-reply] [contenteditable="true"], [data-deck] [data-ask-reply] [role="textbox"]',
    )
    .first();
  await box.click();
  await page.keyboard.type('Words for the photos card only');
  // While the field has the keyboard a swipe is refused: the card stays.
  await drag(BODY, -200, 0);
  await sleep(600);
  expect(await title()).toBe('Where the holiday photos live');
  // While a field has the keyboard no swipe starts: the owner taps away first.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await sleep(300);

  // ← is Skip: nothing is sent, the item stays open, the next card.
  await drag(BODY, -200, 0);
  await sleep(800);
  expect(await title()).toBe('Which day for the picnic');
  expect(
    (
      (await page
        .locator(
          '[data-deck] [data-ask-reply] textarea, [data-deck] [data-ask-reply] [contenteditable="true"], [data-deck] [data-ask-reply] [role="textbox"]',
        )
        .first()
        .evaluate(node => (node instanceof HTMLTextAreaElement ? node.value : (node.textContent ?? '')))) ?? ''
    ).trim(),
  ).toBe('');
  expect(await count()).toBe('2 of 6');
  expect(await stateOf('a')).toEqual({ applied: 0, open: true, snoozed: false });

  // Pulling down only scrolls: the card does not move on.
  await drag(HEAD, 0, 200);
  await sleep(500);
  expect(await title()).toBe('Which day for the picnic');

  // → is Later: sent at once, once. Undo brings the card back and the machine has it open again.
  await drag(BODY, 200, 0);
  await laterBar().waitFor({ timeout: 10_000 });
  await sleep(1_500);
  expect(await laterBar().innerText()).toContain('Back at');
  expect(await title()).toBe('Who brings the lemonade');
  expect(await stateOf('b')).toEqual({ applied: 0, open: true, snoozed: true });
  if (shots !== undefined) await page.screenshot({ path: `${shots}/deck-later-390.jpg`, type: 'jpeg', quality: 80 });
  await page.locator('[data-deck-undo-button]').click();
  await page.waitForFunction(() => document.querySelector('[data-deck-later]') === null);
  await sleep(1_500);
  expect(await title()).toBe('Which day for the picnic');
  expect(await stateOf('b')).toEqual({ applied: 0, open: true, snoozed: false });

  // Later again, then Change to an hour: still put off, once.
  await drag(BODY, 200, 0);
  await laterBar().waitFor({ timeout: 10_000 });
  await sleep(1_500);
  await page.locator('[data-deck-change]').click();
  await page.locator('[data-deck-change-row] button', { hasText: '1 hour' }).click();
  await sleep(1_500);
  expect(await stateOf('b')).toEqual({ applied: 0, open: true, snoozed: true });

  // A pressed answer goes out at once and the card leaves by itself: "With your ferret: …", the next card, no page between.
  expect(await title()).toBe('Who brings the lemonade');
  await page.locator('[data-deck] [data-answer="choice-1"]').click();
  await page.locator('[data-deck-sent]').waitFor({ timeout: 20_000 });
  expect(await page.locator('[data-deck-sent]').innerText()).toBe('With your ferret: Ravi');
  expect((await stateOf('c')).applied).toBe(1);
  expect(await title()).toBe('Let the ferret install the photo tool');

  // An approval: ← sends nothing (Skip), → is only a Later.
  await sleep(1_000);
  if (shots !== undefined) await page.screenshot({ path: `${shots}/deck-approval-390.jpg`, type: 'jpeg', quality: 80 });
  await drag(BODY, 200, 0);
  await laterBar().waitFor({ timeout: 10_000 });
  await sleep(1_500);
  expect(await stateOf('p')).toEqual({ applied: 0, open: true, snoozed: true });
  await page.locator('[data-deck-undo-button]').click();
  await sleep(1_500);
  expect(await stateOf('p')).toEqual({ applied: 0, open: true, snoozed: false });
  await drag(BODY, -200, 0);
  await sleep(800);
  expect(await stateOf('p')).toEqual({ applied: 0, open: true, snoozed: false });
  expect(await title()).toBe('Colour for the garden door');

  // X goes back to the list.
  await page.locator('[data-deck] [data-deck-close]').click();
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 20_000 });
});

test('an item rewritten in the middle of a drag is not put off', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await raise('r', 'Fruit for the picnic', opts('Apples', 'Pears', 'Plums'));
  await page.goto(agendaUrl());
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 90_000 });
  await page.locator('[data-sort-quickly]').click();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(2_000);
  for (let step = 0; step < 8 && (await title()) !== 'Fruit for the picnic'; step += 1) {
    await drag(BODY, -200, 0);
    await sleep(500);
  }
  expect(await title()).toBe('Fruit for the picnic');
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
  expect(await laterBar().count()).toBe(0);
  expect(await title()).toBe('Fruit for the picnic');
  expect(await stateOf('r')).toEqual({ applied: 0, open: true, snoozed: false });
  expect(await page.locator('[data-deck-notice]').innerText()).toContain('This changed');
});

/** An agenda object (a topic's round), raised as a ferret does, whose current round is `action`. */
const raiseAgenda = async (key: string, title: string, action: Record<string, unknown>): Promise<void> => {
  const topic = await asTalk('POST', '/v1/topics', {
    topic: { title: `${title} topic`, premise: 'p', context: '', tabs: [] },
  });
  expect(topic.status, topic.text.slice(0, 300)).toBe(200);
  const topicId = (JSON.parse(topic.text) as { id: string }).id;
  const made = await asTalk('POST', '/v1/agendas', {
    agenda: {
      title,
      topic: topicId,
      premise: 'The family trip is almost planned.',
      context: '',
      whereWeAre: 'Waiting on you.',
      rounds: [{ action, after: 'The plan goes on.' }],
      links: { tasks: [], artifacts: [] },
    },
    urgency: 1,
  });
  expect(made.status, made.text.slice(0, 300)).toBe(200);
  ids[key] = (JSON.parse(made.text) as { id: string }).id;
};

let lastAgenda = '';
const agendaSnoozed = async (key: string): Promise<boolean> => {
  const read = await asTalk('GET', `/v1/agendas/${ids[key]}`);
  expect(read.status, read.text.slice(0, 300)).toBe(200);
  lastAgenda = read.text.slice(0, 600);
  return /snooz/iu.test(read.text);
};

test('Later works on an agenda round (a choice and a got-it); Undo wakes it; Change is a second later', async () => {
  await raiseAgenda('g1', 'Pick the trip month', {
    type: 'choice',
    options: [
      { id: 'june', label: 'June' },
      { id: 'july', label: 'July' },
    ],
    recommended: 'june',
    why: 'It is dry.',
  });
  await raiseAgenda('g2', 'The tent is booked', { type: 'got-it' });
  await page.setViewportSize({ width: 390, height: 844 });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.goto(agendaUrl());
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 90_000 });
  await page.locator('[data-sort-quickly]').click();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(2_000);
  for (const [key, name] of [
    ['g1', 'Pick the trip month'],
    ['g2', 'The tent is booked'],
  ] as const) {
    for (let step = 0; step < 12 && (await title()) !== name; step += 1) {
      await sleep(700);
      await drag('[data-deck] [data-ask-why], [data-deck] [data-agenda-after], [data-deck] [data-agenda-round] p, [data-deck] [data-agenda-round] h2', -200, 0);
      await sleep(700);
    }
    expect(await title()).toBe(name);
    await sleep(700);
    await drag('[data-deck] [data-ask-why], [data-deck] [data-agenda-after], [data-deck] [data-agenda-round] p, [data-deck] [data-agenda-round] h2', 200, 0);
    await laterBar().waitFor({ timeout: 10_000 });
    await sleep(1_500);
    expect(
      await agendaSnoozed(key),
      `${key} snoozed? notice=${await page.locator('[data-deck-notice]').allInnerTexts()} read=${lastAgenda}`,
    ).toBe(true);
    await page.locator('[data-deck-change]').click();
    await page.locator('[data-deck-change-row] button', { hasText: '1 hour' }).click();
    await sleep(1_500);
    expect(await agendaSnoozed(key), `${key} still snoozed after Change`).toBe(true);
    await page.locator('[data-deck-undo-button]').click();
    await sleep(2_000);
    expect(await agendaSnoozed(key), `${key} woken`).toBe(false);
    expect(await title()).toBe(name);
  }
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
  });await drag('[data-deck] [data-ask-why], [data-deck] [data-agenda-after], [data-deck] [data-agenda-round] p, [data-deck] [data-agenda-round] h2', -200, 0);REAL BROWSER, over the real daemon: a real touch drag (Chrome's own touch events) on the card deck.
 *
 * - a swipe NEVER answers: left is Skip (nothing sent, the item stays open), right is Later (a snooze, sent at once, with Undo and Change);
 * - a pressed answer is sent at once and the card leaves by itself;
 * - a drag that starts on a button does nothing; a card rewritten under the finger is not put off.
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
const stateOf = async (key: string): Promise<{ applied: number; open: boolean; snoozed: boolean }> => {
  const board = JSON.parse((await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda`)).text) as {
    items: { id: string }[];
    resolved?: { id: string }[];
  };
  const item = board.items.find(each => each.id === ids[key]);
  return {
    applied: (board.resolved ?? []).filter(each => each.id === ids[key]).length,
    open: item !== undefined,
    snoozed: item !== undefined && /snooz/iu.test(JSON.stringify(item)),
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
  // A field that had the keyboard may have scrolled the page: the place to put the finger is brought back into view first.
  await page.locator(selector).first().scrollIntoViewIfNeeded();
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) throw new Error(`nothing to drag: ${selector}`);
  const x = box.x + box.width / 2;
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
  // The machine-name card above the page: "Save name" keeps the host name and closes it.
  const save = page.locator('button:has-text("Save name")').first();
  if ((await save.count()) > 0) {
    await save.click({ timeout: 5_000 }).catch(() => undefined);
    await sleep(500);
  }
  for (let round = 0; round < 4; round += 1) {
    const close = page.locator('button[aria-label^="Dismiss" i], button[aria-label^="Close" i]').first();
    if ((await close.count()) === 0 || !(await close.isVisible())) return;
    await close.click().catch(() => undefined);
    await sleep(300);
  }
};

const laterBar = () => page.locator('[data-deck-later]');

test('a real touch swipe only skips or puts off, and a pressed answer leaves by itself', async () => {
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

  // The finger says what letting go does, and a short drag does nothing.
  await drag(BODY, -90, 0, false);
  await sleep(300);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/deck-swipe-left-390.jpg`, type: 'jpeg', quality: 80 });
  await touch('touchEnd');
  await sleep(500);
  await drag(BODY, 90, 0, false);
  await sleep(300);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/deck-swipe-right-390.jpg`, type: 'jpeg', quality: 80 });
  await touch('touchEnd');
  await sleep(500);
  expect(await title()).toBe('Where the holiday photos live');
  expect(await stateOf('a')).toEqual({ applied: 0, open: true, snoozed: false });

  // A drag that starts on an answer button does nothing: the item stays, nothing is sent.
  await drag('[data-deck] [data-answer="choice-0"]', 200, 0);
  await sleep(500);
  expect(await title()).toBe('Where the holiday photos live');
  expect(await stateOf('a')).toEqual({ applied: 0, open: true, snoozed: false });

  // A touch that starts at the very edge of the screen is the phone's own back gesture: left alone.
  await touch('touchStart', 8, 500);
  for (let step = 1; step <= 10; step += 1) await touch('touchMove', 8 + step * 25, 500);
  await touch('touchEnd');
  await sleep(500);
  expect(await title()).toBe('Where the holiday photos live');

  // Words typed on this card stay with it: the next card's box is empty, and they are back when this card is.
  const box = page
    .locator(
      '[data-deck] [data-ask-reply] textarea, [data-deck] [data-ask-reply] [contenteditable="true"], [data-deck] [data-ask-reply] [role="textbox"]',
    )
    .first();
  await box.click();
  await page.keyboard.type('Words for the photos card only');
  // While the field has the keyboard a swipe is refused: the card stays.
  await drag(BODY, -200, 0);
  await sleep(600);
  expect(await title()).toBe('Where the holiday photos live');
  // While a field has the keyboard no swipe starts: the owner taps away first.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await sleep(300);

  // ← is Skip: nothing is sent, the item stays open, the next card.
  await drag(BODY, -200, 0);
  await sleep(800);
  expect(await title()).toBe('Which day for the picnic');
  expect(
    (
      (await page
        .locator(
          '[data-deck] [data-ask-reply] textarea, [data-deck] [data-ask-reply] [contenteditable="true"], [data-deck] [data-ask-reply] [role="textbox"]',
        )
        .first()
        .evaluate(node => (node instanceof HTMLTextAreaElement ? node.value : (node.textContent ?? '')))) ?? ''
    ).trim(),
  ).toBe('');
  expect(await count()).toBe('2 of 6');
  expect(await stateOf('a')).toEqual({ applied: 0, open: true, snoozed: false });

  // Pulling down only scrolls: the card does not move on.
  await drag(HEAD, 0, 200);
  await sleep(500);
  expect(await title()).toBe('Which day for the picnic');

  // → is Later: sent at once, once. Undo brings the card back and the machine has it open again.
  await drag(BODY, 200, 0);
  await laterBar().waitFor({ timeout: 10_000 });
  await sleep(1_500);
  expect(await laterBar().innerText()).toContain('Back at');
  expect(await title()).toBe('Who brings the lemonade');
  expect(await stateOf('b')).toEqual({ applied: 0, open: true, snoozed: true });
  if (shots !== undefined) await page.screenshot({ path: `${shots}/deck-later-390.jpg`, type: 'jpeg', quality: 80 });
  await page.locator('[data-deck-undo-button]').click();
  await page.waitForFunction(() => document.querySelector('[data-deck-later]') === null);
  await sleep(1_500);
  expect(await title()).toBe('Which day for the picnic');
  expect(await stateOf('b')).toEqual({ applied: 0, open: true, snoozed: false });

  // Later again, then Change to an hour: still put off, once.
  await drag(BODY, 200, 0);
  await laterBar().waitFor({ timeout: 10_000 });
  await sleep(1_500);
  await page.locator('[data-deck-change]').click();
  await page.locator('[data-deck-change-row] button', { hasText: '1 hour' }).click();
  await sleep(1_500);
  expect(await stateOf('b')).toEqual({ applied: 0, open: true, snoozed: true });

  // A pressed answer goes out at once and the card leaves by itself: "With your ferret: …", the next card, no page between.
  expect(await title()).toBe('Who brings the lemonade');
  await page.locator('[data-deck] [data-answer="choice-1"]').click();
  await page.locator('[data-deck-sent]').waitFor({ timeout: 20_000 });
  expect(await page.locator('[data-deck-sent]').innerText()).toBe('With your ferret: Ravi');
  expect((await stateOf('c')).applied).toBe(1);
  expect(await title()).toBe('Let the ferret install the photo tool');

  // An approval: ← sends nothing (Skip), → is only a Later.
  await sleep(1_000);
  if (shots !== undefined) await page.screenshot({ path: `${shots}/deck-approval-390.jpg`, type: 'jpeg', quality: 80 });
  await drag(BODY, 200, 0);
  await laterBar().waitFor({ timeout: 10_000 });
  await sleep(1_500);
  expect(await stateOf('p')).toEqual({ applied: 0, open: true, snoozed: true });
  await page.locator('[data-deck-undo-button]').click();
  await sleep(1_500);
  expect(await stateOf('p')).toEqual({ applied: 0, open: true, snoozed: false });
  await drag(BODY, -200, 0);
  await sleep(800);
  expect(await stateOf('p')).toEqual({ applied: 0, open: true, snoozed: false });
  expect(await title()).toBe('Colour for the garden door');

  // X goes back to the list.
  await page.locator('[data-deck] [data-deck-close]').click();
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 20_000 });
});

test('an item rewritten in the middle of a drag is not put off', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await raise('r', 'Fruit for the picnic', opts('Apples', 'Pears', 'Plums'));
  await page.goto(agendaUrl());
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 90_000 });
  await page.locator('[data-sort-quickly]').click();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(2_000);
  for (let step = 0; step < 8 && (await title()) !== 'Fruit for the picnic'; step += 1) {
    await drag(BODY, -200, 0);
    await sleep(500);
  }
  expect(await title()).toBe('Fruit for the picnic');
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
  expect(await laterBar().count()).toBe(0);
  expect(await title()).toBe('Fruit for the picnic');
  expect(await stateOf('r')).toEqual({ applied: 0, open: true, snoozed: false });
  expect(await page.locator('[data-deck-notice]').innerText()).toContain('This changed');
});

/** An agenda object (a topic's round), raised as a ferret does, whose current round is `action`. */
const raiseAgenda = async (key: string, title: string, action: Record<string, unknown>): Promise<void> => {
  const topic = await asTalk('POST', '/v1/topics', {
    topic: { title: `${title} topic`, premise: 'p', context: '', tabs: [] },
  });
  expect(topic.status, topic.text.slice(0, 300)).toBe(200);
  const topicId = (JSON.parse(topic.text) as { id: string }).id;
  const made = await asTalk('POST', '/v1/agendas', {
    agenda: {
      title,
      topic: topicId,
      premise: 'The family trip is almost planned.',
      context: '',
      whereWeAre: 'Waiting on you.',
      rounds: [{ action, after: 'The plan goes on.' }],
      links: { tasks: [], artifacts: [] },
    },
    urgency: 1,
  });
  expect(made.status, made.text.slice(0, 300)).toBe(200);
  ids[key] = (JSON.parse(made.text) as { id: string }).id;
};

let lastAgenda = '';
const agendaSnoozed = async (key: string): Promise<boolean> => {
  const read = await asTalk('GET', `/v1/agendas/${ids[key]}`);
  expect(read.status, read.text.slice(0, 300)).toBe(200);
  lastAgenda = read.text.slice(0, 600);
  return /snooz/iu.test(read.text);
};

test('Later works on an agenda round (a choice and a got-it); Undo wakes it; Change is a second later', async () => {
  await raiseAgenda('g1', 'Pick the trip month', {
    type: 'choice',
    options: [
      { id: 'june', label: 'June' },
      { id: 'july', label: 'July' },
    ],
    recommended: 'june',
    why: 'It is dry.',
  });
  await raiseAgenda('g2', 'The tent is booked', { type: 'got-it' });
  await page.setViewportSize({ width: 390, height: 844 });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.goto(agendaUrl());
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 90_000 });
  await page.locator('[data-sort-quickly]').click();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(2_000);
  for (const [key, name] of [
    ['g1', 'Pick the trip month'],
    ['g2', 'The tent is booked'],
  ] as const) {
    for (let step = 0; step < 12 && (await title()) !== name; step += 1) {
      await sleep(700);
      await drag('[data-deck] [data-ask-why], [data-deck] [data-agenda-after], [data-deck] [data-agenda-round] p, [data-deck] [data-agenda-round] h2', -200, 0);
      await sleep(700);
    }
    expect(await title()).toBe(name);
    await sleep(700);
    await drag('[data-deck] [data-ask-why], [data-deck] [data-agenda-after], [data-deck] [data-agenda-round] p, [data-deck] [data-agenda-round] h2', 200, 0);
    await laterBar().waitFor({ timeout: 10_000 });
    await sleep(1_500);
    expect(
      await agendaSnoozed(key),
      `${key} snoozed? notice=${await page.locator('[data-deck-notice]').allInnerTexts()} read=${lastAgenda}`,
    ).toBe(true);
    await page.locator('[data-deck-change]').click();
    await page.locator('[data-deck-change-row] button', { hasText: '1 hour' }).click();
    await sleep(1_500);
    expect(await agendaSnoozed(key), `${key} still snoozed after Change`).toBe(true);
    await page.locator('[data-deck-undo-button]').click();
    await sleep(2_000);
    expect(await agendaSnoozed(key), `${key} woken`).toBe(false);
    expect(await title()).toBe(name);
  }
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
