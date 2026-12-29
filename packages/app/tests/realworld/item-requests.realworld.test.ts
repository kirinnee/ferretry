/**
 * A REQUEST ON AN ITEM, for real: a ferret's command stands at Ask me on the real daemon, the ferret writes an item that shows it, and the person answers it there in
 * real Chrome on a phone and on a wide window over the relay (`bad-network/world.ts` starts all of it).
 *
 * - one Request: its card stands under the item's own words, and its own buttons are the buttons at the bottom; a press there answers the Request itself;
 * - answered on one device it is over on the other one, with one line that says how, who and when, also after a reload;
 * - several: each in its own tab with its buttons in the card, and a list that ticks itself;
 * - no Requests window comes up over a card that is in front of the person.
 *
 * Every word is made up. With FY_ITEM_REQUESTS_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_ITEM_REQUESTS_SHOTS_DIR;
const say = (line: string): void => void process.stderr.write(`[requests] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

let world: World;
const windows: { readonly context: BrowserContext; readonly page: Page }[] = [];

const call = async (method: string, path: string, body?: unknown, by?: string): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body, by);
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
  return JSON.parse(answer.text);
};

const paired = async (width: number): Promise<Page> => {
  const target = await world.pairTarget();
  const { context, page } = await world.phone();
  await page.setViewportSize({ width, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  // The offer goes away by itself when the page moves on first.
  if (await offer.isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  windows.push({ context, page });
  return page;
};

const shot = async (page: Page, name: string): Promise<void> => {
  if (shots === undefined) return;
  // The notice that names the machine is waved off, so no picture holds it.
  const notice = page.locator('[data-paired-toast]');
  if (await notice.isVisible()) {
    await notice.locator('button').first().click();
    await notice.waitFor({ state: 'detached' });
  }
  await page.screenshot({
    path: `${shots}/${name}-${String(page.viewportSize()?.width ?? 0)}.jpg`,
    type: 'jpeg',
    quality: 72,
  });
};

/** A command of the ferret that stands at Ask me: the question GitHub's plugin raises, word for word its shape. */
const ask = async (deed: string, id: string, more: readonly string[] = []): Promise<string> => {
  if (world.raiseAs === undefined) throw new Error('this world has no in-process daemon');
  return await world.raiseAs(
    'git-accounts',
    {
      kind: 'choice',
      title: `Tal wants to ${deed}`,
      why: [
        '- Repository: `octo/garden`',
        '- Branch: `main`',
        '- Commits: 2',
        '- Ferret: `Tal`',
        '',
        'Water the beds at night',
        '',
        'Name the paths',
        ...more,
      ].join('\n'),
      options: [{ label: 'Allow once' }, { label: 'No' }],
      about: { kind: 'ferret', ref: TALK_FERRET },
    },
    `ask-${id}`,
    `gh-ask:${id}:1`,
  );
};

interface Shown {
  readonly id: string;
  readonly state: string;
  readonly ended?: { readonly said: string };
}
const requestsOn = async (item: string): Promise<readonly Shown[]> =>
  ((await call('GET', `/v1/agendas/${item}`)) as { requests?: readonly Shown[] }).requests ?? [];
const until = async (what: string, holds: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 80; tries += 1) {
    if (await holds()) return;
    await sleep(500);
  }
  throw new Error(`never came: ${what}`);
};
const waits = async (): Promise<readonly string[]> =>
  ((await call('GET', '/v1/agenda/asks?in=me')) as { rows: readonly { title: string }[] }).rows.map(row => row.title);
