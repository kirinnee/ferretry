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
  // A named machine is never asked for a name, and its host name shows nowhere in a picture.
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  const named = await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
  if (named.status !== 200)
    throw new Error('naming the machine answered ' + named.status + ': ' + named.text.slice(0, 200));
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

/** While the finger is down: one word in a small pill, wholly inside the side the card leaves free. */
const pillSays = async (word: string): Promise<void> => {
  const pill = page.locator('.fy-deck__pill');
  expect((await pill.innerText()).trim()).toBe(word);
  const at = await pill.boundingBox();
  const card = await page.locator('[data-deck-card]').boundingBox();
  if (at === null || card === null) throw new Error('no pill or no card');
  if (word === 'Skip') expect(at.x).toBeGreaterThanOrEqual(card.x + card.width - 1);
  else expect(at.x + at.width).toBeLessThanOrEqual(card.x + 1);
  expect(at.height).toBeLessThanOrEqual(48);
};

const title = async (): Promise<string> =>
  (await page.locator('[data-deck] [data-ask-page] h1').first().innerText()).trim();
const count = async (): Promise<string> => (await page.locator('[data-deck-count] .sr-only').innerText()).trim();
/** The head of the card: the one part that does not scroll, so a pull up or down on it is ours. */
const HEAD = '[data-deck] .fy-ask-head';
/** The real scrolling body: the name of its first card, whatever that card is. A sideways swipe from here is the common one, and it is no control. */
const BODY = '[data-deck] .fy-ask-sheet h2:visible';

const sleep = (ms: number) => page.waitForTimeout(ms);

/**
 * A BARE CHAT of a ferret with something waiting opens that ferret's first item by itself (173b). The rows below press the way a finger does,
 * so they first SEE it open, then leave it with Escape: the chat shows, and stays the chat (it does not open a second time).
 */
const leaveTheItemThatOpened = async (): Promise<void> => {
  const item = page.locator('[data-ask-page]').first();
  await item.waitFor({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await item.waitFor({ state: 'hidden', timeout: 15_000 });
  await sleep(3_500);
  expect(await item.isVisible().catch(() => false), 'it does not open again').toBe(false);
  expect(new URL(page.url()).pathname, 'the chat of the ferret').toMatch(/\/ferrets\/[^/]+\/chat$/u);
};

/** ONE MESSAGE BOX: the item's own box stands at the foot of its ferret's chat, under the sheet, never in it. */
const ITEM_BOX = '[data-chat-foot="here"][data-ask-reply]';
const itemBox = () =>
  page.locator(`${ITEM_BOX} textarea, ${ITEM_BOX} [contenteditable="true"], ${ITEM_BOX} [role="textbox"]`).first();
const typedIn = async (): Promise<string> =>
  (await itemBox().evaluate(el => (el as HTMLTextAreaElement).value ?? el.textContent ?? '')).trim();

/** Closes the first-run banners ("Connected", "Notifications are off") so a picture shows the deck, not them. */
const closeBanners = async (): Promise<void> => {
  // The machine-name card shows the server host name: it is closed with "Not now" before any picture.
  const card = page
    .getByText('Name this machine')
    .first()
    .locator('xpath=ancestor::*[.//button[normalize-space()="Not now"]][1]')
    .getByRole('button', { name: 'Not now' });
  await card.waitFor({ timeout: 8_000 }).catch(() => undefined);
  if ((await card.count()) > 0) {
    await card.click({ timeout: 5_000 }).catch(() => undefined);
    await sleep(500);
  }
  const stillThere = (await page.getByText('Name this machine').count()) > 0;
  console.log(`NAMEBOX still after Not now: ${stillThere}`);
  if (stillThere)
    await page.evaluate(() => {
      const heading = [...document.querySelectorAll('*')].find(
        node => node.children.length === 0 && node.textContent === 'Name this machine',
      );
      let card: Element | null = heading ?? null;
      while (card?.parentElement && !card.querySelector('button')) card = card.parentElement;
      card?.parentElement?.removeChild(card);
    });
  for (let round = 0; round < 4; round += 1) {
    const close = page.locator('button[aria-label^="Dismiss" i], button[aria-label^="Close" i]').first();
    if ((await close.count()) === 0 || !(await close.isVisible())) return;
    await close.click().catch(() => undefined);
    await sleep(300);
  }
};

/**
 * "Answer quickly" stands as a button in the Inbox's one line. The deck takes the list ONCE, when it opens, and a page just loaded may still
 * show the list this device kept: an item raised a moment ago (`raised`, its title) must stand in the list first, or it waits behind the last card.
 */
const sortQuickly = async (raised?: string): Promise<void> => {
  if (raised !== undefined)
    await page.locator('.fy-ask-row__title', { hasText: raised }).first().waitFor({ timeout: 30_000 });
  await page.locator('[data-answer-quickly]:visible').click();
};

const laterBar = () => page.locator('[data-deck-later]');

test('a real touch swipe only skips or puts off, and a pressed answer leaves by itself', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.goto(agendaUrl());
  await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
  await sleep(3_000);
  await closeBanners();
  await sortQuickly();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(2_000);
  expect(await title()).toBe('Where the holiday photos live');
  expect(await count()).toBe('1 of 6');
  if (shots !== undefined) await page.screenshot({ path: `${shots}/deck-390.jpg`, type: 'jpeg', quality: 80 });

  // On a small phone the item is longer than the screen (the owner, 2026-12-25: "there's no composer and cannot scroll"): its head and its
  // message box stay in sight, and a finger that goes up on the words brings its end above the box and the answers on it.
  await page.setViewportSize({ width: 320, height: 344 });
  await sleep(700);
  const places = () =>
    page.evaluate(() => {
      const at = (node: Element | null | undefined) => {
        const box = node?.getBoundingClientRect();
        return box === undefined ? null : { top: Math.round(box.top), bottom: Math.round(box.bottom) };
      };
      return {
        screen: window.innerHeight,
        head: at(document.querySelector('[data-deck] .fy-ask-head')),
        box: at(document.querySelector('[data-deck] [data-ask-reply]')),
        last: at([...document.querySelectorAll('[data-deck] .fy-ask-sheet :is(p, li, .fy-ask-choice)')].at(-1)),
      };
    });
  const before = await places();
  if (before.box === null || before.last === null || before.head === null) throw new Error('the item is not drawn');
  expect(before.head.bottom - before.head.top, 'one line of head').toBeLessThanOrEqual(56);
  // 52 px of answers, and the box as in the chat: the words, its buttons under them, and the row of readouts (160 px).
  expect(before.box.bottom - before.box.top, 'one row of answers and the message box').toBeLessThanOrEqual(212);
  expect(before.box.bottom, 'the message box is on the screen').toBeLessThanOrEqual(before.screen);
  expect(before.last.bottom, 'the item is longer than its place').toBeGreaterThan(before.box.top);
  for (let pull = 0; pull < 4; pull += 1) {
    const from = before.box.top - 30;
    await touch('touchStart', 150, from);
    // A thumb: up, and a little sideways.
    for (let step = 1; step <= 10; step += 1) await touch('touchMove', 150 + step * 2, from - step * 14);
    await touch('touchEnd');
    await sleep(500);
  }
  const after = await places();
  expect(after.last?.bottom, 'the end of the item is above the message box').toBeLessThanOrEqual(after.box?.top ?? 0);
  expect({ head: after.head, box: after.box }, 'the head and the box did not move').toEqual({
    head: before.head,
    box: before.box,
  });
  expect(await title()).toBe('Where the holiday photos live');
  await page.setViewportSize({ width: 390, height: 844 });
  await sleep(700);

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
  await drag(BODY, -200, 0, false);
  await pillSays('Skip');
  await touch('touchEnd');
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
  await drag(BODY, 200, 0, false);
  await pillSays('Later');
  await touch('touchEnd');
  await laterBar().waitFor({ timeout: 10_000 });
  await sleep(1_500);
  expect(await laterBar().innerText()).toMatch(/back at/iu);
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

  // A pressed answer goes out at once and the card leaves by itself: "Answered: …", the next card, no page between.
  expect(await title()).toBe('Who brings the lemonade');
  await page.locator('[data-deck] [data-answer="choice-1"]').click();
  await page.locator('[data-deck-sent]').waitFor({ timeout: 20_000 });
  expect(await page.locator('[data-deck-sent]').innerText()).toBe('Answered: Ravi');
  // The card does not wait for the machine: the answer arrives behind it.
  await sleep(1_500);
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
  await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 20_000 });
});

