/**
 * A TAB NOBODY LOOKS AT GIVES BACK ITS PLACES, on the real app, the real daemon and the shipped rendezvous (`world.ts`).
 *
 *   FY_HIDDEN_TAB=1   turns it on (about 5 minutes; `task test:realworld` skips it unless asked)
 *
 * The places are counted on the RELAY's side: the client sockets open on the rendezvous. Every session of the page is one.
 * A headless page is never hidden by the browser, so the page's own `visibilityState` is set and its event sent, as a tab
 * switch does; its clock and its timers are the real ones.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { chatUrl } from './chat.ts';
import { scrubbed } from './phone.ts';
import { type World, startWorld } from './world.ts';
import { pageSettled } from '../../support/browser/index.ts';

setDefaultTimeout(20 * 60_000);

const enabled = process.env.FY_HIDDEN_TAB === '1';
const log = (line: string): void => void process.stderr.write(`${new Date().toISOString()} [hidden-tab] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** What a shown tab may take to have everything it missed. */
const WHOLE_MS = 3_000;

const see = async (page: Page, state: 'hidden' | 'visible'): Promise<void> =>
  await page.evaluate(next => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => next === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

/** How often `words` is drawn in the transcript now. */
const drawn = async (page: Page, words: string): Promise<number> =>
  await page.evaluate(text => (document.body.innerText.match(new RegExp(text, 'gu')) ?? []).length, words);

let world: World;
let context: BrowserContext;

const places = (): number => world.relay?.open().client ?? -1;
/** The places once they have stood still for two seconds. */
const settled = async (): Promise<number> => {
  let last = places();
  for (let still = 0; still < 8; still += 1) {
    await sleep(250);
    if (places() !== last) still = 0;
    last = places();
  }
  return last;
};
const openChat = async (): Promise<Page> => {
  const page = await context.newPage();
  await page.goto(chatUrl(world), { waitUntil: 'commit' });
  await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 });
  await page
    .waitForFunction(() => document.body.innerText.includes('Ready.'), undefined, { timeout: 60_000 })
    .catch(async error => {
      log(
        `the chat never showed its first line: ${(await page.evaluate(() => document.body.innerText)).slice(0, 600)}`,
      );
      throw error;
    });
  return page;
};
/** Shows the page and answers how long it took until `words` was on it. Nothing may say "As of ..." on the way. */
const shownWith = async (page: Page, words: string): Promise<number> => {
  await page.evaluate(() => {
    const seen = { times: 0 };
    (window as unknown as { __asOf: typeof seen }).__asOf = seen;
    new MutationObserver(() => {
      if (document.querySelector('[data-stale-mark]') !== null) seen.times += 1;
    }).observe(document.body, { childList: true, subtree: true });
  });
  const from = performance.now();
  await see(page, 'visible');
  await page.waitForFunction(text => document.body.innerText.includes(text), words, { timeout: 30_000, polling: 20 });
  const ms = performance.now() - from;
  const asOf = await page.evaluate(() => (window as unknown as { __asOf: { times: number } }).__asOf.times);
  log(`"As of" drawn on the way: ${asOf}`);
  expect(asOf).toBe(0);
  return ms;
};

/** Pairs a fresh phone and closes the page it did it on. The one-time code is never in an error. */
const paired = async (): Promise<BrowserContext> => {
  const target = await world.pairTarget();
  try {
    const { context: phone, page } = await world.phone();
    await page.goto(target.url);
    await page.evaluate(fragment => {
      window.location.hash = fragment;
    }, target.fragment);
    await pageSettled(page);
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.waitForFunction(
      () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
      null,
      { timeout: 60_000 },
    );
    if (await page.locator('[data-first-passkey-offer]').isVisible())
      await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
    await page.close();
    return phone;
  } catch (error) {
    throw new Error(`pairing the phone failed: ${scrubbed(error, [target.fragment, target.code]).split('\n')[0]}`);
  }
};

