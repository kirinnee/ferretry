/**
 * THE ACT OF AN ITEM IS ITS BOTTOM BUTTON, for real: three specs on the real daemon, shown by one item of their ferret, approved there in real Chrome on a phone and
 * on a wide window over the relay (`bad-network/world.ts` starts all of it).
 *
 * - three questions of the board are ONE row; the item lists them, each has its own Approve in its own tab, and the list ticks itself;
 * - the button is off until the whole spec stood on the screen with what to look at before it; words typed to the item press nothing;
 * - each yes is for its own task and version, on the board's own word; the last one gives the item back to its ferret;
 * - an item with one spec has the button at its bottom: first the way to the spec, then the yes;
 * - "Open task" and "Open topic" open the original beside the item, which stays; a yes pressed on either is given on both at once;
 * - the item goes: the question that still waits is in no list, can be answered on its task's page, and stands on the next item that shows it.
 *
 * Every word is made up. With FY_ITEM_ACTS_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_ITEM_ACTS_SHOTS_DIR;
const say = (line: string): void => void process.stderr.write(`[acts] ${line}\n`);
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

/** The yes is off until the end of the text was in sight, and says so. */
const readToTheEnd = async (page: Page, yes: Locator, name: string): Promise<void> => {
  await page.locator('[data-act-end]').waitFor({ state: 'attached', timeout: 90_000 });
  expect([await yes.isDisabled(), (await yes.innerText()).trim()]).toEqual([true, 'Read to the end first']);
  await shot(page, `${name}-top`);
  await page.locator('[data-act-end]').scrollIntoViewIfNeeded();
  await yes.and(page.locator(':enabled')).waitFor({ timeout: 90_000 });
};

const spec = (what: string): string =>
  [
    ['Goal', `${what}, and nobody waits.`],
    ['Done when', '- G1: the page opens in two seconds'],
    ['Fits with the open work', 'nothing fits: it stands alone'],
    ['Approach', Array.from({ length: 14 }, (_, at) => `Step ${at + 1} of: ${what}.`).join('\n\n')],
    ['Decisions', '- as it was [rule]\n- a grey box stands there first [new]'],
    ['Not doing', 'No new look.'],
    ['Risk', 'A picture can come late.'],
    ['Repos', 'shop'],
    ['Built check', '- run: `bun test` (proves G1)'],
    ['Proven check', 'none'],
    ['Rollback', 'Put the old page back.'],
    ['Plans', '- change the page\n- look at it'],
  ]
    .map(([name, words]) => `## ${name}\n\n${words}\n`)
    .join('\n');

/** A task of the ferret whose spec waits for the person's yes. */
const waiting = async (title: string, kind: 'make' | 'find-out' = 'make'): Promise<string> => {
  const made = (await call('POST', '/v1/board/tasks', {
    kind: 'feature',
    title,
    assignee: TALK_FERRET,
    ask: { text: `${title}, please`, source: 'owner' },
  })) as { task?: { id: string }; card?: { id: string } };
  const id = (made.task ?? made.card)?.id ?? '';
  expect(id).toMatch(/^[A-Z][0-9]+$/u);
  await call('POST', `/v1/board/tasks/${id}/triage`, {
    triage: {
      kind,
      size: 'large',
      clarity: {
        answers: {
          doneCheckable: true,
          placeKnown: true,
          approachKnown: kind === 'make',
          inputsReachable: true,
          noBlockingUnknowns: true,
          easyToUndo: true,
        },
        goalUnclear: false,
      },
      assumptions: [],
      discovery: null,
      risk: { level: 'low', tags: [] },
      emergency: false,
    },
  });
  const read = JSON.stringify(await call('GET', `/v1/board/tasks/${id}`));
  if (kind === 'make' && !read.includes('"stage":"spec"'))
    await call('POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec' }, TALK_FERRET);
  return id;
};
const writeSpec = async (id: string, what: string) =>
  await call('PUT', `/v1/board/tasks/${id}/spec`, { markdown: spec(what) }, TALK_FERRET);

