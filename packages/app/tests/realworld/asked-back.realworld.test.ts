/**
 * A QUESTION BACK DOES NOT END THE ITEM, for real: the real daemon, real Chrome on a phone (390) and a wide window (1280) over the relay.
 *
 * - ask-answered: words that ask something, typed to an item with options, leave it open — "You asked: …" over the same options, its ferret answers on the
 *   item ("<name> answered: …"), and the item stands once among what waits on him again; a press afterwards closes it as ever;
 * - ask-forgotten: a ferret that never answers is reminded, and after the hour the item comes back by itself with the honest line and the same options;
 * - ask-on-a-plan: words that ask something on an item with a yes hanging on it rest that yes, and the ferret's answer wakes it again.
 *
 * Every word is made up. With FY_ASKED_BACK_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_ASKED_BACK_SHOTS_DIR;
const say = (line: string): void => void process.stderr.write(`[asked-back] ${line}\n`);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

let world: World;
const windows: { readonly context: BrowserContext; readonly page: Page }[] = [];
let topic = '';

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

const until = async (what: string, holds: () => Promise<boolean>, tries = 160): Promise<void> => {
  for (let at = 0; at < tries; at += 1) {
    if (await holds()) return;
    await sleep(500);
  }
  throw new Error(`never came: ${what}`);
};

const itemUrl = (id: string): string =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${id}`;

/** The titles of what waits for the person, first first. */
const waits = async (): Promise<readonly string[]> =>
  ((await call('GET', '/v1/agenda/asks?in=me')) as { rows: readonly { title: string }[] }).rows.map(row => row.title);

interface ItemRead {
  readonly state: string;
  readonly waiting: string;
  readonly asked?: {
    readonly words: string;
    readonly count: number;
    readonly answer?: { readonly words: string; readonly lost?: true; readonly stopped?: true };
  };
}
const read = async (id: string): Promise<ItemRead> => (await call('GET', `/v1/agendas/${id}`)) as ItemRead;

/** An item of the ferret with a question and two options. Every word is made up. */
const choice = async (title: string, what: string): Promise<string> =>
  (
    (await call(
      'POST',
      '/v1/agendas',
      {
        item: {
          topic,
          title,
          type: 'choice',
          overview: [{ label: 'You wanted', text: `${what} for the workshop` }],
          now: [
            `We are choosing ${what} for the workshop and the two on the list differ in size.`,
            'Two shops have both of them, and the older one went out of stock this week.',
            'Which one?',
          ].join('\n\n'),
          options: [
            { label: 'Small one', detail: 'It costs less.' },
            { label: 'Large one', detail: 'It lasts longer.' },
          ],
          recommended: 'Small one',
          why: 'It is cheaper.',
          tabs: 'not-needed',
          after: 'It will be done.',
        },
      },
      TALK_FERRET,
    )) as { id: string }
  ).id;

const BOX = '[data-ask-reply]';
const box = (page: Page) =>
  page.locator(`${BOX} textarea, ${BOX} [contenteditable="true"], ${BOX} [role="textbox"]`).first();

/** Types words into the item's own box and sends them. */
const typeAndSend = async (page: Page, item: string, words: string): Promise<void> => {
  await box(page).waitFor({ timeout: 60_000 });
  await sleep(1_500);
  await box(page).click();
  await page.keyboard.insertText(words);
  await page.locator(`${BOX} [data-composer-send]`).first().click();
  // Sent words leave the item for the next one, as every sent word does ("Sent to …", "Back to it"): the way back is on that page.
  const back = page.getByText('Back to it').first();
  if (
    await back.waitFor({ timeout: 8_000 }).then(
      () => true,
      () => false,
    )
  ) {
    await shot(page, 'sent-leaves');
    await back.click();
  } else await page.goto(itemUrl(item));
};

