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

// ─── discovery helpers ───
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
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
    let info;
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
const pngs = (): string[] => walk(homeOf()).filter(path => /garden-photo/iu.test(path));
/** Every typed line the ferret got, in order (the stand-in records each line as one user record). */
const userTexts = (): string[] => {
  let text = '';
  try {
    text = readFileSync(world.talk?.transcript.file() ?? '', 'utf8');
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const rec = JSON.parse(line) as { type?: string; message?: { content?: { type: string; text?: string }[] } };
      if (rec.type === 'user') for (const part of rec.message?.content ?? []) if (part.type === 'text') out.push(part.text ?? '');
    } catch {
      /* not a record */
    }
  }
  return out;
};

const look = async (label: string): Promise<void> => {
  const info = await page.evaluate(() => {
    const root = document.querySelector('[data-ask-page]') ?? document.body;
    const words = [...root.querySelectorAll('[role=alert],[role=status],[data-ask-refused],[data-item-refused],[data-ask-notice]')].map(n => (n.textContent ?? '').trim().slice(0, 120));
    return { words, chips: root.querySelectorAll('[aria-label="Attached files"] li').length, url: location.pathname.slice(-40) };
  });
  console.log('LOOK ' + label + ' ' + JSON.stringify(info));
};

const openItem = async (rowTitle: string): Promise<void> => {
  const row = await inboxRow(rowTitle);
  await row.click();
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
  await sleep(1_500);
};

const attach = async (): Promise<void> => {
  const input = page.locator('[data-ask-page] input[type="file"]:not([accept])').first();
  await input.setInputFiles({ name: 'garden-photo.png', mimeType: 'image/png', buffer: PNG });
  await sleep(2_500);
};

const run = async (label: string, withFile: boolean, press: () => Promise<void>, after: () => Promise<void>): Promise<void> => {
  const before = userTexts().length;
  const files = pngs().length;
  if (withFile) await attach();
  await look(label + ' ready');
  await press();
  await sleep(4_500);
  await look(label + ' after');
  const got = userTexts().slice(before);
  console.log('NEW ' + label + ' ' + JSON.stringify(got) + ' files+' + (pngs().length - files));
  for (const path of pngs()) console.log('FILE ' + label + ' ' + path.slice(-60) + ' same=' + readFileSync(path).equals(PNG));
  await after();
};

const item = async (key: string): Promise<string> =>
  (await asTalk('GET', '/v1/ferrets/' + TALK_FERRET + '/agenda/' + ids[key])).text.slice(0, 500);
const round = async (key: string): Promise<string> => (await asTalk('GET', '/v1/agendas/' + ids[key])).text.slice(0, 700);

const ANSWER = '[data-ask-page] [data-answer]';

for (const withFile of [true, false]) {
  test('DISCOVERY older ask file=' + withFile, async () => {
    const key = 'o' + withFile;
    await raise(key, 'Older ask ' + withFile, opts('Yes please', 'No thanks'));
    await openItem('Older ask ' + withFile);
    await run('older-' + withFile, withFile, () => page.locator(ANSWER).first().click(), async () => console.log('STATE older ' + (await item(key))));
  });
  test('DISCOVERY round file=' + withFile, async () => {
    const key = 'r' + withFile;
    await raiseAgenda(key, 'Round ' + withFile, {
      type: 'choice',
      options: [
        { id: 'june', label: 'June' },
        { id: 'july', label: 'July' },
      ],
      recommended: 'june',
      why: 'It is dry.',
    });
    await openItem('Round ' + withFile);
    await run('round-' + withFile, withFile, () => page.locator(ANSWER).first().click(), async () => console.log('STATE round ' + (await round(key))));
  });
  test('DISCOVERY todo file=' + withFile, async () => {
    const key = 't' + withFile;
    await raise(key, 'Todo ' + withFile, { kind: 'task' }, { steps: ['Pack the tent', 'Fill the jug'] });
    await openItem('Todo ' + withFile);
    await run('todo-' + withFile, withFile, () => page.locator('[data-item-finish]').first().click(), async () => console.log('STATE todo ' + (await item(key))));
  });
}