const itemUrl = (id: string): string =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${id}`;

let topic = '';
const show = async (title: string, now: string, tabs: readonly object[]): Promise<string> =>
  (
    (await call(
      'POST',
      '/v1/agendas',
      {
        item: {
          topic,
          title,
          type: 'got-it',
          overview: [
            { label: 'You wanted', text: 'The garden page for everybody' },
            { label: 'Checked', text: 'All 214 tests are green' },
          ],
          now,
          after: 'Then it is out, and I tell you.',
          tabs,
        },
      },
      TALK_FERRET,
    )) as { id: string }
  ).id;
/** No Requests window over a card that stands in front of the person, now or in the next moments. */
const noWindow = async (page: Page): Promise<void> => {
  for (let tries = 0; tries < 6; tries += 1) {
    expect(await page.locator('[data-requests-modal]').count()).toBe(0);
    await sleep(400);
  }
};
/** As a person presses: a button that had just moved (a notice over the page came or went) says so, and is pressed again. */
const press = async (page: Page, button: Locator): Promise<void> => {
  for (let tries = 1; tries <= 4; tries += 1) {
    await sleep(700);
    await button.click();
    await sleep(300);
    if ((await page.locator('[data-request-too-soon]').count()) === 0) return;
    say(`press ${tries} came too soon: the button had just moved`);
  }
  throw new Error('four presses, and the button never stood still');
};
const both = (): readonly [Page, Page] => {
  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  return [phone, desk];
};

/** Waits for the window, which comes by itself for a Request with no card in front, and puts it off as a person does. The page under it takes no tap for half a second then, so the next press comes as a person's does: a moment later. */
const putOff = async (page: Page): Promise<void> => {
  const later = page.locator('[data-requests-later]');
  await later.waitFor({ timeout: 30_000 });
  await later.click();
  await sleep(800);
};

/** The relay lets in 30 new connections a minute, as the real one does, and each page opens about eight: a test begins when the ones before are forgotten. */
const forgotten = (): Promise<void> => sleep(61_000);

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 37, relay: true, talk: true, board: false });
  topic = (
    (await call(
      'POST',
      '/v1/topics',
      { topic: { title: 'Garden page', premise: 'Everybody can read the garden page.', context: '', tabs: [] } },
      TALK_FERRET,
    )) as { id: string }
  ).id;
  await paired(390);
  await paired(1280);
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

test('one Request: its card under the words, its own buttons at the bottom; a press there answers it, on every device', async () => {
  const asked = await ask('push 2 commits to main', 'ab12');
  const item = await show('The garden page can go out', 'The page is ready and checked.\n\nAllow the push.', [
    { id: 'push', 'from-request': 'waiting' },
  ]);
  expect(await requestsOn(item)).toEqual([{ id: asked, state: 'open' }]);
  const [phone, desk] = both();
  for (const page of [phone, desk]) {
    await page.goto(itemUrl(item));
    await page.locator(`[data-item-request="${asked}"] [data-right-question]`).waitFor({ timeout: 90_000 });
    await noWindow(page);
    const card = page.locator(`[data-item-request="${asked}"]`);
    await card.scrollIntoViewIfNeeded();
    const yes = page.locator('[data-dock-request] [data-right-question-answer="Allow once"]');
    await yes.and(page.locator(':enabled')).waitFor({ timeout: 60_000 });
    expect(await card.locator('[data-right-question-answer]').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Got it' }).count()).toBe(0);
    const box = await yes.boundingBox();
    expect((box?.y ?? 9_999) + (box?.height ?? 0), 'the yes is in sight').toBeLessThanOrEqual(844);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(43);
    await shot(page, '1-item');
  }
  await phone.emulateMedia({ colorScheme: 'dark' });
  await shot(phone, '1-item-dark');
  await phone.emulateMedia({ colorScheme: 'light' });
  await press(phone, phone.locator('[data-dock-request] [data-right-question-answer="Allow once"]'));
  await until('the machine has the yes', async () => (await requestsOn(item))[0]?.ended?.said === 'yes');
  // One press was for both: the item is read as well, and the phone goes back to where he came from, as after every Got it.
  await until('the item waits no more', async () => !(await waits()).includes('The garden page can go out'));
  await phone.locator('[data-dock-request]').waitFor({ state: 'detached', timeout: 60_000 });
  await phone.goto(itemUrl(item));
  for (const page of [phone, desk]) {
    await page.locator(`[data-item-request="${asked}"][data-item-request-state="ended"]`).waitFor({ timeout: 60_000 });
    expect(await page.locator(`[data-item-request="${asked}"]`).innerText()).toMatch(
      /^Allowed · you · \d+:\d\d [AP]M \S+$/u,
    );
    expect(await page.locator('[data-dock-request] button').count()).toBe(0);
    await shot(page, '2-answered');
  }
  await desk.reload();
  await desk.locator(`[data-item-request="${asked}"][data-item-request-state="ended"]`).waitFor({ timeout: 90_000 });
  const open = await waits();
  say(`waits: ${open.join(' | ')}`);
  expect(open).not.toContain('The garden page can go out');
  expect(open).not.toContain('Tal wants to push 2 commits to main');
});

test('two Requests: each in its own tab, a list that ticks itself, and nothing to answer at the bottom', async () => {
  await forgotten();
  const [push, label] = [await ask('push 1 commit to main', 'cd34'), await ask('delete the label “old”', 'ef56')];
  const item = await show('Two last steps before the evening', 'Both are checked.\n\nAnswer each one.', [
    { id: 'push', 'from-request': push },
    { id: 'label', 'from-request': label },
  ]);
  const [phone, desk] = both();
  for (const page of [phone, desk]) {
    await page.goto(itemUrl(item));
    const todo = page.locator('[data-item-tab]').filter({ hasText: 'To do' });
    await todo.waitFor({ timeout: 90_000 });
    // No card is in front of the person here.
    await putOff(page);
    expect(await page.locator('[data-dock-request]').count()).toBe(0);
    await todo.click();
    await page.locator('[data-requests-todo]').filter({ visible: true }).waitFor();
    expect(await page.locator('[data-request-line]').count()).toBe(2);
    await shot(page, '3-to-do');
  }
  await desk.locator(`[data-request-line="${push}"] button`).click();
  const no = desk.locator(`[data-item-request="${push}"] [data-right-question-answer="No"]`);
  await no.waitFor({ timeout: 60_000 });
  await shot(desk, '4-own-tab');
  await press(desk, no);
  await until('the machine has the no', async () => (await requestsOn(item))[0]?.ended?.said === 'no');
  expect((await requestsOn(item))[1]?.state).toBe('open');
  await phone.locator(`[data-request-line="${push}"][data-done]`).waitFor({ timeout: 60_000 });
  await shot(phone, '5-ticked');
  expect(await waits()).toContain('Two last steps before the evening');
});

/** What a person sees of the buttons at the bottom on a phone with its browser's bars, and lower: `whole`, or what lies over the upper or lower edge. */
const bottomAt = async (page: Page, height: number): Promise<readonly string[]> => {
  await page.setViewportSize({ width: 390, height });
  await sleep(900);
  return await page.locator('[data-dock-request] button').evaluateAll(buttons =>
    buttons.map(button => {
      const { left, width, top, bottom } = button.getBoundingClientRect();
      const free = (y: number): boolean => button.contains(document.elementFromPoint(left + width / 2, y));
      return `${button.textContent?.trim() ?? ''}: ${bottom <= innerHeight && free(top + 3) && free(bottom - 3) ? 'whole' : 'cut'}`;
    }),
  );
};

test('a long command under long words, on a phone: the bottom leads to the card first, then all its buttons stand there whole', async () => {
  await forgotten();
  // Another request waits in the line at the top, which takes its height from the page.
  await ask('name the paths', 'ab79');
  const lines = Array.from({ length: 24 }, (_, at) => `Bed ${at + 1}: water it at night, and write down how much.`);
  const asked = await ask('push 40 commits to main', 'ab78', ['', lines.join('\n\n')]);
  const words = Array.from(
    { length: 5 },
    (_, at) => `Part ${at + 1} of the garden is checked, and nothing in it is broken.`,
  );
  const item = await show('Forty small changes of the beds', `${words.join('\n\n')}\n\nAllow the push.`, [
    { id: 'push', 'from-request': asked },
  ]);
  const [phone] = both();
  await phone.goto(itemUrl(item));
  await phone.locator(`[data-item-request="${asked}"]`).waitFor({ timeout: 90_000 });
  await putOff(phone);
  const look = phone.locator('[data-dock-request] [data-request-look]');
  await look.waitFor({ timeout: 30_000 }).catch(async () => {
    const seen = await phone.evaluate(() => ({
      dock: document.querySelector('[data-dock-request]')?.textContent ?? 'no row at the bottom',
      card: document.querySelector('[data-item-request]')?.outerHTML.slice(0, 600) ?? 'no request on the item',
      window: document.querySelector('[data-requests-modal]') !== null,
    }));
    await shot(phone, '6-not-as-meant');
    throw new Error(`the bottom does not lead to the request: ${JSON.stringify(seen)}`);
  });
  // Only the answer that gives nothing stands there before the end of the card was seen.
  expect(await phone.locator('[data-dock-request] [data-right-question-answer]').allInnerTexts()).toEqual(['No']);
  await phone.locator('[data-requests-bar]').waitFor({ timeout: 30_000 });
  for (const height of [660, 560])
    expect([height, await bottomAt(phone, height)]).toEqual([height, ['See the request: whole', 'No: whole']]);
  await shot(phone, '6-low-unseen');
  await phone.setViewportSize({ width: 390, height: 844 });
  await sleep(900);
  await shot(phone, '6-long-unseen');
  await look.click();
  const no = phone.locator('[data-dock-request] [data-right-question-answer="No"]');
  // The command is longer than its box: the press leads to the card, and the yes waits until the box was read to its end too.
  await phone.locator('[data-dock-request] [data-right-question-gate]').waitFor({ timeout: 30_000 });
  const yes = phone.locator('[data-dock-request] [data-right-question-answer="Allow once"]');
  expect(await yes.isDisabled()).toBe(true);
  // The card came with its end; the page's own head may lie over the first line of the command. So the line over the buttons is pressed, as a person does: to the first line, then to the end.
  const way = phone.locator('[data-dock-request] button[data-right-question-gate]');
  let presses = 0;
  for (; presses < 3 && (await yes.isDisabled()); presses += 1) {
    // The yes may come free just before the press: the line is gone then.
    await way.click({ timeout: 2_000 }).catch(() => undefined);
    await yes
      .and(phone.locator(':enabled'))
      .waitFor({ timeout: 1_500 })
      .catch(() => undefined);
  }
  say(`the way was pressed ${presses} times`);
  expect(presses, 'the way was pressed').toBeGreaterThan(0);
  await yes.and(phone.locator(':enabled')).waitFor({ timeout: 30_000 });
  // For five seconds a page that nobody touched may still push a text away that was read; after them it stays read, also in a lower window.
  await sleep(5_700);
  for (const height of [660, 560])
    expect([height, await bottomAt(phone, height)]).toEqual([height, ['Allow this command: whole', 'No: whole']]);
  await phone.setViewportSize({ width: 390, height: 844 });
  await sleep(900);
  await shot(phone, '7-long-seen');
  const cut = await phone.locator('[data-dock-request]').evaluate(box => box.scrollHeight - box.clientHeight);
  expect(cut, 'no button is cut off').toBeLessThanOrEqual(1);
  for (const button of await phone.locator('[data-dock-request] [data-right-question-answer]').all()) {
    const box = await button.boundingBox();
    expect((box?.y ?? 9_999) + (box?.height ?? 0)).toBeLessThanOrEqual(844);
  }
  await press(phone, no);
  await until('the machine has the no', async () => (await requestsOn(item))[0]?.ended?.said === 'no');
});