interface Hung {
  readonly id: string;
  readonly thing: string;
  readonly state: string;
  readonly ended?: { readonly said: string };
}
const actsOn = async (item: string): Promise<readonly Hung[]> =>
  ((await call('GET', `/v1/agendas/${item}`)) as { hung?: readonly Hung[] }).hung ?? [];
const until = async (what: string, holds: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 80; tries += 1) {
    if (await holds()) return;
    await sleep(500);
  }
  throw new Error(`never came: ${what}`);
};
/** The titles of what waits for the person, in the one list every screen reads. */
const waits = async (): Promise<readonly string[]> =>
  ((await call('GET', '/v1/agenda/asks?in=me')) as { rows: readonly { title: string }[] }).rows.map(row => row.title);

const itemUrl = (id: string): string =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${id}`;

const taskUrl = (id: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/task/${id}`;

let topic = '';
const itemOf = (title: string, tasks: readonly string[], now: string) => ({
  topic,
  title,
  type: 'got-it',
  overview: [
    { label: 'You wanted', text: 'Open in under 2 seconds' },
    { label: 'Found', text: 'The map loads before anybody asks for it' },
  ],
  now,
  after: 'Then I build it.',
  tabs: tasks.map(task => ({ id: task.toLowerCase(), 'from-work': 'spec', task })),
});
const show = async (title: string, tasks: readonly string[], over: object = {}): Promise<string> =>
  (
    (await call(
      'POST',
      '/v1/agendas',
      {
        item: {
          ...itemOf(
            title,
            tasks,
            'The shop page takes six seconds to open on a phone. The cause is found, nothing is changed yet.\n\nRead each spec and approve it.',
          ),
          ...over,
        },
      },
      TALK_FERRET,
    )) as { id: string }
  ).id;

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 31, relay: true, talk: true, board: false });
  topic = (
    (await call(
      'POST',
      '/v1/topics',
      { topic: { title: 'Shop page', premise: 'The shop page opens in two seconds.', context: '', tabs: [] } },
      TALK_FERRET,
    )) as { id: string }
  ).id;
  await paired(390);
  await paired(1280);
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

