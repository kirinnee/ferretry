/**
 * FILES ON ANSWERS in a real browser (390 px), over the real daemon: a ferret's agenda choice and an older ask, each answered once
 * WITH a file in the message box and once WITHOUT; a to-do's "Mark all as done" with a file is refused and without one it answers.
 * The picture is made up (a tiny PNG).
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

const opts = (...labels: string[]) => ({ kind: 'multiple-choice', options: labels.map(label => ({ label })) });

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

// ─── the rig ───
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** A made-up picture: one tiny PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const FILE_NAME = 'garden-photo.png';
const HEADER = 'Attached files — open them from these paths:';
const TODO_REFUSED = 'A to-do cannot take files yet. Send the file as a message first.';
const ANSWER_REFUSED = 'This answer cannot take files. Send them as a message first.';

const homeOf = (): string => (world.talk?.transcript.file() ?? '').split('/state/')[0] ?? '';
const walk = (dir: string, out: string[] = [], depth = 0): string[] => {
  if (depth > 9) return out;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    let info: ReturnType<typeof statSync>;
    try {
      info = statSync(path);
    } catch {
      continue;
    }
    if (info.isDirectory()) walk(path, out, depth + 1);
    else out.push(path);
  }
  return out;
};
const stored = (): string[] => walk(join(homeOf(), 'state', 'ferrets')).filter(path => path.endsWith('/' + FILE_NAME));

/** Everything the ferret was typed, in order, as one text (the stand-in records every typed line as a user record). */
const typed = (): string => {
  let text = '';
  try {
    text = readFileSync(world.talk?.transcript.file() ?? '', 'utf8');
  } catch {
    return '';
  }
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const record = JSON.parse(line) as { type?: string; message?: { content?: { type: string; text?: string }[] } };
      if (record.type === 'user')
        for (const part of record.message?.content ?? []) if (part.type === 'text') out.push(part.text ?? '');
    } catch {
      /* not a record */
    }
  }
  return out.join('\n');
};
const times = (text: string, needle: string): number => text.split(needle).length - 1;

/** Waits until the ferret's lines stop arriving (they come a moment apart). */
const settle = async (): Promise<void> => {
  let last = -1;
  let calm = 0;
  for (let turn = 0; turn < 40 && calm < 3; turn += 1) {
    const size = typed().length;
    calm = size === last ? calm + 1 : 0;
    last = size;
    await sleep(1_000);
  }
};

/** A ferret's item through the one door (`fy agenda add --file`): a topic, then the item on it. */
const raiseItem = async (key: string, title: string, body: Record<string, unknown>): Promise<void> => {
  const topic = await asTalk('POST', '/v1/topics', {
    topic: { title: `${title} topic`, premise: 'p', context: '', tabs: [] },
  });
  expect(topic.status, topic.text.slice(0, 300)).toBe(200);
  const topicId = (JSON.parse(topic.text) as { id: string }).id;
  const made = await asTalk('POST', '/v1/agendas', {
    item: {
      topic: topicId,
      title,
      about: 'The family trip is almost planned.',
      where: 'Waiting on you.',
      need: 'Pick or tick.',
      tabs: 'not-needed',
      after: 'The plan goes on.',
      ...body,
    },
  });
  expect(made.status, made.text.slice(0, 400)).toBe(200);
  ids[key] = (JSON.parse(made.text) as { id: string }).id;
};

const openItem = async (rowTitle: string): Promise<void> => {
  const row = await inboxRow(rowTitle);
  await row.click();
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
  await sleep(2_000);
};
const chips = (): Promise<number> => page.locator('[data-ask-page] [aria-label="Attached files"] li').count();
const attach = async (): Promise<void> => {
  await page
    .locator('[data-ask-page] input[type="file"]:not([accept])')
    .first()
    .setInputFiles({ name: FILE_NAME, mimeType: 'image/png', buffer: PNG });
  await page.locator('[data-ask-page] [aria-label="Attached files"] li').first().waitFor({ timeout: 20_000 });
  await sleep(1_500);
};