test('an item rewritten in the middle of a drag is not put off', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await raise('r', 'Fruit for the picnic', opts('Apples', 'Pears', 'Plums'));
  await page.goto(agendaUrl());
  await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
  await sortQuickly('Fruit for the picnic');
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
    JSON.stringify(document)
      .replaceAll('Apples', 'Figs')
      .replaceAll('Pears', 'Dates')
      .replaceAll('Plums', 'Grapes')
      // The machine refuses a rewrite whose words are the old ones.
      .replaceAll('Made-up words for a picture of the deck.', 'Other made-up words for a picture of the deck.')
      .replaceAll('The family trip is almost planned.', 'The family trip is planned.')
      .replaceAll('Nothing else waits on it.', 'The shop closes at noon.'),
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
  await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
  await sortQuickly('The tent is booked');
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(2_000);
  for (const [key, name] of [
    ['g1', 'Pick the trip month'],
    ['g2', 'The tent is booked'],
  ] as const) {
    for (let step = 0; step < 12 && (await title()) !== name; step += 1) {
      await sleep(700);
      await drag(BODY, -200, 0);
      await sleep(700);
    }
    expect(await title()).toBe(name);
    await sleep(700);
    await drag(BODY, 200, 0);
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
    await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
    await sleep(3_000);
    await closeBanners();
    await sortQuickly();
    await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
    await sleep(2_000);
    await page.screenshot({ path: `${shots}/deck-${size.name}.jpg`, type: 'jpeg', quality: 80 });
    expect(true).toBe(true);
  });

