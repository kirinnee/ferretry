/** Throwaway: the item's page on the real daemon with the real Board, in pictures. Made-up words. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { LEAD_FERRET } from './bad-network/seed.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
const shots = process.env.FY_ITEM174_SHOTS_DIR ?? '/tmp/marcell-174-real';
const say = (line: string): void => void process.stderr.write(`[item] ${line}\n`);
let world: World;
const as = async (method: string, path: string, body?: unknown, ferret: string | null = LEAD_FERRET) => {
  let answer = await world.adminCall(method, path, body, ferret ?? undefined);
  if (answer.status === 400 && /too thin/u.test(answer.text))
    answer = await world.adminCall(method, path, body, ferret ?? undefined);
  if (answer.status > 299) throw new Error(`${method} ${path}: ${answer.status} ${answer.text.slice(0, 500)}`);
  return JSON.parse(answer.text) as Record<string, never>;
};
const triaged = (size: string) => ({
  kind: 'make',
  size,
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
});
const SPEC = [
  ['Goal', 'The shop page opens in two seconds on a phone.'],
  ['Done when', '- G1: the page opens in two seconds on a phone'],
  ['Fits with the open work', 'nothing fits: it stands alone'],
  [
    'Approach',
    'The map is loaded when somebody scrolls to it.\n\n' +
      Array.from({ length: 12 }, (_, at) => `Step ${at + 1}: one part of the page loads later.`).join('\n\n'),
  ],
  ['Decisions', '- as it was [rule]\n- the map loads later [new]'],
  ['Not doing', 'No new map.'],
  ['Risk', 'The map comes a moment late.'],
  ['Repos', 'shop'],
  ['Built check', '- run: `bun test` (proves G1)'],
  ['Proven check', 'none'],
  ['Rollback', 'Load the map at once again.'],
  ['Plans', '- load the map later\n- show the time'],
]
  .map(([name, words]) => `## ${name}\n\n${words}\n`)
  .join('\n');
const task = async (title: string): Promise<string> => {
  const made = (await as(
    'POST',
    '/v1/board/tasks',
    {
      kind: 'feature',
      title,
      assignee: LEAD_FERRET,
      ask: { text: 'the shop page is slow, fix it', source: 'owner' },
    },
    null,
  )) as { task?: { id: string }; card?: { id: string } };
  return (made.task ?? made.card)?.id ?? '';
};
const paired = async (width: number): Promise<Page> => {
  const target = await world.pairTarget();
  const { page } = await world.phone();
  await page.setViewportSize({ width, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  if (await page.locator('[data-first-passkey-offer]').isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  return page;
};
const shot = async (page: Page, name: string): Promise<void> => {
  const notice = page.locator('[data-paired-toast]');
  if (await notice.isVisible())
    await notice
      .locator('button')
      .first()
      .click()
      .catch(() => undefined);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${shots}/${name}-${colorScheme}.jpg`, type: 'jpeg', quality: 74 });
  }
};
const ids: Record<string, string> = {};
beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 27, relay: true, talk: true, board: false });
  const spec = await task('The map loads later');
  await as('POST', `/v1/board/tasks/${spec}/triage`, { triage: triaged('large') });
  await as('POST', `/v1/board/tasks/${spec}/stage`, { stage: 'spec' }).catch(error => say(String(error)));
  await as('PUT', `/v1/board/tasks/${spec}/spec`, { markdown: SPEC });
  const run = await task('Smaller shop pictures');
  await as('POST', `/v1/board/tasks/${run}/triage`, { triage: triaged('tiny') });
  const idle = await task('Measure the shop nightly');
  const links = {
    tasks: [spec, run, idle],
    artifacts: [{ kind: 'result', title: 'The shop page', ref: 'https://example.com/shop' }],
  };
  const topic = (
    (await as('POST', '/v1/topics', {
      topic: { title: 'The shop page', premise: 'It opens fast.', context: '', tabs: [] },
    })) as { id: string }
  ).id;
  const add = async (key: string, item: Record<string, unknown>) => {
    const made = (await as('POST', '/v1/agendas', {
      item: { topic, links: { tasks: [], artifacts: [] }, tabs: 'not-needed', ...item },
      newItem: { reason: 'a different thing' },
    })) as { id: string };
    ids[key] = made.id;
    return made.id;
  };
  const first = await add('shop', {
    title: 'The shop page is slow on a phone',
    type: 'got-it',
    overview: [{ label: 'You wanted', text: 'The shop page opens in two seconds on a phone' }],
    now: 'Your shop page takes six seconds to open on a phone. Most of it is pictures and the map.\n\nThere is nothing to do yet: I make the pictures smaller first.',
    after: 'I make the pictures smaller.',
    links,
  });
  const read = async (id: string) => (await as('GET', `/v1/agendas/${id}`)) as unknown as { etag: string };
  await as(
    'POST',
    `/v1/agendas/${first}/answer`,
    { etag: (await read(first)).etag, reply: { type: 'words', text: 'the shop page is slow, fix it' } },
    null,
  );
  await as('PUT', `/v1/agendas/${first}`, {
    etag: (await read(first)).etag,
    item: {
      topic,
      title: 'What happens to the map on the shop page?',
      type: 'choice',
      overview: [
        { label: 'You wanted', text: 'The shop page opens in two seconds on a phone' },
        { label: 'Now', text: 'Three seconds, only the map is left' },
      ],
      now: 'Your shop page shows a map. On phones it took six seconds to open, and you wanted two. Smaller pictures brought it to three, so only the map is left.\n\nPick what happens to the map.',
      tabs: [
        {
          id: 'numbers',
          title: 'The numbers',
          body: '| Part | Before | Now |\n| --- | --- | --- |\n| Pictures | 3.1 s | 0.4 s |\n| Map | 2.2 s | 2.2 s |\n| The rest | 0.7 s | 0.4 s |',
        },
        { id: 'spec', 'from-work': 'spec', task: spec },
      ],
      options: [
        { label: 'Load later', detail: 'It comes when somebody scrolls to it.' },
        { label: 'Picture', detail: 'A press opens the real map.' },
      ],
      recommended: 'Load later',
      why: 'Nobody has to press twice.',
      after: 'I build it and show you the new time.',
      links,
    },
  });
  await add('quiet', {
    title: 'The night check of the shop page measures the time on a slow phone and on a fast one',
    type: 'got-it',
    overview: [
      { label: 'You asked', text: 'Whether the page stays fast' },
      { label: 'Now', text: 'It is measured every night at two' },
    ],
    now: 'The shop page is measured every night, once as a slow phone and once as a fast one. Last night it took two seconds.\n\nThere is nothing to decide. Press Got it.',
    after: 'I tell you when it gets slower than two seconds.',
  });
  await add('long', {
    title: 'Which door gets the new lock?',
    type: 'choice',
    overview: [{ label: 'You asked', text: 'A lock that opens without a key' }],
    now:
      'Your house has eighteen doors, and you asked for one lock that opens without a key.\n\n' +
      Array.from({ length: 18 }, (_, at) => `- Door ${at + 1}: fits`).join('\n') +
      '\n\nPick the door that gets it.',
    options: [
      { label: 'Front', detail: 'Everybody comes in there.' },
      { label: 'Back', detail: 'It is the oldest one.' },
    ],
    recommended: 'Front',
    why: 'It is used the most.',
    after: 'I order it.',
  });
  say(JSON.stringify(ids));
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});
for (const width of [390, 1280])
  test(`pictures at ${width}`, async () => {
    const page = await paired(width);
    const go = async (key: string) => {
      await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${LEAD_FERRET}/${ids[key]}`);
      await page.locator('[data-ask-part="now"], [data-seg]').first().waitFor({ timeout: 90_000 });
      await pageSettled(page).catch(() => undefined);
    };
    const step = async (name: string, act: () => Promise<unknown>) => {
      await act().catch(error => say(`${name} ${width}: ${String(error).slice(0, 300)}`));
      await shot(page, `${name}-${width}`);
    };
    await go('shop');
    await shot(page, `now-${width}`);
    await step('tasks', async () => {
      await page.click('[data-item-below-fold="tasks"] button');
      await page.locator('[data-item-below-task]').last().waitFor({ timeout: 20_000 });
      await page.waitForTimeout(1_500);
      await page.locator('[data-item-below]').evaluate(each => each.scrollIntoView({ block: 'center' }));
      say('TASKS ' + JSON.stringify(await page.locator('[data-item-below-task]').allInnerTexts()));
    });
    await step('history', async () => {
      await page.click('[data-item-below-fold="tasks"] button');
      await page.click('[data-item-below-fold="history"] button');
      await page.locator('[data-item-talk-entry]').last().waitFor({ timeout: 20_000 });
      await page.locator('[data-item-below]').evaluate(each => each.scrollIntoView({ block: 'end' }));
      say('HISTORY ' + JSON.stringify(await page.locator('[data-item-talk-entry]').allInnerTexts()));
    });
    await step('spec', async () => {
      await page.locator('[data-item-tab]').filter({ hasText: /spec/iu }).click();
      await page
        .getByText('The map is loaded when somebody scrolls to it.')
        .filter({ visible: true })
        .first()
        .waitFor({ timeout: 30_000 });
      say('SPEC ' + JSON.stringify((await page.locator('[data-ask-page], main').first().innerText()).slice(0, 700)));
    });
    await step('original', async () => {
      await page.locator('.fy-item__open').first().click();
      await page.waitForTimeout(2_500);
      say('ORIGINAL ' + new URL(page.url()).pathname.replace(world.daemonId, 'd'));
    });
    await go('quiet');
    await shot(page, `quiet-${width}`);
    await go('long');
    await shot(page, `long-${width}`);
    await step('long-all', async () => {
      await page.locator('[data-now-all]').click();
      await page.getByText('Door 18:').scrollIntoViewIfNeeded();
    });
    expect(await page.locator('[data-now-all]').count()).toBe(1);
  });