/** One answer with or without a file: what the ferret was typed for it, counted. */
const answerOnce = async (
  label: string,
  key: string,
  rowTitle: string,
  withFile: boolean,
  press: () => Promise<void>,
): Promise<void> => {
  await openItem(rowTitle);
  expect(await chips(), label + ': the box starts with no chip').toBe(0);
  await settle();
  const before = typed();
  const filesBefore = stored().length;
  if (withFile) await attach();
  await press();
  const marker = `The owner answered ^${ids[key]}`;
  for (let turn = 0; turn < 20 && times(typed(), marker) === 0; turn += 1) await sleep(1_000);
  await settle();
  const after = typed();
  console.log('RESULT ' + label + ' ' + JSON.stringify({ marker, ferretGot: after.slice(before.length).slice(0, 600) }));
  expect(times(after, marker) - times(before, marker), label + ': exactly one message').toBe(1);
  expect(times(after, HEADER) - times(before, HEADER), label + ': file header').toBe(withFile ? 1 : 0);
  const files = stored();
  void filesBefore;
  if (withFile) {
    expect(files.length, label + ': the file is on the machine').toBeGreaterThan(0);
    for (const path of files) expect(readFileSync(path).equals(PNG), label + ': its bytes are the picture').toBe(true);
  } else expect(files.length, label + ': no new file').toBe(filesBefore);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/answer-files-${label.replace(/\W+/gu, '-')}-390.jpg`, type: 'jpeg', quality: 80 });
};

const ANSWER = '[data-ask-page] [data-answer]';
const open = async (key: string): Promise<boolean> => {
  const read = await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda`);
  const board = JSON.parse(read.text) as { items: { id: string }[] };
  return board.items.some(each => each.id === ids[key]);
};
/** The item as the machine holds it: still open? (An item through the one door is read from its agenda.) */
const stillOpen = async (key: string): Promise<boolean> => {
  const read = await asTalk('GET', `/v1/agendas/${ids[key]}`);
  return read.status === 200 && (JSON.parse(read.text) as { state?: string }).state === 'open';
};
/** A pair (with a file, then without): the ferret is typed the file's path ONCE, and the without-file answer adds none. */
const pairOf = async (first: () => Promise<void>, second: () => Promise<void>): Promise<void> => {
  const start = typed();
  await first();
  await second();
  await settle();
  const total = typed();
  expect(times(total, FILE_NAME) - times(start, FILE_NAME), 'the file path is typed once for the pair').toBe(1);
};
const sentence = (text: string) => page.getByText(text, { exact: false }).first();

const CHOICE = {
  type: 'choice',
  options: [
    { label: 'June', detail: 'Dry.' },
    { label: 'July', detail: 'Warm.' },
  ],
  recommended: 'June',
  why: 'It is dry.',
};
const TODO = {
  type: 'todo',
  steps: [
    { id: 'tent', text: 'Pack the tent' },
    { id: 'jug', text: 'Fill the jug' },
  ],
};

test('An older task: Done with a file is one message with the file, without one is one message with none', async () => {
  await raise('ot1', 'Older task one', { kind: 'task' });
  await raise('ot2', 'Older task two', { kind: 'task' });
  await pairOf(
    () => answerOnce('older task with file', 'ot1', 'Older task one', true, () => page.locator(ANSWER).first().click()),
    () => answerOnce('older task without file', 'ot2', 'Older task two', false, () => page.locator(ANSWER).first().click()),
  );
});

test('An older task: Need more info with a file is refused with its sentence, nothing is sent', async () => {
  await raise('ot3', 'Older task three', { kind: 'task' });
  await openItem('Older task three');
  await settle();
  const before = typed();
  await attach();
  await page.locator(ANSWER).nth(1).click();
  await sleep(3_000);
  await sentence(ANSWER_REFUSED).waitFor({ timeout: 15_000 });
  await settle();
  expect(times(typed(), `The owner answered ^${ids.ot3}`) - times(before, `The owner answered ^${ids.ot3}`)).toBe(0);
  expect(await open('ot3'), 'the item stays open').toBe(true);
  expect(await chips(), 'the file stays in the box').toBe(1);
});

test("A ferret's agenda choice: one message with the file, and one without", async () => {
  await raiseItem('ch1', 'Choice item one', CHOICE);
  await raiseItem('ch2', 'Choice item two', CHOICE);
  await pairOf(
    () => answerOnce('choice with file', 'ch1', 'Choice item one', true, () => page.locator(ANSWER).first().click()),
    () => answerOnce('choice without file', 'ch2', 'Choice item two', false, () => page.locator(ANSWER).first().click()),
  );
});

test("A ferret's agenda round (older body): one message with the file, and one without", async () => {
  const action = {
    type: 'choice',
    options: [
      { id: 'june', label: 'June' },
      { id: 'july', label: 'July' },
    ],
    recommended: 'june',
    why: 'It is dry.',
  };
  await raiseAgenda('rd1', 'Round item one', action);
  await raiseAgenda('rd2', 'Round item two', action);
  await pairOf(
    () => answerOnce('round with file', 'rd1', 'Round item one', true, () => page.locator(ANSWER).first().click()),
    () => answerOnce('round without file', 'rd2', 'Round item two', false, () => page.locator(ANSWER).first().click()),
  );
});

test('A to-do: Mark all as done with a file is refused with its sentence (no tick); without a file it answers once', async () => {
  await raiseItem('td1', 'Todo item one', TODO);
  await raiseItem('td2', 'Todo item two', TODO);
  await openItem('Todo item one');
  await settle();
  const before = typed();
  await attach();
  await page.locator('[data-item-finish]').first().click();
  await sentence(TODO_REFUSED).waitFor({ timeout: 15_000 });
  await sleep(2_000);
  expect(await page.locator('[data-step][data-done]').count(), 'no step was ticked').toBe(0);
  expect(await stillOpen('td1'), 'the item stays open').toBe(true);
  expect(typed().length, 'nothing was sent').toBe(before.length);
  expect(await chips(), 'the file stays in the box').toBe(1);
  if (shots !== undefined)
    await page.screenshot({ path: `${shots}/answer-files-todo-refused-390.jpg`, type: 'jpeg', quality: 80 });
  await answerOnce('todo without file', 'td2', 'Todo item two', false, () => page.locator('[data-item-finish]').first().click());
});