/** Waits for a part of the page; when it never comes, says what the daemon holds of the item and keeps a picture. */
const shows = async (page: Page, item: string, selector: string): Promise<void> => {
  try {
    await page.locator(selector).first().waitFor({ timeout: 45_000 });
  } catch (error) {
    say(
      `NOT SHOWN ${selector}: daemon holds ${JSON.stringify(await read(item).catch(() => 'unreadable')).slice(0, 700)}`,
    );
    say(
      `page text: ${(
        await page
          .locator('[data-ask-page]')
          .first()
          .innerText()
          .catch(() => 'no page')
      )
        .slice(0, 500)
        .replaceAll('\n', ' | ')}`,
    );
    await shot(page, `FAIL-${selector.replace(/\W+/gu, '')}`);
    throw error;
  }
};

const options = async (page: Page): Promise<readonly string[]> => [
  ...new Set(
    (await page.locator('[data-answer]').allInnerTexts()).flatMap(
      text => /(?:Small|Large) one/u.exec(text)?.slice(0, 1) ?? [],
    ),
  ),
];

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 60, relay: true, talk: true, board: false });
  topic = (
    (await call(
      'POST',
      '/v1/topics',
      { topic: { title: 'The workshop', premise: 'The workshop needs heat.', context: '', tabs: [] } },
      TALK_FERRET,
    )) as { id: string }
  ).id;
  await paired(390);
  await paired(1280);
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

/** Other items of the ferret that stand beside the one in a walk: nothing like it, so the machine takes them for new questions. */
const SPARE: [string, string][] = [
  ['Order of the shelves', 'a new order for the tool shelves'],
  ['Day for the delivery', 'a delivery day for the winter logs'],
];

/** One walk of ask-answered on one window: ask, see it wait, the ferret answers on the item, the item is first again, a press closes it. */
const walkAnswered = async (
  page: Page,
  title: string,
  what: string,
  question: string,
  answer: string,
): Promise<void> => {
  const item = await choice(title, what);
  const [spareTitle, spareWhat] = SPARE.shift() ?? ['Paint for the fence', 'a paint for the garden fence'];
  const other = await choice(spareTitle, spareWhat);
  await page.goto(itemUrl(item));
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 90_000 });
  const before = await options(page);
  expect(before.length).toBeGreaterThan(1);
  await shot(page, '1-asked-before');
  await typeAndSend(page, item, question);
  await shows(page, item, '[data-ask-asked-you]');
  expect(await page.locator('[data-ask-asked-you]').innerText()).toContain(`You asked: ${question}`);
  expect(await page.locator('[data-ask-asked-waits]').count()).toBe(1);
  expect(await options(page), 'the same options stand').toEqual(before);
  await shot(page, '2-asked-waits');
  const mid = await read(item);
  expect([mid.state, mid.waiting]).toEqual(['open', 'ferret']);

  // The ferret answers ON the item, with the short way.
  await call('POST', `/v1/agendas/${item}/reply`, { text: answer }, TALK_FERRET);
  await shows(page, item, '[data-ask-asked-answer]');
  expect(await page.locator('[data-ask-asked-answer]').innerText()).toContain(answer);
  expect(await page.locator('[data-ask-asked-you]').innerText()).toContain(`You asked: ${question}`);
  expect(await options(page), 'still the same options').toEqual(before);
  await shot(page, '3-asked-answered');
  const back = await read(item);
  expect([back.state, back.waiting]).toEqual(['open', 'owner']);
  const queue = await waits();
  say(`queue after the answer: ${queue.join(' | ')}`);
  expect(
    queue.filter(each => each === title),
    'once',
  ).toHaveLength(1);

  // His press is the answer, as ever; the other item was never touched.
  await page.locator('[data-answer]').filter({ hasText: 'Small one' }).first().click();
  await until('answered', async () => (await read(item)).state === 'answered');
  expect((await read(other)).state).toBe('open');
  say(`ask-answered done: ${title}`);
};

test('ask-answered: the question stays on the item over the same options, the ferret answers on it, and the item stands again (390 and 1280)', async () => {
  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  await walkAnswered(
    phone,
    'Pick a stove',
    'a cast iron stove',
    'What did we do last year?',
    'Last year we used the small one.',
  );
  await walkAnswered(
    desk,
    'Rug for the hall',
    'a woven rug',
    'Which one was cheaper last year?',
    'The small one was cheaper.',
  );
});