/** The ask as the machine holds it (the owner's list read), found by its title. */
const askOnMachine = async (askTitle: string): Promise<{ state?: string } | undefined> => {
  const read = await world.adminCall('GET', '/v1/agenda/asks');
  expect(read.status, read.text.slice(0, 200)).toBe(200);
  const find = (value: unknown): { state?: string } | undefined => {
    if (typeof value !== 'object' || value === null) return undefined;
    if ((value as { title?: unknown }).title === askTitle) return value as { state?: string };
    for (const inner of Object.values(value)) {
      const found = find(inner);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return find(JSON.parse(read.text));
};

const hex = (n: number): string => Array.from({ length: n }, (_, i) => ((i * 7 + 3) % 16).toString(16)).join('');

/** Opens the Inbox with banners closed and waits for the row with this title. */
const inboxRow = async (rowTitle: string) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(agendaUrl());
  await page.locator('[data-ask]').first().waitFor({ timeout: 90_000 });
  await sleep(1_500);
  await closeBanners();
  const row = page.locator('[data-ask]', { hasText: rowTitle }).first();
  await row.waitFor({ timeout: 30_000 });
  return row;
};

test('Review on a repository approval (raised as the mcp plugin) opens its page; nothing is approved and it stays open', async () => {
  if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
  const title = 'Approve the commands of a folder';
  await world.raiseAs(
    'mcp',
    { kind: 'permission', title, why: 'Made-up words: a folder wants to run commands.' },
    'review-1',
    'mcp.repo-files:' + hex(24),
  );
  const row = await inboxRow(title);
  await row.scrollIntoViewIfNeeded();
  // No button on its row: it has more than one answer, so a press on the row opens it.
  expect(await row.locator('[data-row-answer]').count()).toBe(0);
  await row.click();
  // A request with a card is answered where it stands: the press brings the card's own window, and its button opens the item's page.
  await page.getByRole('button', { name: 'Review the files' }).click();
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
  await sleep(1_500);
  if (shots !== undefined) await page.screenshot({ path: shots + '/review-page-390.jpg', type: 'jpeg', quality: 80 });
  expect(await page.locator('[data-ask-page]').first().innerText()).toContain(title);
  const again = await inboxRow(title);
  expect(await again.count()).toBe(1);
  expect((await askOnMachine(title))?.state, 'still open on the machine').toBe('open');
});

test('A held change offers only Decide, and a press on that answers nothing', async () => {
  if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
  const title = 'A held change to the machine files';
  await world.raiseAs(
    'kernel',
    { kind: 'task', title, why: 'Made-up words: a change waits for you.' },
    'held-1',
    'config-held:' + hex(16),
  );
  const row = await inboxRow(title);
  // No button on its row: it has more than one answer.
  expect(await row.locator('[data-row-answer]').count()).toBe(0);
  // A request with a card is answered where it stands (a press on its row brings the card's window), and this made-up one has no record of a real held
  // change behind it, so no window comes: the item's page is read at its own address.
  const num = /\^(A\d+)/u.exec(await row.innerText())?.[1];
  expect(num, 'the row says its number').toBeDefined();
  await page.goto(agendaUrl() + '/kernel/' + num);
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
  await sleep(1_000);
  if (shots !== undefined) await page.screenshot({ path: shots + '/held-change-390.jpg', type: 'jpeg', quality: 80 });
  const buttons = (await page.locator('[data-ask-page] button').allInnerTexts()).map(text => text.trim());
  expect(buttons).toContain('Decide');
  // Nothing else on the page answers: the only named buttons are the item's own title and Decide.
  expect(buttons.filter(text => text !== '' && text !== title)).toEqual(['Decide']);
  const before = page.url();
  // This one is made up, so no request of a real held change stands behind it: the press only asks for it.
  await page.getByRole('button', { name: 'Decide' }).click();
  await sleep(1_500);
  if (shots !== undefined) await page.screenshot({ path: shots + '/held-decide-390.jpg', type: 'jpeg', quality: 80 });
  expect(page.url(), 'the page stays').toBe(before);
  expect((await askOnMachine(title))?.state, 'a held change stays open').toBe('open');
});

test('Two lines sent within 300 ms are both of the first item, in that order; the item stays and one line leads on', async () => {
  const PICK = {
    type: 'choice',
    options: [
      { id: 'green', label: 'Green' },
      { id: 'blue', label: 'Blue' },
    ],
    recommended: 'green',
    why: 'It is the colour of the garden.',
  };
  await raiseAgenda('q1', 'Colour of the garden door', PICK);
  await raiseAgenda('q2', 'Oil for the old gate', PICK);
  await (await inboxRow('Colour of the garden door')).click();
  const words = page
    .locator(
      '[data-ask-page] [data-ask-reply] textarea, [data-ask-page] [data-ask-reply] [contenteditable="true"], [data-ask-page] [data-ask-reply] [role="textbox"]',
    )
    .first();
  await words.waitFor({ timeout: 30_000 });
  await sleep(1_500);
  await words.click();
  await page.keyboard.insertText('Green, please.');
  const arrow = page.locator(ARROW).first();
  await arrow.click();
  const sent = Date.now();
  await page.keyboard.insertText('And the frame too.');
  await arrow.click();
  const gap = Date.now() - sent;
  await page.locator('[data-ask-onward]').waitFor({ timeout: 15_000 });
  await sleep(1_500);
  if (shots !== undefined) await page.screenshot({ path: shots + '/two-lines-390.jpg', type: 'jpeg', quality: 80 });
  const left = await words.evaluate(el => (el as HTMLTextAreaElement).value ?? el.textContent ?? '');
  expect(left.trim(), `both lines left the box (${String(gap)} ms apart)`).toBe('');
  expect(await page.locator('[data-ask-page]').innerText()).toContain('Colour of the garden door');
  // The first is the item's answer, the second a line of its own on the same item: whole, and with nothing of the first in it.
  const answered = (await world.adminCall('GET', `/v1/agendas/${ids.q1}`)).text;
  expect(answered, answered.slice(-900)).toContain('Green, please.');
  expect(answered).not.toContain('Green, please.\\n\\nAnd the frame too.');
  const lines = JSON.parse((await world.adminCall('GET', `/v1/agenda/asks/${ids.q1}/messages`)).text) as {
    readonly rows: readonly { readonly text: string }[];
  };
  expect(
    lines.rows.map(each => each.text).filter(text => text.includes('And the frame')),
    JSON.stringify(lines).slice(0, 900),
  ).toEqual(['And the frame too.']);
  expect((await askOnMachine('Oil for the old gate'))?.state, 'the other item was not answered').toBe('open');
  await page.locator('[data-ask-onward]').click();
  await sleep(1_500);
  expect(await page.locator('.fy-ask-head__words').first().innerText(), 'the line led on').not.toBe(
    'Colour of the garden door',
  );
});

const formAction = {
  type: 'form',
  fields: [
    { id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
    { id: 'restart', type: 'yesno', label: 'Restart at night?' },
  ],
};

/** What the ferret reads back of the round: the daemon's own text for the agenda. */
const agendaText = async (key: string): Promise<string> => (await asTalk('GET', '/v1/agendas/' + ids[key])).text;

/** The one Send of a form is the arrow of the message box under it (Kirin, 2026-12-26): the form itself has none. */
const ARROW = '[data-ask-page] [data-ask-reply] [data-composer-send]';

const answerForm = async (): Promise<void> => {
  await page.locator('[data-form-field="restart"] button', { hasText: /^Yes/u }).first().click();
  await page.locator('[data-form-field="region"]').getByText('EU', { exact: true }).first().click();
  await sleep(300);
  expect(await page.locator('[data-form-count]').innerText()).toContain('2 of 2');
  expect(await page.locator('[data-form-send]').count(), 'the form has no Send of its own').toBe(0);
  await page.locator(ARROW).first().click();
  await sleep(2_500);
};

test('A form answered on the item page: the ferret gets exactly the picks', async () => {
  await raiseAgenda('fp', 'Settings form on the page', formAction);
  // The pictures before this one left a mouse behind: this row is a phone again.
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const row = await inboxRow('Settings form on the page');
  // A thumb in the middle of the row, where its topic's name stands: it opens the item, never the topic.
  await row.scrollIntoViewIfNeeded();
  const at = await row.boundingBox();
  if (at === null) throw new Error('no row');
  await touch('touchStart', at.x + at.width / 2, at.y + at.height / 2);
  await touch('touchEnd');
  await page.locator('[data-agenda-form]').first().waitFor({ timeout: 30_000 });
  await sleep(1_000);
  if (shots !== undefined) await page.screenshot({ path: shots + '/form-page-390.jpg', type: 'jpeg', quality: 80 });
  await answerForm();
  const text = await agendaText('fp');
  console.log('FORM page reply: ' + text.slice(-700).replace(/\s+/gu, ' '));
  expect(text).toContain('"values":{"region":"EU","restart":"Yes"}');
});

test('A form answered in the deck: the ferret gets exactly the picks', async () => {
  await raiseAgenda('fd', 'Settings form in the deck', formAction);
  await page.setViewportSize({ width: 390, height: 844 });
  cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.goto(agendaUrl());
  await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
  await sleep(1_500);
  await closeBanners();
  await sortQuickly();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  for (let step = 0; step < 14 && (await title()) !== 'Settings form in the deck'; step += 1) {
    await sleep(900);
    await page.locator('[data-deck] [data-ask-more]').first().click();
    await sleep(400);
    await page
      .getByRole('menuitem', { name: /^Skip$/u })
      .first()
      .click();
    await sleep(900);
  }
  expect(await title()).toBe('Settings form in the deck');
  await page.locator('[data-deck] [data-agenda-form]').first().waitFor({ timeout: 30_000 });
  await sleep(1_000);
  if (shots !== undefined) await page.screenshot({ path: shots + '/form-deck-390.jpg', type: 'jpeg', quality: 80 });
  await answerForm();
  const text = await agendaText('fd');
  console.log('FORM deck reply: ' + text.slice(-700).replace(/\s+/gu, ' '));
  expect(text).toContain('"values":{"region":"EU","restart":"Yes"}');
});

const OLDER_FIELDS = [
  { id: '1', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] },
  {
    id: 'Region-a',
    type: 'many',
    label: 'Which alerts?',
    name: 'Alerts',
    options: [{ label: 'Page' }, { label: 'Mail' }],
  },
  { id: '3', type: 'yesno', label: 'OK to restart?' },
  { id: '4', type: 'text', label: 'Anything else?' },
];
const OWN_WORDS = 'Please start at six, not five.';

const raiseOlder = async (key: string, subject: string): Promise<void> => {
  await raise(key, subject, { kind: 'open-question' }, { fields: OLDER_FIELDS, kind: 'form' });
};

/** What the ferret reads: the daemon's own text for the ferret's item. */
const olderText = async (key: string): Promise<string> =>
  (await asTalk('GET', '/v1/ferrets/' + TALK_FERRET + '/agenda/' + ids[key])).text;

const fillOlder = async (): Promise<void> => {
  await page.locator('[data-form-field="1"]').getByText('EU', { exact: true }).first().click();
  await page.locator('[data-form-field="Region-a"]').getByText('Page', { exact: true }).first().click();
  // "OK to restart?" is left empty on purpose.
  const words = page
    .locator(
      '[data-ask-page] [data-ask-reply] textarea, [data-ask-page] [data-ask-reply] [contenteditable="true"], [data-ask-page] [data-ask-reply] [role="textbox"]',
    )
    .first();
  await words.click();
  await page.keyboard.type(OWN_WORDS);
  await sleep(300);
  expect(await page.locator('[data-form-send]').count(), 'the form has no Send of its own').toBe(0);
  await page.locator(ARROW).first().click();
  await sleep(3_000);
};

const OLDER_ANSWER =
  '1. Which region: EU\n2. Alerts: Page\n3. OK to restart: (skipped)\n4. Anything else: (skipped)\n\n' + OWN_WORDS;

/** The answer string the ferret reads, decoded from the daemon's own JSON for the item. */
const answerOf = (value: unknown): string | undefined => {
  if (typeof value !== 'object' || value === null) return undefined;
  const own = (value as { answer?: unknown }).answer;
  if (typeof own === 'string') return own;
  for (const inner of Object.values(value)) {
    const found = answerOf(inner);
    if (found !== undefined) return found;
  }
  return undefined;
};

const expectEmptyFormOff = async (): Promise<void> => {
  expect(await page.locator(ARROW).first().isDisabled(), 'the arrow sleeps over an empty form').toBe(true);
  // The count, then the page's own hint ("Answer at least one, or write something."): the row asks for the count only.
  expect((await page.locator('[data-form-count]').innerText()).trim()).toMatch(/^0 of 4 answered(\.|$)/u);
};

const showOlder = async (key: string): Promise<void> => {
  const answer = answerOf(JSON.parse(await olderText(key)));
  expect(answer, 'the ferret gets one answer').toBe(OLDER_ANSWER);
};

test('An older form on the item page: numbered lines, (skipped) for the empty one, own words under them', async () => {
  await raiseOlder('op', 'Older form on the page');
  const row = await inboxRow('Older form on the page');
  await row.click();
  await page.locator('[data-agenda-form]').first().waitFor({ timeout: 30_000 });
  // The empty form, scrolled to its end: the arrow is asleep.
  await page.locator('[data-form-count]').scrollIntoViewIfNeeded();
  await expectEmptyFormOff();
  if (shots !== undefined)
    await page.screenshot({ path: shots + '/older-form-empty-390.jpg', type: 'jpeg', quality: 80 });
  await fillOlder();
  await showOlder('op');
});

test('An older form in the deck: the same lines, the same skipped, the same words', async () => {
  await raiseOlder('od', 'Older form in the deck');
  await page.setViewportSize({ width: 390, height: 844 });
  cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.goto(agendaUrl());
  await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
  await sleep(1_500);
  await closeBanners();
  await sortQuickly();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  for (let step = 0; step < 14 && (await title()) !== 'Older form in the deck'; step += 1) {
    await sleep(900);
    await page.locator('[data-deck] [data-ask-more]').first().click();
    await sleep(400);
    await page
      .getByRole('menuitem', { name: /^Skip$/u })
      .first()
      .click();
    await sleep(900);
  }
  expect(await title()).toBe('Older form in the deck');
  await page.locator('[data-deck] [data-agenda-form]').first().waitFor({ timeout: 30_000 });
  await page.locator('[data-form-count]').scrollIntoViewIfNeeded();
  await expectEmptyFormOff();
  if (shots !== undefined)
    await page.screenshot({ path: shots + '/older-form-deck-empty-390.jpg', type: 'jpeg', quality: 80 });
  await fillOlder();
  await showOlder('od');
});

const settingsUrl = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings/agenda`;

/** The mode is set the owner's way: Settings > Agenda, "In Answer quickly, show Skip and Later as". */
const setMode = async (label: 'Swipe' | 'Menu' | 'Buttons'): Promise<void> => {
  await page.goto(settingsUrl());
  const pick = page.locator('[data-choice]', { hasText: new RegExp(`^${label}$`, 'u') }).first();
  await pick.waitFor({ timeout: 60_000 });
  await closeBanners();
  await pick.click();
  await sleep(500);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/settings-${label.toLowerCase()}-390.jpg`, type: 'jpeg', quality: 80 });
};