describe.skipIf(!enabled)('a tab nobody looks at', () => {
  beforeAll(async () => {
    process.env.FY_BROWSER_LOOPBACK_ONLY = '1';
    world = await startWorld({ seed: 20261224, board: false, talk: true, relay: true, tailHost: true });
    context = await paired();
  }, 600_000);
  afterAll(async () => {
    await world?.stop();
  });

  test('hidden for 30 s it goes from 5 places to 2; shown again it has all it missed within 3 s, once', async () => {
    const page = await openChat();
    const open = await settled();
    await see(page, 'hidden');
    await sleep(25_000);
    expect(places()).toBe(open);
    await sleep(8_000);
    const resting = await settled();
    log(`places: looked at ${open}, resting ${resting}`);
    expect(open - resting).toBe(3);

    const missed = Array.from({ length: 5 }, (_, at) => `missed-line-${at}-end`);
    for (const line of missed) {
      world.talk?.transcript.append([line]);
      await sleep(1_000);
    }
    expect(await drawn(page, 'missed-line')).toBe(0);
    const ms = await shownWith(page, missed.at(-1) as string);
    log(`shown: whole after ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(WHOLE_MS);
    for (const line of missed) expect(await drawn(page, line)).toBe(1);
    expect(await settled()).toBe(open);
    world.talk?.transcript.append(['after-the-return-end']);
    await page.waitForFunction(() => document.body.innerText.includes('after-the-return-end'), undefined, {
      timeout: 10_000,
    });
    for (const line of [...missed, 'after-the-return-end']) expect(await drawn(page, line)).toBe(1);
    await page.close();
  });

  test('hidden and shown quickly, and words half written, change nothing', async () => {
    const page = await openChat();
    const open = await settled();
    for (let turn = 0; turn < 3; turn += 1) {
      await see(page, 'hidden');
      await sleep(12_000);
      await see(page, 'visible');
      await sleep(500);
      expect(places()).toBe(open);
    }
    await page.locator('[data-live-editor]').first().fill('half a message');
    await see(page, 'hidden');
    await sleep(40_000);
    expect(await settled()).toBe(open);
    await see(page, 'visible');
    expect(await page.locator('[data-live-editor]').first().innerText()).toContain('half a message');
    await page.locator('[data-live-editor]').first().fill('');
    await sleep(1_000);
    await page.close();
  });

  test('a second tab that is looked at keeps all of its places', async () => {
    const hidden = await openChat();
    const one = await settled();
    await see(hidden, 'hidden');
    await sleep(35_000);
    expect(one - (await settled())).toBe(3);
    const looked = await openChat();
    const both = await settled();
    log(`places: one hidden and one looked at ${both}`);
    expect(both).toBe(2 * one - 3);
    world.talk?.transcript.append(['seen-by-the-second-end']);
    await looked.waitForFunction(() => document.body.innerText.includes('seen-by-the-second-end'), undefined, {
      timeout: 10_000,
    });
    // Back to the first with the second still open: it needs three places, and has all it missed.
    await looked.close();
    const ms = await shownWith(hidden, 'seen-by-the-second-end');
    log(`shown after the second tab: whole after ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(WHOLE_MS);
    expect(await drawn(hidden, 'seen-by-the-second-end')).toBe(1);
    await hidden.close();
  });

  test('from one chat tab to another and back: the one looked at has the words at once, its other streams when places are free', async () => {
    const first = await openChat();
    const one = await settled();
    await see(first, 'hidden');
    await sleep(33_000);
    const second = await openChat();
    await settled();
    world.talk?.transcript.append(['written-for-the-first-end']);
    await sleep(2_000);
    // The second is hidden for a moment only: it still holds all of its places, and one is left.
    await see(second, 'hidden');
    const ms = await shownWith(first, 'written-for-the-first-end');
    log(`shown with one place left: the words after ${Math.round(ms)} ms, places ${places()}`);
    expect(ms).toBeLessThan(WHOLE_MS);
    const from = performance.now();
    while (performance.now() - from < 80_000 && (places() !== one + 2 || performance.now() - from < 31_000))
      await sleep(250);
    log(`all of its streams after ${Math.round((performance.now() - from) / 1000)} s, places ${places()}`);
    expect(places()).toBe(one + 2);
    await second.close();
    await first.close();
  });
});