test('ask-forgotten: the ferret never answers; after the hour the item comes back by itself with the honest line and the same options', async () => {
  const item = await choice('Bench by the door', 'a long oak bench');
  const phone = windows[0]?.page;
  if (phone === undefined) throw new Error('a window is needed');
  await phone.goto(itemUrl(item));
  await phone.locator('[data-ask-page]').first().waitFor({ timeout: 90_000 });
  await phone.locator('[data-answer]').first().waitFor({ timeout: 90_000 });
  const before = await options(phone);
  expect(before.length).toBeGreaterThan(1);
  await typeAndSend(phone, item, 'Is the long one sturdier?');
  await shows(phone, item, '[data-ask-asked-you]');
  await shot(phone, '4-forgotten-asked');
  // The daemon of this world is in this process: its clock is the one of Date, put an hour and a bit forward.
  const RealDate = Date;
  const shift = 61 * 60_000;
  class Ahead extends RealDate {
    constructor(...args: unknown[]) {
      super(...((args.length === 0 ? [RealDate.now() + shift] : args) as [number]));
    }
    static override now(): number {
      return RealDate.now() + shift;
    }
  }
  globalThis.Date = Ahead as unknown as DateConstructor;
  try {
    await until('the item came back by itself', async () => (await read(item)).waiting === 'owner', 200);
  } finally {
    globalThis.Date = RealDate;
  }
  await phone.locator('[data-ask-asked-lost], [data-ask-asked-stopped]').first().waitFor({ timeout: 60_000 });
  const line = await phone.locator('[data-ask-asked-lost], [data-ask-asked-stopped]').first().innerText();
  say(`forgotten line: ${line}`);
  expect(line.length).toBeGreaterThan(10);
  const after = await options(phone);
  say(
    `options before: ${JSON.stringify(before)} after: ${JSON.stringify(after)} raw: ${JSON.stringify(await phone.locator('[data-answer]').allInnerTexts())}`,
  );
  expect(after, 'the same options').toEqual(before);
  expect(await phone.locator('[data-ask-asked-you]').innerText()).toContain('You asked: Is the long one sturdier?');
  await shot(phone, '5-forgotten-back');
  const desk = windows[1]?.page;
  if (desk !== undefined) {
    await desk.goto(itemUrl(item));
    await desk.locator('[data-ask-asked-lost], [data-ask-asked-stopped]').first().waitFor({ timeout: 60_000 });
    await shot(desk, '5-forgotten-back');
  }
  expect((await waits())[0]).toBe('Bench by the door');
  // He may still choose.
  await phone.locator('[data-answer]').filter({ hasText: 'Large one' }).first().click();
  await until('answered', async () => (await read(item)).state === 'answered');
});

test('ask-done: he asks, the ferret answers by finishing the item: nothing is reminded, the item stands as a new answer', async () => {
  const item = await choice('Lamp for the desk', 'a desk lamp');
  const phone = windows[0]?.page;
  if (phone === undefined) throw new Error('a window is needed');
  await phone.goto(itemUrl(item));
  await phone.locator('[data-ask-page]').first().waitFor({ timeout: 90_000 });
  await typeAndSend(phone, item, 'Can you just take the small one?');
  await shows(phone, item, '[data-ask-asked-you]');
  expect((await read(item)).waiting).toBe('ferret');
  // The ferret takes it and finishes the item, the way its own words tell it to: no reply on the item.
  await call(
    'POST',
    `/v1/ferrets/${TALK_FERRET}/agenda`,
    { action: 'resolve', id: item, result: 'I took the small one.' },
    TALK_FERRET,
  );
  await until('the item is back with him', async () => (await read(item)).waiting === 'owner');
  await shows(phone, item, '[data-ask-asked-answer]');
  const line = await phone.locator('[data-ask-asked-answer]').first().innerText();
  say(`done line: ${line}`);
  expect(line).toContain('wrote the item anew');
  expect(await phone.locator('[data-ask-asked-waits]').count()).toBe(0);
  await shot(phone, '6-asked-done');
});

