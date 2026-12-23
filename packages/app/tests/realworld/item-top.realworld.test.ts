/**
 * THE ITEM PAGE TOP (throwaway picture rig)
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
const itemUrl = (key: string) => `${agendaUrl()}/${TALK_FERRET}/${ids[key]}`;
const sleep = (ms: number) => page.waitForTimeout(ms);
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

test('the clock, the menu, equal answers and the page that leaves by itself', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(agendaUrl());
  await sleep(4_000);
  await closeBanners();
  await page.goto(itemUrl('a'));
  await page.locator('[data-ask-page] h1').waitFor({ timeout: 90_000 });
  await sleep(3_000);
  await closeBanners();
  const head = await page.locator('.fy-ask-head').boundingBox();
  const lines: string[] = [];
  for (const sel of ['[data-ask-later]', '[data-ask-more]', '[data-ask-close]']) {
    const box = await page.locator(sel).boundingBox();
    lines.push(`${sel}: ${box?.width}x${box?.height} at x=${box?.x}`);
  }
  const h1 = await page.locator('.fy-ask-page__title').boundingBox();
  lines.push(`head ${head?.width}x${head?.height}; title ${h1?.width}x${h1?.height}`);
  const answers = await page.locator('.fy-ask-page__answers button').evaluateAll(nodes =>
    nodes.map(node => `${node.textContent} ${Math.round(node.getBoundingClientRect().width)}x${Math.round(node.getBoundingClientRect().height)}`),
  );
  lines.push(`answers: ${answers.join(' | ')}`);
  lines.push(`tools row under options: ${await page.locator('.fy-ask-page__tools').count()}`);
  console.log(`RIG ${lines.join('\nRIG ')}`);
  await snap('item-390');
  await page.locator('[data-ask-more]').click();
  await sleep(500);
  await snap('item-menu-390');
  await page.keyboard.press('Escape');
  await sleep(300);
  await page.locator('[data-ask-later]').click();
  await page.locator('[data-ask-later-bar]').waitFor({ timeout: 15_000 });
  await sleep(1_000);
  console.log(`RIG later bar: ${await page.locator('[data-ask-later-bar]').innerText()}`);
  console.log(`RIG state after clock: ${JSON.stringify(await stateOf('a'))}`);
  await snap('item-later-390');
  await page.locator('[data-ask-undo]').click();
  await sleep(1_500);
  console.log(`RIG state after undo: ${JSON.stringify(await stateOf('a'))}`);
  // An answer: the page leaves by itself, the list says what was sent.
  await page.locator('.fy-ask-page__answers button').first().click();
  await page.locator('[data-agenda-answered]').waitFor({ timeout: 30_000 });
  console.log(`RIG after answer: path=${new URL(page.url()).pathname} says="${await page.locator('[data-agenda-answered]').innerText()}"`);
  console.log(`RIG state after answer: ${JSON.stringify(await stateOf('a'))}`);
  await snap('after-answer-390');
  // A three-answer item.
  await page.goto(itemUrl('c'));
  await page.locator('[data-ask-page] h1').waitFor({ timeout: 60_000 });
  await sleep(2_000);
  await snap('item-three-390');
  expect(true).toBe(true);
});
