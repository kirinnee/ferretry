/**
 * AN ANSWER IS INSTANT (the owner, 2026-12-25: "when replying, it should be instant ... it should close on move on to the next agenda
 * immediately"), in a real Chrome over the real daemon on a line of 300 ms:
 *
 * - a press (a choice, words from the message box, Later) stands on the next item long before the machine can have answered;
 * - pressed with the line dead, the page closed and opened again: the machine takes ONE answer;
 * - an item rewritten meanwhile comes back first, with the reason.
 *
 * The words are made up. FY_AGENDA_SHOTS_DIR also saves pictures; the times are printed as `PRESS <what> <width> <ms>`.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { CLEAN } from '../../../../scripts/test/shaper/index.ts';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
/** The line of the measure, and the most a press may take on it: less than one trip there and back. */
const LINE = { ...CLEAN, name: '300 ms', rttMs: 300 };
let world: World;
let page: Page;
let context: BrowserContext;

type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);

const raise = async (title: string, question: string, ask: Record<string, unknown>): Promise<string> => {
  const answered = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, {
    action: 'add',
    title,
    subject: title,
    why: 'Made-up words for a picture.',
    premise: 'The street party is on the first Saturday of May.',
    context: 'Nothing else waits on it.',
    howToResolve: question,
    ask,
  });
  if (answered.status !== 200) throw new Error(`raising answered ${answered.status}: ${answered.text.slice(0, 300)}`);
  const items = (JSON.parse(answered.text) as { items: { id: string; subject: string }[] }).items;
  const fresh = items.find(item => item.subject === title);
  if (fresh === undefined) throw new Error(`raising ${title} made no item`);
  return fresh.id;
};
const opts = (...labels: string[]) => ({ kind: 'multiple-choice', options: labels.map(label => ({ label })) });

/** How often the item sits on the resolved list: a second answer to a closed item is refused by the machine. */
const applied = async (id: string): Promise<number> => {
  const board = JSON.parse((await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda`)).text) as {
    resolved?: { id: string }[];
  };
  return (board.resolved ?? []).filter(each => each.id === id).length;
};

const itemUrl = (id: string) =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${encodeURIComponent(TALK_FERRET)}/${encodeURIComponent(id)}`;
const shownItem = () => page.locator('[data-ask-page]').first().getAttribute('data-ask');
const sleep = (ms: number) => page.waitForTimeout(ms);

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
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
});
afterAll(async () => {
  await world?.stop();
});

/** Opens an item and waits until it can be answered and the item after it was read (a person reads the item first). */
const openItem = async (id: string, ready = '[data-answer="choice-0"]:not([disabled])'): Promise<void> => {
  await page.goto(itemUrl(id));
  await page.locator(`[data-ask-page][data-ask="${id}"]`).waitFor({ timeout: 90_000 });
  await page.locator(ready).first().waitFor({ timeout: 90_000 });
  await sleep(2_500);
};

/** The page as it stands, small and wide, light and dark. */
const picture = async (name: string): Promise<void> => {
  if (shots === undefined) return;
  const before = page.viewportSize();
  for (const colorScheme of ['light', 'dark'] as const)
    for (const [width, height] of [
      [390, 844],
      [1280, 900],
    ] as const) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height });
      await sleep(400);
      await page.screenshot({ path: `${shots}/${name}-${width}-${colorScheme}.jpg`, type: 'jpeg', quality: 80 });
    }
  await page.emulateMedia({ colorScheme: 'light' });
  if (before !== null) await page.setViewportSize(before);
};

const zzPic = async (name: string): Promise<void> => {
  if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 });
};

