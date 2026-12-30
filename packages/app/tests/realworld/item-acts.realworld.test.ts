/**
 * THE ACT OF AN ITEM IS ITS BOTTOM BUTTON, for real: three specs on the real daemon, shown by one item of their ferret, approved there in real Chrome on a phone and
 * on a wide window over the relay (`bad-network/world.ts` starts all of it).
 *
 * - three questions of the board are ONE row; the item lists them, each has its own Approve in its own tab, and the list ticks itself;
 * - the button is off until the whole spec stood on the screen with what to look at before it; words typed to the item press nothing;
 * - each yes is for its own task and version, on the board's own word; the last one gives the item back to its ferret;
 * - an item with one spec has the button at its bottom: first the way to the spec, then the yes;
 * - the item goes: the question that still waits is in no list, can be answered on its task's page, and stands on the next item that shows it.
 *
 * Every word is made up. With FY_ITEM_ACTS_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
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
const waiting = async (title: string): Promise<string> => {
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
      kind: 'make',
      size: 'large',
      clarity: {
        answers: {
          doneCheckable: true,
          placeKnown: true,
          approachKnown: true,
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
  if (!read.includes('"stage":"spec"'))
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
  // The mark in the tab leads to the task itself, beside the chat.
  await desk.locator('[data-open-task]').filter({ visible: true }).first().click();
  await sleep(3_000);
  await shot(desk, '7-task-beside');
  // The chat under it offers no Got it: that would put the item away with its yes unanswered.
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