/** Every request the page sends, kept so a stuck Undo can say what went out and what never came back. */
const wire: {
  at: number;
  method: string;
  url: string;
  status?: number;
  body?: string;
  hasItem?: boolean;
  done: boolean;
}[] = [];
let wireItem = '';
const watchWire = (): void => {
  page.on('request', request => {
    wire.push({
      at: Date.now(),
      method: request.method(),
      url: request.url().replace(/^https?:\/\/[^/]+/u, ''),
      done: false,
      ...(request.method() === 'POST' ? { body: (request.postData() ?? '').slice(0, 200) } : {}),
    });
  });
  page.on('response', async response => {
    const mine = [...wire]
      .reverse()
      .find(each => each.url === response.url().replace(/^https?:\/\/[^/]+/u, '') && !each.done);
    if (mine === undefined) return;
    mine.status = response.status();
    mine.done = true;
    if (response.request().method() === 'GET' && /agenda\/asks|agendas|\/agenda/u.test(mine.url)) {
      const text = await response.text().catch(() => '');
      mine.hasItem = wireItem !== '' && text.includes(wireItem);
    }
  });
};

const snapshot = async (label: string, item: string, since: number): Promise<void> => {
  const read = JSON.parse((await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda`)).text) as {
    items: { id: string; parked?: unknown }[];
  };
  const machine = read.items.find(each => each.id === ids[item]);
  const sent = wire.filter(each => each.at >= since);
  console.log(
    'DIAG ' +
      label +
      ' bar=' +
      JSON.stringify(
        (await page.locator('[data-deck-later]').allInnerTexts()).map(t => t.replace(/\s+/gu, ' ').trim()),
      ) +
      ' notice=' +
      JSON.stringify(await page.locator('[data-deck-notice]').allInnerTexts()) +
      ' title=' +
      JSON.stringify(await title()) +
      ' machine=' +
      JSON.stringify(machine === undefined ? 'not open' : { parked: machine.parked ?? null }) +
      ' sent=' +
      JSON.stringify(
        sent
          .filter(each => each.method !== 'GET')
          .map(each => each.method + ' ' + each.url + ' ' + each.status + ' ' + (each.body ?? '')),
      ) +
      ' gets=' +
      JSON.stringify(
        sent
          .filter(each => each.method === 'GET' && /agenda/u.test(each.url))
          .map(
            each =>
              each.url.slice(0, 60) +
              ' ' +
              (each.status ?? 'PENDING') +
              (each.hasItem === undefined ? '' : each.hasItem ? ' +item' : ' -item'),
          ),
      ) +
      ' pending=' +
      JSON.stringify(sent.filter(each => !each.done).map(each => each.method + ' ' + each.url.slice(0, 80))),
  );
};

const KEY_OF: Readonly<Record<string, string>> = {
  'Where the holiday photos live': 'a',
  'Which day for the picnic': 'b',
  'Who brings the lemonade': 'c',
};
const MORE_ALL = [
  'Skip',
  'Later: 1 hour',
  'Later: 4 hours',
  'Later: Tomorrow 9 AM',
  'Later: my own time…',
  'Ask about this',
  'Copy link',
  'Not needed',
];
const EXPECTED = {
  Menu: { headerLater: 1, headerSkip: 0, menu: MORE_ALL, swipeMoves: false },
  Buttons: { headerLater: 1, headerSkip: 1, menu: MORE_ALL, swipeMoves: false },
  Swipe: { headerLater: 1, headerSkip: 0, menu: MORE_ALL, swipeMoves: true },
} as const;

for (const mode of ['Menu', 'Buttons', 'Swipe'] as const)
  test(`the deck in ${mode} mode (set in Settings): exact controls, a swipe, one Later and Undo on the machine`, async () => {
    const want = EXPECTED[mode];
    await page.setViewportSize({ width: 390, height: 844 });
    cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await setMode(mode);
    await page.goto(agendaUrl());
    await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
    await sleep(1_500);
    await closeBanners();
    await sortQuickly();
    await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
    await sleep(1_500);
    const first = await title();
    const key = KEY_OF[first];
    expect(key, `the first card is one of the known items, not "${first}"`).toBeDefined();
    const item = key as string;
    wireItem = ids[item] ?? '';

    // The controls: exactly these in the header, exactly these in the card's "…".
    expect(await page.locator('[data-deck] [data-ask-later]').count()).toBe(want.headerLater);
    expect(await page.locator('[data-deck] button', { hasText: /^Skip$/u }).count()).toBe(want.headerSkip);
    await page.locator('[data-deck] [data-ask-more]').first().click();
    await sleep(600);
    const menu = (await page.locator('[role=menu] [role=menuitem]').allInnerTexts()).map(text => text.trim());
    expect(menu).toEqual([...want.menu]);
    if (shots !== undefined)
      await page.screenshot({ path: `${shots}/deck-${mode.toLowerCase()}-menu-390.jpg`, type: 'jpeg', quality: 80 });
    await page.keyboard.press('Escape');
    await sleep(500);

    // One Later, with Change and Undo, checked on the machine for THIS item.
    expect(await stateOf(item)).toEqual({ applied: 0, open: true, snoozed: false });
    if (mode === 'Menu') {
      await page.locator('[data-deck] [data-ask-more]').first().click();
      await sleep(500);
      await page.getByRole('menuitem', { name: /^Later: 1 hour$/u }).click();
    } else {
      await page.locator('[data-deck] [data-ask-later]').click();
    }
    await laterBar().waitFor({ timeout: 15_000 });
    await sleep(1_500);
    expect(await laterBar().innerText()).toMatch(/back at/iu);
    expect((await stateOf(item)).snoozed, 'put off on the machine').toBe(true);
    if (shots !== undefined)
      await page.screenshot({ path: `${shots}/deck-${mode.toLowerCase()}-later-390.jpg`, type: 'jpeg', quality: 80 });
    await page.locator('[data-deck-change]').click();
    await page.locator('[data-deck-change-row] button', { hasText: '1 hour' }).click();
    await sleep(1_500);
    expect((await stateOf(item)).snoozed, 'still put off after Change').toBe(true);
    if (wire.length === 0) watchWire();
    const undoneAt = Date.now();
    await page.locator('[data-deck-undo-button]').click();
    await snapshot(mode + ' right after Undo', item, undoneAt);
    // The card comes back when the machine's list holds it again: how long that takes is measured, up to 15 s.
    const undone = Date.now();
    let five = false;
    while (Date.now() - undone < 15_000 && (await title()) !== first) {
      await sleep(250);
      if (!five && Date.now() - undone > 5_000) {
        five = true;
        await snapshot(mode + ' at 5 s', item, undoneAt);
      }
    }
    if ((await title()) !== first) {
      await sleep(0);
      await snapshot(mode + ' stuck at 15 s', item, undoneAt);
      // Closing the deck: does the Inbox list show the item, and after a reload?
      await page.locator('[data-deck-close]').click();
      await sleep(2_000);
      console.log(
        'DIAG ' + mode + ' inbox after close: ' + (await page.locator('[data-ask]', { hasText: first }).count()),
      );
      await page.reload();
      await sleep(3_000);
      console.log(
        'DIAG ' +
          mode +
          ' inbox after reload: ' +
          (await page.locator('[data-ask]', { hasText: first }).count()) +
          ' machine: ' +
          JSON.stringify(await stateOf(item)),
      );
    }
    console.log('UNDO ' + mode + ': the card was back after ' + (Date.now() - undone) + ' ms');
    expect(await title()).toBe(first);
    expect(await stateOf(item), 'woken by Undo, nothing answered').toEqual({ applied: 0, open: true, snoozed: false });

    // A swipe: the card moves in Swipe mode only, and nothing is answered either way.
    await sleep(800);
    await drag('[data-deck] [data-ask-why]', -200, 0);
    await sleep(1_200);
    expect((await title()) !== first, 'the card moved').toBe(want.swipeMoves);
    expect(await stateOf(item)).toEqual({ applied: 0, open: true, snoozed: false });
  });

test('After a Later without Undo the item stands under Inbox > Later, opens, and can be answered at once', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await setMode('Swipe');
  await page.goto(agendaUrl());
  await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
  await sleep(1_500);
  await closeBanners();
  await sortQuickly();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(1_500);
  const first = await title();
  const key = KEY_OF[first];
  expect(key, 'the first card is a known item: ' + first).toBeDefined();
  await page.locator('[data-deck] [data-ask-later]').click();
  await laterBar().waitFor({ timeout: 15_000 });
  await sleep(1_500);
  expect((await stateOf(key as string)).snoozed).toBe(true);
  await page.locator('[data-deck-close]').click();
  await sleep(1_500);
  // The Inbox, filter Later: the item stands there.
  await page
    .locator('.fy-places__filters')
    .getByText(/^Later/u)
    .first()
    .click();
  const row = page.locator('[data-ask]', { hasText: first }).first();
  await row.waitFor({ timeout: 30_000 });
  if (shots !== undefined)
    await page.screenshot({ path: shots + '/inbox-later-filter-390.jpg', type: 'jpeg', quality: 80 });
  await row.click();
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
  await sleep(1_000);
  await page.locator('[data-ask-page] [data-answer]').first().click();
  await sleep(2_500);
  const after = await stateOf(key as string);
  expect(after.applied, 'the answer reached the machine').toBe(1);
});

// THE OWNER'S CASE (26 Dec 2026, 5:32 PM: "the overlay should only overlay the chat segment, not the side panel too"): a ferret's own ITEM over its
// chat, the side panel open beside it, at 1280. Unsent words in the item's box stay through "expand" (the item goes out of sight with the chat) and
// "back to size"; the item's sheet stands over the chat column only, and a press in the panel leaves it open.
test('An item over the chat stands over the chat column only; its unsent words survive expand and back to size', async () => {
  await raiseOlder('ov', 'Overlay over the chat');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`);
  await page.locator('[data-composer-send]').first().waitFor({ timeout: 90_000 });
  await sleep(1_500);
  await leaveTheItemThatOpened();
  await closeBanners();
  await page.locator('[aria-controls^="fy-ferret-side"]').first().click();
  await page.locator('.fy-ferret-side').first().waitFor({ timeout: 30_000 });
  await sleep(800);
  // The agenda number lives in the chat's row: it opens the list (or the item) over this chat; the item is this ferret's own.
  await page.locator('.fy-agenda-number').first().click();
  const row = page.locator('[data-ask]', { hasText: 'Overlay over the chat' }).first();
  if (await row.isVisible().catch(() => false)) await row.click();
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
  await sleep(1_000);
  const rects = () =>
    page.evaluate(() => {
      const r = (el: Element | null) => {
        const b = el?.getBoundingClientRect();
        return b === undefined ? null : { x: Math.round(b.x), w: Math.round(b.width), r: Math.round(b.right) };
      };
      const sheet = document.querySelector('[data-overlay-screen]');
      const side = document.querySelector('.fy-ferret-side');
      const sb = side?.getBoundingClientRect();
      const hit =
        sb === undefined || sb.width === 0
          ? null
          : document.elementFromPoint(sb.x + sb.width / 2, sb.y + sb.height / 2);
      return {
        chat: r(document.querySelector('[data-chat-of]')),
        side: r(side),
        panel: r(document.querySelector('.fy-overlay__panel')),
        sheet: sheet === null ? 'unmounted' : getComputedStyle(sheet).visibility,
        modal: document.querySelector('.fy-overlay__panel')?.getAttribute('aria-modal') ?? null,
        sideReachable: hit !== null && side?.contains(hit) === true,
        url: location.pathname,
      };
    });
  const before = await rects();
  console.log('OVL item before:', JSON.stringify(before));
  expect(before.sheet, 'the item is open').toBe('visible');
  expect(
    Math.abs((before.panel?.r ?? 0) - (before.chat?.r ?? 1)),
    "its right edge is the chat column's",
  ).toBeLessThanOrEqual(1);
  expect(before.sideReachable, "the middle of the side panel is the panel's own").toBe(true);
  expect(before.modal, 'not modal beside a side panel').toBeNull();
  // Unsent words in the item's own box.
  await itemBox().click();
  await page.keyboard.type(OWN_WORDS);
  expect(await typedIn(), 'the words are in the box').toContain(OWN_WORDS);
  // A press inside the side panel does not close the item.
  const side = before.side;
  if (side !== null) await page.mouse.click(side.x + side.w / 2, 400);
  await sleep(500);
  expect((await rects()).sheet, 'a press in the panel leaves the item open').toBe('visible');
  console.log('OVL item address after the panel press:', (await rects()).url);
  // Expand: the item goes out of sight with the chat, still mounted.
  await page.locator('.fy-ferret-side [data-side-expand]').first().click();
  await sleep(800);
  const expanded = await rects();
  console.log('OVL item expanded:', JSON.stringify(expanded));
  expect(expanded.sheet, 'hidden with the chat, still mounted').toBe('hidden');
  expect(expanded.modal, 'nothing modal').toBeNull();
  await page.locator('.fy-ferret-side [data-side-expand]').first().click();
  await sleep(800);
  const back = await rects();
  console.log('OVL item back to size:', JSON.stringify(back));
  expect(back.sheet, 'back to size shows it again').toBe('visible');
  expect(Math.abs((back.panel?.r ?? 0) - (back.chat?.r ?? 1)), 'in the chat column again').toBeLessThanOrEqual(1);
  expect(await typedIn(), 'the unsent words are still in the item box').toContain(OWN_WORDS);
});