test('three specs: one row, each its own yes in its own tab, and a list that ticks itself', async () => {
  const things = ['Load the map later', 'Smaller pictures', 'Faster search'];
  const tasks: string[] = [];
  for (const title of things) tasks.push(await waiting(title));
  const item = await show('The shop page is slow', tasks);
  for (const [at, id] of tasks.entries()) await writeSpec(id, things[at] ?? '');
  await until('three acts on the item', async () => (await actsOn(item)).length === 3);
  const open = await waits();
  say(`waits: ${open.join(' | ')}`);
  expect(open.filter(title => title.startsWith('Approve the spec'))).toEqual([]);
  expect(open.filter(title => title === 'The shop page is slow')).toHaveLength(1);

  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  for (const page of [phone, desk]) {
    await page.goto(itemUrl(item));
    await page.locator('[data-acts-to-list]').waitFor({ timeout: 90_000 });
    // Several acts: no answer at the bottom, and no Got it that would put the item away.
    expect(await page.locator('[data-dock-act]').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Got it' }).count()).toBe(0);
    await shot(page, '1-now');
    await page.locator('[data-acts-to-list]').click();
    await page.locator('[data-acts-todo]').filter({ visible: true }).waitFor();
    expect(await page.locator('[data-act-row]').count()).toBe(3);
    await shot(page, '2-to-do');
  }
  // Each window approves in turn; the other one hears of it by itself.
  for (const [at, id] of tasks.entries()) {
    const page = at % 2 === 0 ? phone : desk;
    const other = page === phone ? desk : phone;
    if (!(await page.locator('[data-acts-todo]').isVisible()))
      await page.locator('[data-item-tab]').filter({ hasText: 'To do' }).click();
    await page.locator(`[data-act-row="${id}"] button`).click();
    const yes = page.locator(`[data-act="${id}"] [data-act-yes]`);
    await page.locator(`[data-act-note="${id}"]`).waitFor({ timeout: 90_000 });
    await readToTheEnd(page, yes, `3-spec-${at + 1}`);
    expect(await page.locator(`[data-act-note="${id}"]`).innerText()).toContain('a grey box stands there first');
    const box = await yes.boundingBox();
    expect((box?.y ?? 9_999) + (box?.height ?? 0), 'the yes is in sight').toBeLessThanOrEqual(844);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(43);
    await shot(page, `3-spec-${at + 1}`);
    await yes.click();
    await page.locator(`[data-act="${id}"][data-act-state="ended"]`).waitFor({ timeout: 60_000 });
    if (at === 0) await shot(page, '4-approved');
    await until('the board has the yes', async () => {
      const read = (await call('GET', `/v1/board/tasks/${id}/spec`)) as { canApprove: boolean };
      return !read.canApprove;
    });
    // One yes is for one thing: the ones after it still wait.
    for (const later of tasks.slice(at + 1))
      expect(((await call('GET', `/v1/board/tasks/${later}/spec`)) as { canApprove: boolean }).canApprove).toBe(true);
    await other.locator('[data-item-tab]').filter({ hasText: 'To do' }).click();
    await other.locator(`[data-act-row="${id}"][data-done]`).waitFor({ timeout: 60_000 });
    if (at === 0) await shot(other, '5-ticked');
  }
  await until('the item is its ferret’s turn', async () => !(await waits()).includes('The shop page is slow'));
  expect((await actsOn(item)).map(act => act.ended?.said)).toEqual(['yes', 'yes', 'yes']);
});

test('one spec: the bottom button leads to it, then it is the yes; words press nothing; a new version takes its place', async () => {
  const id = await waiting('Empty the cache once');
  // The ferret wrote no tab, only which task it is about: the machine gives it the spec's.
  const noTab = { tabs: 'not-needed', links: { tasks: [id] } };
  const item = await show('The cache is full', [id], noTab);
  await writeSpec(id, 'Empty the cache');
  await until('one act', async () => (await actsOn(item)).length === 1);
  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  // Its task's own page, opened and left: that is no reading, so the item asks for the end all the same.
  await desk.goto(taskUrl(id));
  const own = desk.locator('.fy-work-approve button');
  // Its words come once the whole text stands there.
  await own.filter({ hasText: 'Read to the end first' }).waitFor({ timeout: 90_000 });
  expect(await own.isDisabled()).toBe(true);
  await shot(desk, '7-task-unread');
  for (const page of [desk, phone]) {
    await page.goto(itemUrl(item));
    const read = page.locator('[data-answer="act:read"]');
    await read.waitFor({ timeout: 90_000 });
    expect(await page.locator('[data-answer="act:yes"]').count()).toBe(0);
    await shot(page, '6-one');
    await read.click();
    await readToTheEnd(page, page.locator('[data-answer="act:yes"]'), '7-one');
    await shot(page, '7-one-read');
    if (page === phone) {
      await page.emulateMedia({ colorScheme: 'dark' });
      await shot(page, '7-one-dark');
      await page.emulateMedia({ colorScheme: 'light' });
    }
  }
  // The mark in the tab leads to the task itself, beside the item, which stays.
  await desk.locator('[data-open-task]').filter({ visible: true }).first().click();
  await own.waitFor({ timeout: 60_000 });
  expect(desk.url()).toBe(itemUrl(item));
  await shot(desk, '7-task-beside');
  // Nothing beside the task offers a Got it: that would put the item away with its yes unanswered.
  expect(await desk.getByRole('button', { name: 'Got it' }).count()).toBe(0);
  // It was read to its end on the item: the task's own page says so, and its yes stands open at once.
  expect([(await own.innerText()).trim(), await own.isDisabled()]).toEqual(['Approve version 1', false]);
  expect(await desk.getByText('You read this version here before.').isVisible()).toBe(true);
  await desk.goto(itemUrl(item));
  // Words to the item: it rests at once on every window, and a yes is refused by the machine too.
  const read = (await call('GET', `/v1/agendas/${item}`)) as { etag: string };
  await call('POST', `/v1/agendas/${item}/answer`, {
    etag: read.etag,
    reply: { type: 'words', text: 'yes, do it' },
  });
  await phone.locator('[data-act-rests]').waitFor({ timeout: 60_000 });
  expect(await phone.locator('[data-answer="act:yes"]').count()).toBe(0);
  await shot(phone, '8-rests');
  expect(((await call('GET', `/v1/board/tasks/${id}/spec`)) as { canApprove: boolean }).canApprove).toBe(true);
  await phone.locator('[data-act-show]').click();
  await phone.locator('[data-answer="act:yes"]').and(phone.locator(':enabled')).waitFor({ timeout: 60_000 });
  // Its ferret answers the words on the item, as it is told to.
  const answered = (await call('GET', `/v1/agendas/${item}`)) as { etag: string };
  await call(
    'PUT',
    `/v1/agendas/${item}`,
    {
      etag: answered.etag,
      stillTrue: ['overview'],
      item: { ...itemOf('The cache is full', [id], 'Please press Approve below: words press nothing.'), ...noTab },
    },
    TALK_FERRET,
  );
  // The spec is written anew under the finger: the old yes is gone, the new one asks to be read.
  await writeSpec(id, 'Empty the cache at night');
  await until('version 2 waits', async () => (await actsOn(item)).some(act => act.state !== 'ended'));
  // The text under his eyes stays until he asks for the new one; until then nothing can be approved.
  const newYes = phone.locator('[data-answer="act:yes"]');
  await phone.locator('[data-newer] button').waitFor({ timeout: 60_000 });
  await newYes.filter({ hasText: 'Read version 2 first' }).waitFor({ timeout: 60_000 });
  expect(await newYes.isDisabled()).toBe(true);
  await shot(phone, '9-new-version');
  await phone.locator('[data-newer] button').click();
  await readToTheEnd(phone, newYes, '9-new-version-read');
  await phone.locator('[data-answer="act:yes"]').click();
  await phone.locator('[data-act-ended="yes"]').waitFor({ timeout: 60_000 });
  await shot(phone, '10-done');
  await until('the board has the yes', async () => {
    const now = (await call('GET', `/v1/board/tasks/${id}/spec`)) as { canApprove: boolean };
    return !now.canApprove;
  });
});

/** The parts of the page that a press on "Open task" or "Open topic" moves, and what they hide of each other. */
const placesOf = async (page: Page) =>
  await page.evaluate(() => {
    const seen = (selector: string) => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      if (box === undefined || box.width === 0 || box.height === 0) return undefined;
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { left: box.left, right: box.right, inSight: top?.closest(selector) !== null && top !== null };
    };
    return {
      item: seen('.fy-overlay__panel'),
      side: seen('[data-ferret-side]'),
      tabs: [...document.querySelectorAll('[data-ferret-side] [data-phone-chip]')].map(
        tab => tab.getAttribute('data-phone-chip') ?? '',
      ),
    };
  });

