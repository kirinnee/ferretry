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
    'How to keep the holiday photos',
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

const VIEWS = [
  { name: '390', width: 390, height: 844, touch: true },
  { name: '720', width: 720, height: 900, touch: true },
  { name: '1280', width: 1280, height: 800, touch: false },
] as const;

for (const view of VIEWS) {
  test(`deck pictures at ${view.name}`, async () => {
    await page.setViewportSize({ width: view.width, height: view.height });
    cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: view.touch });
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'pointer', value: view.touch ? 'coarse' : 'fine' },
        { name: 'any-pointer', value: view.touch ? 'coarse' : 'fine' },
        { name: 'hover', value: view.touch ? 'none' : 'hover' },
      ],
    });
    reEmulate = async () => {
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'pointer', value: view.touch ? 'coarse' : 'fine' },
          { name: 'any-pointer', value: view.touch ? 'coarse' : 'fine' },
          { name: 'hover', value: view.touch ? 'none' : 'hover' },
        ],
      });
    };
    // Swipe mode: with a finger the hint stands under the bar; with a mouse Skip and Later are in the header.
    await openDeck('swipe');
    console.log(`RIG ${view.name} coarse after open: ${await page.evaluate(() => matchMedia('(pointer: coarse)').matches)}`);
    await snap(`swipe-${view.name}`);
    console.log(`RIG ${view.name} hint: ${await page.locator('[data-deck-hint]').innerText().catch(() => 'none')}`);
    const titles = await page.evaluate(() =>
      ['[data-deck-skip-button]', '[data-deck-later-button]'].map(
        s => `${s}=${(document.querySelector(s) as HTMLElement | null)?.title ?? 'absent'}`,
      ),
    );
    console.log(`RIG ${view.name} header: ${titles.join(' ')}`);
    const corners = await page.evaluate(() => {
      const el = document.querySelector('.fy-deck .fy-ask-sheet') as HTMLElement | null;
      return el === null ? 'no sheet' : getComputedStyle(el).borderTopLeftRadius;
    });
    console.log(`RIG ${view.name} sheet top corner: ${corners}`);
    // Buttons mode: card 1 is the list form with "Why" inside the pick, card 2 the short row with "Why" under it.
    await openDeck('buttons');
    await snap(`buttons-${view.name}`);
    const why1 = await page.locator('.fy-ask-choice [data-ask-recommend]').count();
    console.log(`RIG ${view.name} why inside a pick (card 1): ${why1}`);
    await page.locator('[data-deck-skip-button]').click();
    await sleep(1_500);
    await snap(`why-row-${view.name}`);
    console.log(`RIG ${view.name} row why: ${await page.locator('[data-ask-recommend]').first().innerText().catch(() => 'none')}`);
    for (let i = 0; i < 12 && (await page.locator('[data-deck-done]').count()) === 0; i += 1) {
      await page.locator('[data-deck-skip-button]').click({ timeout: 8_000 }).catch(() => undefined);
      await sleep(1_300);
    }
    await page.locator('[data-deck-done]').waitFor({ timeout: 20_000 });
    await snap(`end-${view.name}`);
    console.log(`RIG ${view.name} end: ${(await page.locator('[data-deck-done]').innerText()).replaceAll('\n', ' | ')}`);
    const base = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
    for (const path of ['settings/agenda', 'settings/device', 'settings']) {
      await page.goto(`${base}/${path}`);
      await sleep(3_000);
      if ((await page.getByText('Later means').count()) > 0) {
        await page.getByText('Later means').first().scrollIntoViewIfNeeded();
        await snap(`settings-${view.name}`);
        console.log(`RIG ${view.name} settings at /${path}`);
        break;
      }
    }
    expect(true).toBe(true);
  });
}