test('ask-order: an order that ends with a small closing word is no question: it answers the item as words always did', async () => {
  const item = await choice('Rope for the shed', 'a shed rope');
  const phone = windows[0]?.page;
  if (phone === undefined) throw new Error('a window is needed');
  await phone.goto(itemUrl(item));
  await phone.locator('[data-ask-page]').first().waitFor({ timeout: 90_000 });
  await typeAndSend(phone, item, 'ok keep going ok?');
  await until('the words answered the item', async () => (await read(item)).state === 'answered');
  expect((await read(item)).asked).toBeUndefined();
  say('ask-order: the order answered the item');
});

// ─── ask-on-a-plan: an item with a yes hanging on its spec ──────────────────────────────────────────────────────────────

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
const waitingTask = async (title: string): Promise<string> => {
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
  const now = JSON.stringify(await call('GET', `/v1/board/tasks/${id}`));
  if (!now.includes('"stage":"spec"'))
    await call('POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec' }, TALK_FERRET);
  return id;
};

interface Hung {
  readonly id: string;
  readonly state: string;
}
const actsOn = async (item: string): Promise<readonly Hung[]> =>
  ((await call('GET', `/v1/agendas/${item}`)) as { hung?: readonly Hung[] }).hung ?? [];

test('ask-on-a-plan: words that ask something rest the yes, and the ferret’s answer on the item wakes it again', async () => {
  const task = await waitingTask('Empty the cache once');
  const item = (
    (await call(
      'POST',
      '/v1/agendas',
      {
        item: {
          topic,
          title: 'The cache is full',
          type: 'got-it',
          overview: [{ label: 'You wanted', text: 'Open in under 2 seconds' }],
          now: 'The shop page takes six seconds to open on a phone. The cause is found, nothing is changed yet.\n\nRead the spec and approve it.',
          after: 'Then I build it.',
          tabs: 'not-needed',
          links: { tasks: [task] },
        },
      },
      TALK_FERRET,
    )) as { id: string }
  ).id;
  await call('PUT', `/v1/board/tasks/${task}/spec`, { markdown: spec('Empty the cache') }, TALK_FERRET);
  await until('one act', async () => (await actsOn(item)).length === 1);
  for (const { page } of windows) {
    await page.goto(itemUrl(item));
    await page.locator('[data-answer="act:read"], [data-answer="act:yes"]').first().waitFor({ timeout: 90_000 });
    await shot(page, '6-plan-before');
  }
  const [phone, desk] = windows.map(each => each.page);
  if (phone === undefined || desk === undefined) throw new Error('two windows are needed');
  await typeAndSend(phone, item, 'Does the spec also cover the old pictures?');
  await shows(phone, item, '[data-ask-asked-you]');
  // The yes rests on every window while nobody has answered, and the item stays where it was.
  await phone.locator('[data-act-rests]').waitFor({ timeout: 60_000 });
  await desk.locator('[data-act-rests]').waitFor({ timeout: 60_000 });
  expect(await phone.locator('[data-answer="act:yes"]').count()).toBe(0);
  const mid = await read(item);
  expect([mid.state, mid.waiting]).toEqual(['open', 'ferret']);
  await shot(phone, '7-plan-asked');
  await shot(desk, '7-plan-asked');
  expect(((await call('GET', `/v1/board/tasks/${task}/spec`)) as { canApprove: boolean }).canApprove).toBe(true);

  await call('POST', `/v1/agendas/${item}/reply`, { text: 'Yes, the old pictures too.' }, TALK_FERRET);
  await phone.locator('[data-ask-asked-answer]').waitFor({ timeout: 60_000 });
  await until('the yes is back on the item', async () => {
    const acts = await actsOn(item);
    return acts.length === 1 && acts[0]?.state !== 'rests';
  });
  await phone
    .locator('[data-act-show]')
    .click({ timeout: 30_000 })
    .catch(() => undefined);
  await phone.locator('[data-answer="act:read"], [data-answer="act:yes"]').first().waitFor({ timeout: 60_000 });
  await shot(phone, '8-plan-answered');
  await shot(desk, '8-plan-answered');
  expect(await phone.locator('[data-ask-asked-you]').innerText()).toContain('You asked: Does the spec also cover');
});