test('the task stands beside its item: one tab, the words typed stay, and one yes is given on both within a second', async () => {
  const desk = windows[1]?.page;
  if (desk === undefined) throw new Error('two windows are needed');
  for (const pressedOn of ['the item', 'the task'] as const) {
    const title = `Tidy shelf from ${pressedOn}`;
    const id = await waiting(title);
    const overview = [
      { label: 'You wanted', text: `A tidy shelf, yes given on ${pressedOn}` },
      { label: 'Found', text: 'Three boxes are empty' },
    ];
    const item = await show(`The shelf, by ${pressedOn}`, [id], {
      overview,
      tabs: 'not-needed',
      links: { tasks: [id] },
    });
    await writeSpec(id, title);
    await until('one act', async () => (await actsOn(item)).length === 1);
    await desk.goto(itemUrl(item));
    await desk.locator('[data-answer="act:read"]').click({ timeout: 90_000 });
    const onItem = desk.locator('[data-answer="act:yes"]');
    await readToTheEnd(desk, onItem, '12-beside');
    const box = desk.locator('textarea, [contenteditable="true"]').filter({ visible: true }).last();
    await box.click();
    await desk.keyboard.type('a word for later');
    const chosen = await desk.locator('[data-item-tab][aria-selected="true"]').allInnerTexts();
    const open = desk.locator('[data-open-task]').filter({ visible: true }).first();
    await open.click();
    const onTask = desk.locator('[data-ferret-side] .fy-work-approve button');
    await onTask.and(desk.locator(':enabled')).waitFor({ timeout: 60_000 });
    await open.click();
    await sleep(500);
    const places = await placesOf(desk);
    say(`beside: ${JSON.stringify(places)}`);
    expect(desk.url()).toBe(itemUrl(item));
    expect([places.item?.inSight, places.side?.inSight]).toEqual([true, true]);
    expect(places.item?.right ?? 9_999).toBeLessThanOrEqual((places.side?.left ?? 0) + 1);
    expect(places.tabs.filter(tab => tab.endsWith(`:${id}`))).toHaveLength(1);
    expect(await desk.locator('[data-item-tab][aria-selected="true"]').allInnerTexts()).toEqual(chosen);
    expect(await desk.getByText('a word for later').first().isVisible()).toBe(true);
    expect(await desk.getByRole('button', { name: 'Got it' }).count()).toBe(0);
    await shot(desk, `12-both-${pressedOn.replace('the ', '')}`);
    // Watched from the page itself: from the press until the other place offers no yes any more.
    const other = pressedOn === 'the item' ? '[data-ferret-side] .fy-work-approve button' : '[data-answer="act:yes"]';
    await desk.evaluate(selector => {
      const began = performance.now();
      const at = globalThis as unknown as { given?: number };
      at.given = undefined;
      const look = (): void => {
        const offers = [...document.querySelectorAll<HTMLButtonElement>(selector)].some(each => !each.disabled);
        if (offers) requestAnimationFrame(look);
        else at.given = performance.now() - began;
      };
      document.addEventListener('click', () => requestAnimationFrame(look), { once: true, capture: true });
    }, other);
    await (pressedOn === 'the item' ? onItem : onTask).click();
    await desk.waitForFunction(() => (globalThis as unknown as { given?: number }).given !== undefined, null, {
      timeout: 30_000,
    });
    const given = await desk.evaluate(() => (globalThis as unknown as { given: number }).given);
    say(`a yes on ${pressedOn}: the other place offers none after ${String(Math.round(given))} ms`);
    await until('the item has its yes', async () => (await actsOn(item))[0]?.ended?.said === 'yes');
    // Whichever was pressed, the item says that it is approved.
    await desk.locator('[data-act-ended="yes"]').waitFor({ timeout: 30_000 });
    // And the task says no more that it waits for an answer: only the item's Got it is left. (Its page reads itself anew every 30 s anyway.)
    await desk.locator('[data-ferret-side] [data-section="asks"]').waitFor({ state: 'detached', timeout: 10_000 });
    await sleep(1_500);
    expect(await desk.locator(`${other}:enabled`).count()).toBe(0);
    await shot(desk, `13-given-on-${pressedOn.replace('the ', '')}`);
    expect(given, 'the other place has it within a second or two').toBeLessThan(2_000);
    const told = (await call('GET', `/v1/ferrets/${TALK_FERRET}/sends`)) as { sends: readonly { message: string }[] };
    const words = told.sends.map(send => send.message).filter(message => message.includes(id));
    say(`the ferret was told: ${JSON.stringify(words.map(message => message.slice(0, 200)))}`);
    expect(words.filter(message => /approved/iu.test(message)).length).toBeLessThanOrEqual(1);
  }
});