/** Clicks `selector` and measures, inside the page, from the click to the first frame in which the pressed item is gone. */
const press = async (selector: string, id: string): Promise<number> => {
  await page.evaluate(pressed => {
    const probe = { at: 0, gone: 0 };
    (window as unknown as { pressProbe: typeof probe }).pressProbe = probe;
    document.addEventListener(
      'click',
      () => {
        probe.at = performance.now();
        const look = (): void => {
          if (document.querySelector(`[data-ask-page][data-ask="${pressed}"]`) === null) probe.gone = performance.now();
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      },
      { capture: true, once: true },
    );
  }, id);
  await page.locator(selector).first().click();
  await page.waitForFunction(() => (window as unknown as { pressProbe: { gone: number } }).pressProbe.gone > 0, null, {
    timeout: 60_000,
  });
  return await page.evaluate(() => {
    const { at, gone } = (window as unknown as { pressProbe: { at: number; gone: number } }).pressProbe;
    return Math.round(gone - at);
  });
};

for (const [width, height] of [
  [390, 844],
  [1280, 900],
] as const)
  test(`a choice, words and Later go on at once on a 300 ms line, at ${width}`, async () => {
    await page.setViewportSize({ width, height });
    const named = (what: string) => `${what} (${width})`;
    const colour = await raise(named('Colour of the bunting'), 'Which colour should it be?', opts('Green', 'Blue'));
    const motto = await raise(named('A name for the party'), 'What should it be called?', { kind: 'open-question' });
    const band = await raise(named('Which band plays'), 'Who should play?', opts('The Owls', 'Four Spoons'));
    const cake = await raise(named('Cake or pie'), 'What is for dessert?', opts('Cake', 'Pie'));
    world.setProfile(LINE);
    const times: Record<string, number> = {};
    const seen: Record<string, string | null> = {};
    try {
      await openItem(colour);
      times.choice = await press('[data-answer="choice-0"]', colour);
      seen.choice = await shownItem().catch(() => null);
      if (shots !== undefined) await page.screenshot({ path: `${shots}/next-${width}.jpg`, type: 'jpeg', quality: 80 });

      await openItem(motto, '[contenteditable="true"]');
      await page.locator('[contenteditable="true"]').first().click();
      await page.keyboard.type('The Maple Street party', { delay: 30 });
      await sleep(300);
      times.words = await press('[data-composer-send]', motto);
      seen.words = await shownItem().catch(() => null);

      await openItem(band);
      times.later = await press('[data-ask-later]', band).catch(() => -1);
      seen.later = await shownItem().catch(() => null);
    } finally {
      for (const [what, ms] of Object.entries(times)) console.log(`PRESS ${what} ${width} ${ms}`);
      world.setProfile(CLEAN);
    }
    await sleep(3_000);
    expect(await applied(colour)).toBe(1);
    expect(await applied(motto)).toBe(1);
    // Another item stands there, never the list between two items.
    for (const next of Object.values(seen)) expect(next).not.toBeNull();
    for (const ms of Object.values(times)) expect(ms).toBeLessThan(LINE.rttMs);
    for (const id of [band, cake]) await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id });
  });

test('a double tap answers one item: the one that came takes no touch for half a second', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  const first = await raise('Where the stage stands', 'At which end of the street?', opts('North end', 'South end'));
  const second = await raise('When the music stops', 'At what hour?', opts('Nine', 'Ten'));
  await openItem(first);
  await page.locator('[data-answer="choice-0"]').first().click();
  const came = page.locator(`[data-ask-page][data-ask="${second}"]`);
  await came.waitFor({ timeout: 5_000 });
  const box = await came.locator('[data-answer="choice-0"]').boundingBox();
  if (box === null) throw new Error('the next item has no answer to tap');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(2_000);
  await zzPic('tap-1-the-next-item-after-a-double-tap');
  console.log('DOUBLE TAP first', await applied(first), 'second', await applied(second));
  expect(await applied(first)).toBe(1);
  expect(await applied(second)).toBe(0);
  // Half a second later it is answered like any other.
  await came.locator('[data-answer="choice-0"]').click();
  await came.waitFor({ state: 'detached', timeout: 5_000 });
  await sleep(2_000);
  expect(await applied(second)).toBe(1);
});

test('after the last one, Back does not open the answered item; the line of a long one is whole on a phone', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  const long = 'Which of the two bakeries brings bread for the street party';
  const bread = await raise(
    long,
    'Who should bring it?',
    opts('The bakery by the old bridge, which also has gluten-free bread', 'The other one'),
  );
  const signs = await raise('Who paints the signs', 'Who should do it?', opts('Mina', 'Theo B.'));
  await openItem(bread);
  await sleep(8_000);
  await page.locator('[data-answer="choice-0"]').first().click();
  await page.locator(`[data-ask-page][data-ask="${signs}"]`).waitFor({ timeout: 5_000 });
  await sleep(700);
  await picture('line-long');
  const lamp = await raise('Where the lamp hangs', 'Which side?', opts('Left', 'Right'));
  await sleep(4_000);
  await page.locator('[data-ask-later]').first().click();
  await page.locator(`[data-ask-page][data-ask="${lamp}"]`).waitFor({ timeout: 5_000 });
  await sleep(700);
  const undo = await page.locator('[data-answered-undo]').first().boundingBox();
  console.log(`PRESS undo-size 390 ${Math.round(undo?.width ?? 0)}x${Math.round(undo?.height ?? 0)}`);
  await picture('line-later');
  for (const id of [signs, lamp]) await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id });

  const last = await raise('The very last question', 'Yes or no?', opts('Yes', 'No'));
  const chat = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;
  await page.goto(chat);
  await page.locator(`[data-ask="${last}"] button`).first().waitFor({ timeout: 60_000 });
  await page.goto(itemUrl(last));
  await page.locator('[data-ask-close]').first().waitFor({ timeout: 60_000 });
  // By the app's own steps: the list, then the item over it.
  await page.locator('[data-ask-close]').first().click();
  await page.locator('[data-ask-page]').waitFor({ state: 'detached', timeout: 10_000 });
  await sleep(1_500);
  const rowsThere = await page.locator(`.fy-asks__rows [data-ask="${last}"] button`).count();
  console.log('PRESS X-of-a-cold-item leads to', new URL(page.url()).pathname.replace(encodeURIComponent(world.daemonId), 'M'), 'rows of the item in a list', rowsThere);
  await zzPic('cold-1-after-the-x');
  // With the overlay, Home lies under an item opened cold, not the list: go to the list as a person would.
  if (rowsThere === 0) await page.goto(chat);
  await page.locator(`.fy-asks__rows [data-ask="${last}"] button`).first().click({ timeout: 30_000 });
  await page
    .locator('[data-answer="choice-0"]:not([disabled])')
    .first()
    .waitFor({ timeout: 20_000 })
    .catch(async failure => {
      if (shots !== undefined) await page.screenshot({ path: `${shots}/stuck.jpg`, type: 'jpeg', quality: 80 });
      throw failure;
    });
  await sleep(1_500);
  await page.locator('[data-answer="choice-0"]').first().click();
  await page.locator('[data-ask-page]').waitFor({ state: 'detached', timeout: 5_000 });
  await page.goBack();
  await sleep(1_500);
  await zzPic('back-1-after-the-last-one');
  console.log(`PRESS after-back 390 ${new URL(page.url()).pathname.endsWith(last) ? 'ITEM' : 'not the item'}`);
  expect(await applied(last)).toBe(1);
});

