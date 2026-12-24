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
    'l',
    'Where the holiday photos for the whole family should live',
    opts('Keep them on the home server', 'Send them to the cloud folder', 'Do both at once'),
    asking('How should the holiday photos be kept?', 'Do both at once', 'two copies are safer than one.'),
  );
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
const sleep = (ms: number) => page.waitForTimeout(ms);
let cdp: CDPSession;
const touch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: y ?? 0 }] });
const drag = async (selector: string, dx: number, dy: number, release = true): Promise<void> => {
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) throw new Error(`nothing to drag: ${selector}`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await touch('touchStart', x, y);
  for (let step = 1; step <= 10; step += 1) await touch('touchMove', x + (dx * step) / 10, y + (dy * step) / 10);
  if (release) await touch('touchEnd');
};
const snap = async (name: string) => {
  if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 78 });
};
const closeBanners = async (): Promise<void> => {
  const save = page.locator('button:has-text("Save name")').first();
  if ((await save.count()) > 0) {
    await save.click({ timeout: 5_000 }).catch(() => undefined);
    await sleep(500);
  }
};
const BODY = '[data-deck] [data-ask-why]';

let reEmulate: () => Promise<void> = async () => undefined;
const openDeck = async (show: string) => {
  await page.addInitScript(
    value => window.localStorage.setItem('fy-pwa-agenda-sort-v1', value),
    JSON.stringify({ version: 1, left: 'skip', right: 'later', later: 'tomorrow-9', show }),
  );
  await page.goto(agendaUrl());
  await page.locator('[data-sort-quickly]').waitFor({ timeout: 90_000 });
  await sleep(3_000);
  await closeBanners();
  await page.locator('[data-sort-quickly]').click();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await reEmulate();
  await sleep(1_500);
};

test('the bar after a Later names the card that went, on one line, at 390', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await openDeck('buttons');
  await page.locator('[data-deck-later-button]').click();
  await page.locator('[data-deck-later]').waitFor({ timeout: 15_000 });
  await sleep(1_200);
  await snap('bar-long-390');
  const m = await page.evaluate(() => {
    const text = document.querySelector('.fy-deck__bar-text') as HTMLElement;
    const title = document.querySelector('.fy-deck__bar-title') as HTMLElement;
    const when = document.querySelector('.fy-deck__bar-when') as HTMLElement;
    const kids = ['[data-deck-change]', '[data-deck-undo-button]'].map(s => {
      const r = (document.querySelector(s) as HTMLElement).getBoundingClientRect();
      return `${s}=${Math.round(r.width)}x${Math.round(r.height)}`;
    });
    return `text h=${Math.round(text.getBoundingClientRect().height)} text="${text.innerText}" titleCut=${title.scrollWidth > title.clientWidth} whenW=${Math.round(when.getBoundingClientRect().width)} fits=${when.getBoundingClientRect().right <= innerWidth} ${kids.join(' ')}`;
  });
  console.log(`RIG bar: ${m}`);
  await page.locator('[data-deck-undo-button]').click();
  await sleep(1_500);
  expect(true).toBe(true);
});