test('"Open task" and a sign in the item\'s words: beside it where there is room, else to the chat, and Back is the item', async () => {
  const id = await waiting('Paint the door');
  const sign = `#T${topic.slice(1)}`;
  const item = await show('The door is old', [id], {
    overview: [
      { label: 'You wanted', text: 'A blue door' },
      { label: 'Found', text: 'The paint comes off' },
    ],
    now: `The door is old. It is all in ${sign} and in &${id}.\n\nRead the spec and approve it.`,
  });
  await writeSpec(id, 'Paint the door');
  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  const steps = [
    { page: desk, width: 1280, stays: true },
    { page: desk, width: 860, stays: false },
    { page: phone, width: 390, stays: false },
  ];
  for (const { page, width, stays } of steps) {
    await page.setViewportSize({ width, height: 844 });
    for (const what of ['#T', '&F', 'Open task'] as const) {
      await page.goto(itemUrl(item));
      const sheet = page.locator('[data-overlay-screen]');
      await sheet.waitFor({ timeout: 90_000 });
      // Opened cold, the chat under the item comes a moment after it: a press before that finds no column yet and goes to the chat.
      if (width > 767) await page.locator('.fy-ferret-row').waitFor({ state: 'attached', timeout: 60_000 });
      if (what === 'Open task') {
        const open = page.locator('[data-open-task]').filter({ visible: true }).first();
        await until('the tab of the task', async () => {
          await page.locator('[data-item-tab]').filter({ hasText: 'Paint the door' }).first().click();
          return await open.isVisible();
        });
        await open.click();
      } else {
        const link = sheet
          .locator('a, button')
          .filter({ hasText: what === '#T' ? sign : id })
          .filter({ visible: true });
        await link.first().click({ timeout: 60_000 });
      }
      await sleep(1_500);
      const places = await placesOf(page);
      say(`${String(width)} ${what}: ${page.url().replace(/^.*\/d\/[^/]+/u, '')} ${JSON.stringify(places)}`);
      await shot(page, `14-${what.replace(/[^a-z]/giu, '')}`);
      if (stays) {
        expect(page.url()).toBe(itemUrl(item));
        expect([places.item?.inSight, places.side?.inSight]).toEqual([true, true]);
      } else {
        expect(page.url()).not.toBe(itemUrl(item));
        expect(places.item).toBeUndefined();
        await page.goBack();
        await sheet.waitFor({ timeout: 30_000 });
        expect(page.url()).toBe(itemUrl(item));
      }
    }
  }
  await desk.setViewportSize({ width: 1280, height: 844 });
  await call('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: item }, TALK_FERRET);
});

/** A design of two pages, handed over by the ferret. */
const design = async (id: string, words: readonly string[]): Promise<void> => {
  const at = `/v1/board/tasks/${id}/design`;
  const pages = words.map((word, index) => {
    const lines = Array.from({ length: 40 }, (_, line) => `Line ${line + 1}: ${word}.`).join('\n\n');
    const text = `# Page ${index + 1}\n\n${lines}\n`;
    const sha = createHash('sha256').update(text).digest('hex');
    return { text, page: { id: `page-${index + 1}`, title: `Page ${index + 1}`, sha, bytes: Buffer.byteLength(text) } };
  });
  for (const { text, page } of pages) await call('PUT', `${at}/parts/${page.sha}`, { kind: 'page', text }, TALK_FERRET);
  const handed = (await call(
    'PUT',
    at,
    { content: { pages: pages.map(each => each.page), pictures: [] } },
    TALK_FERRET,
  )) as { design: { state: string } };
  expect(handed.design.state).toBe('waits');
};

test('a design of two pages read on its task is read on the item, and the other way round; a new version asks again', async () => {
  const id = await waiting('Show the shelves', 'find-out');
  await design(id, ['the shelves stand left', 'the lamp is small']);
  const item = await show('The shelves are drawn', [id], {
    tabs: [{ id: 'design', 'from-work': 'design', task: id }],
    overview: [
      { label: 'You wanted', text: 'Shelves that are easy to find' },
      { label: 'Found', text: 'Two pages show them' },
    ],
  });
  await until('one act', async () => (await actsOn(item)).length === 1);
  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  /** Brings the last line of a page into sight until the count says so: the text is drawn anew once while it comes. */
  const readPage = async (page: Page, word: string, count: string): Promise<void> => {
    const line = page.getByText(`Line 40: ${word}.`).filter({ visible: true });
    await until(`"${count}"`, async () => {
      await line.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => undefined);
      return (await page.getByText(count).count()) > 0;
    });
  };
  // Read on the task, on the computer.
  await desk.goto(`${taskUrl(id)}?tab=design`);
  await readPage(desk, 'the shelves stand left', 'You have read 1 of 2 pages.');
  await desk.locator('.fy-work-doc__step[data-step="Next"]').click();
  await readPage(desk, 'the lamp is small', 'You have read all 2 pages.');
  // The item on the phone: its yes stands open with nothing read again.
  await phone.goto(itemUrl(item));
  await phone.locator('[data-answer="act:read"]').click({ timeout: 90_000 });
  const yes = phone.locator('[data-answer="act:yes"]');
  await yes.waitFor({ timeout: 90_000 });
  await yes
    .and(phone.locator(':enabled'))
    .waitFor({ timeout: 20_000 })
    .catch(async (failure: unknown) => {
      await shot(phone, '15-design-still-asks');
      throw new Error(`the yes of the item says "${await yes.innerText()}"`, { cause: failure });
    });
  expect(await phone.getByText('You have read all 2 pages.').count()).toBe(1);
  await shot(phone, '15-design-read-on-task');
  // Another text on a page: both ask again.
  await design(id, ['the shelves stand right', 'the lamp is small']);
  await phone.getByRole('button', { name: 'Read version 2', exact: true }).click({ timeout: 60_000 });
  await yes.filter({ hasText: 'Read to the end first' }).waitFor({ timeout: 60_000 });
  expect(await yes.isDisabled()).toBe(true);
  await shot(phone, '16-design-asks-again');
  await desk.goto(`${taskUrl(id)}?tab=design`);
  await desk.getByText('You have read 1 of 2 pages.').waitFor({ timeout: 90_000 });
  // Read on the item: the task knows it when it is opened.
  await readPage(phone, 'the shelves stand right', 'You have read all 2 pages.');
  await yes.and(phone.locator(':enabled')).waitFor({ timeout: 60_000 });
  await desk.goto(`${taskUrl(id)}?tab=design`);
  await desk.getByText('You have read all 2 pages.').waitFor({ timeout: 90_000 });
  await shot(desk, '17-design-read-on-item');
});