// PHONE: over its own ferret's chat the item leaves two things in sight: the chat's head, where a press only closes it, and the ONE message box, which is
// in use. So it is not modal; Tab goes through the item and that box, never into the head. With no chat of its ferret under it, it is the whole page, modal.
// The way a finger goes: the agenda number under the box opens the LIST that grows out of the box's foot; a press on an item opens the sheet.
test('On a phone an item over its own chat leaves only itself and the message box in reach; with no such chat under it, it is modal', async () => {
  await raise(
    'ph',
    'Which road for the Friday delivery van',
    opts('North road', 'River road'),
    asking('Which road should the delivery van take on Friday?', 'River road', 'it has no roadworks.'),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`);
  await page.locator('[data-composer-send]').first().waitFor({ timeout: 90_000 });
  await sleep(1_500);
  await leaveTheItemThatOpened();
  await closeBanners();
  await page.locator('.fy-agenda-number').first().click();
  // With ONE open item of this ferret the number opens that item at once; with more it opens the list first and the row opens it.
  const row = page.locator('[data-ask]', { hasText: 'Which road for the Friday delivery van' }).first();
  await page.locator('[data-overlay-screen], [data-ask]').first().waitFor({ timeout: 30_000 });
  if (await row.isVisible()) await row.click();
  await page.locator('[data-overlay-screen]').first().waitFor({ timeout: 30_000 });
  await sleep(800);
  const look = () =>
    page.evaluate(() => {
      const b = document.querySelector('.fy-overlay__panel')?.getBoundingClientRect();
      return {
        w: Math.round(b?.width ?? 0),
        modal: document.querySelector('.fy-overlay__panel')?.getAttribute('aria-modal') ?? null,
        vw: window.innerWidth,
      };
    });
  const o = await look();
  console.log('OVL phone item:', JSON.stringify(o));
  expect(o.modal, 'the box under it is in use, so nothing says that the rest cannot be reached').toBeNull();
  expect(o.w, 'the sheet takes the whole width').toBeGreaterThanOrEqual(o.vw - 1);
  const been = new Set<string>();
  for (let step = 0; step < 80; step += 1) {
    await page.keyboard.press('Tab');
    been.add(
      await page.evaluate(() => {
        const at = document.activeElement;
        if (at === null || at === document.body) return 'nothing';
        if (at.closest('.fy-overlay__panel') !== null) return 'item';
        if (at.closest('[data-chat-foot="here"]') !== null) return 'box';
        return at.closest('[data-chat-menu], [data-ferret-header], [data-phone-tab-row], .fy-chat-log') === null
          ? 'elsewhere'
          : 'chat behind';
      }),
    );
  }
  console.log('OVL phone Tab:', JSON.stringify([...been]));
  expect(been.has('item'), 'Tab goes through the item').toBe(true);
  expect(been.has('box'), 'and through its message box').toBe(true);
  expect(been.has('chat behind'), 'never into the chat behind them').toBe(false);
  await itemBox().click();
  await page.keyboard.type(OWN_WORDS);
  expect(await typedIn(), 'the box takes words').toContain(OWN_WORDS);
  // The same item from the Agenda, opened cold: no chat of its ferret lies under it.
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await row.waitFor({ timeout: 60_000 });
  await row.click();
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
  await sleep(800);
  expect((await look()).modal, 'the whole page is the item: modal').toBe('true');
});