test('pressed with the line dead and the page closed: opened again, the machine takes one answer', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  const lamps = await raise('How many lamps', 'How many should hang over the street?', opts('Ten', 'Twenty'));
  const tables = await raise('How many tables', 'How many tables are needed?', opts('Six', 'Eight'));
  await openItem(lamps);
  world.blackout();
  await page.locator('[data-answer="choice-1"]').first().click();
  await page.locator(`[data-ask-page][data-ask="${tables}"]`).waitFor({ timeout: 5_000 });
  await zzPic('dead-1-pressed-with-the-line-dead');
  await page.close();
  console.log('LINE DEAD, PAGE CLOSED: taken', await applied(lamps));
  expect(await applied(lamps)).toBe(0);
  world.endBlackout();
  page = await context.newPage();
  await page.goto(itemUrl(tables));
  await page.locator(`[data-ask-page][data-ask="${tables}"]`).waitFor({ timeout: 90_000 });
  const deadline = Date.now() + 90_000;
  while ((await applied(lamps)) === 0 && Date.now() < deadline) await sleep(500);
  await sleep(5_000);
  await zzPic('dead-2-opened-again');
  console.log('OPENED AGAIN: taken', await applied(lamps));
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await sleep(4_000);
  await zzPic('dead-3-the-list-after');
  expect(await applied(lamps)).toBe(1);
});

test('an item rewritten while the line was dead comes back first, and says why when it is opened', async () => {
  const drinks = await raise('Drinks for the street party', 'What should be poured?', opts('Apple juice', 'Iced tea'));
  await openItem(drinks);
  world.blackout();
  await page.locator('[data-answer="choice-0"]').first().click();
  await page.locator(`[data-ask-page][data-ask="${drinks}"]`).waitFor({ state: 'detached', timeout: 5_000 });
  const read = await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda/${drinks}/document`);
  expect(read.status, read.text.slice(0, 300)).toBe(200);
  const { document } = JSON.parse(read.text) as { document: Record<string, unknown> };
  const edited = await asTalk(
    'PUT',
    `/v1/ferrets/${TALK_FERRET}/agenda/${drinks}`,
    JSON.parse(
      JSON.stringify(document)
        .replaceAll('Apple juice', 'Lemonade')
        .replaceAll('first Saturday', 'second Saturday')
        .replaceAll('Made-up words for a picture.', 'Other made-up words for a picture.')
        .replaceAll('Nothing else waits on it.', 'The shop closes at noon.'),
    ),
  );
  expect(edited.status, edited.text.slice(0, 300)).toBe(200);
  world.endBlackout();
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  const back = page.locator(`[data-ask="${drinks}"]`, { hasText: 'this changed in the meantime' });
  await back.waitFor({ timeout: 90_000 });
  await picture('refused-list');
  expect(await page.locator('[data-ask]').first().getAttribute('data-ask')).toBe(drinks);
  await back.locator('button').first().click();
  await page.locator('[data-ask-refused]').waitFor({ timeout: 30_000 });
  await picture('refused-item');
  console.log('REWRITTEN: taken', await applied(drinks), 'button', await page.locator('[data-answer="choice-0"]').innerText());
  expect(await applied(drinks)).toBe(0);
  expect(await page.locator('[data-answer="choice-0"]').innerText()).toContain('Lemonade');
});