test('the item goes, the question stays: in no list, open for its task, and on the next item', async () => {
  const id = await waiting('Count the visits');
  const item = await show('How many people come', [id]);
  await writeSpec(id, 'Count the visits');
  await until('one act', async () => (await actsOn(item)).length === 1);
  expect((await waits()).filter(title => title.includes('Count the visits'))).toEqual([]);
  // The item asks something itself: its first line names the plan that waits beside that question, and leads to it.
  const { etag } = (await call('GET', `/v1/agendas/${item}`)) as { etag: string };
  await call(
    'PUT',
    `/v1/agendas/${item}`,
    {
      etag,
      stillTrue: ['overview'],
      item: {
        ...itemOf(
          'How many people come',
          [id],
          'You asked how many people come to the shop page. Two ways to count are ready, and each takes a day to build. Nothing is changed on the page yet.\n\nSay which one you want, and read the spec.',
        ),
        type: 'choice',
        options: [
          { label: 'By the day', detail: 'One number each evening.' },
          { label: 'By the hour', detail: 'You see when it is full.' },
        ],
        recommended: 'By the day',
        why: 'It is enough to see a trend.',
      },
    },
    TALK_FERRET,
  );
  for (const { page } of windows) {
    await page.goto(itemUrl(item));
    const line = page.locator('[data-acts-to-list]').filter({ hasText: 'Also waiting for your yes: Count the visits' });
    await line.waitFor({ timeout: 90_000 });
    // In sight before the answers, with nothing rolled.
    const box = await line.boundingBox();
    const answers = await page.locator('[data-answer]').filter({ hasText: 'By the day' }).first().boundingBox();
    expect((box?.y ?? 9_999) + (box?.height ?? 0)).toBeLessThan(answers?.y ?? 0);
    await shot(page, '11-beside-a-question');
    await line.click();
    await page.locator(`[data-act="${id}"]`).filter({ visible: true }).waitFor({ timeout: 60_000 });
  }
  await call('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: item }, TALK_FERRET);
  await until('it is let go', async () => (await actsOn(item)).length === 0);
  const about = async () => (await waits()).filter(title => title.includes('Count the visits'));
  expect(await about()).toEqual([]);
  expect(await call('GET', `/v1/board/tasks/${id}/spec`)).toMatchObject({ state: 'waiting-owner', canApprove: true });
  const next = await show('How many people came', [id]);
  await until('the next item has it', async () => (await actsOn(next)).some(act => act.state !== 'ended'));
  expect(await about()).toEqual([]);
});
