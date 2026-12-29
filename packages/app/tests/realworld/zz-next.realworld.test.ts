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
  await page.locator('[data-requests-modal]').waitFor({ timeout: 12_000 }).then(async () => { say('the request window stands over the passkey offer; Later'); await page.getByRole('button', { name: 'Later', exact: true }).filter({ hasText: 'Later' }).last().click({ timeout: 10_000 }); }, () => say('no request window over the offer'));
  await page.waitForTimeout(1_000);
  if (await page.locator('[data-first-passkey-offer]').isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(async error => say('NOT NOW FAILED ' + String(error).slice(0, 300) + ' buttons ' + JSON.stringify(await page.getByRole('button').allInnerTexts())));
  await page.waitForTimeout(4_000); say('4 s after ONE press on Not now, 1 s after Later: ' + new URL(page.url()).pathname);
  if (new URL(page.url()).pathname.startsWith('/pair')) { await page.screenshot({ path: shots + '/stuck-' + width + '.png' }); await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 }); await page.waitForTimeout(4_000); say('after a SECOND press: ' + new URL(page.url()).pathname); }
  for (const at of [1, 5, 15, 40]) { await page.waitForTimeout(at * 700); if (!new URL(page.url()).pathname.startsWith('/pair')) break; say('still at pair after ' + at + ': ' + JSON.stringify((await page.evaluate(() => document.body.innerText)).slice(0, 700))); }
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 20_000 });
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
let spec = '';
beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 34, relay: true, talk: true, board: false });
  for (const width of [390, 1280, 660, 7]) {
    spec = await task('The map loads later ' + width);
    await as('POST', `/v1/board/tasks/${spec}/triage`, { triage: triaged('large') });
    await as('POST', `/v1/board/tasks/${spec}/stage`, { stage: 'spec' }).catch(error => say(String(error)));
    await as('PUT', `/v1/board/tasks/${spec}/spec`, { markdown: SPEC });
    ids['task' + width] = spec;
  }
  type Row = { id?: string; title?: string; state?: string };
  const rowsIn = (value: unknown): readonly Row[] => typeof value !== 'object' || value === null ? [] : [value as Row, ...Object.values(value).flatMap(rowsIn)];
  for (const width of [390, 1280, 660])
    for (let turn = 0; turn < 40 && ids['ask' + width] === undefined; turn += 1) {
      const rows = rowsIn(JSON.parse((await world.adminCall('GET', '/v1/agenda/asks')).text));
      const found = rows.find(row => row.state === 'open' && String(row.title).endsWith('later ' + width))?.id;
      if (found !== undefined) ids['ask' + width] = found; else await Bun.sleep(500);
    }
  const topic = ((await as('POST', '/v1/topics', { topic: { title: 'The shop', premise: 'It opens fast.', context: '', tabs: [] } })) as { id: string }).id;
  const add = async (key: string, item: Record<string, unknown>) => {
    ids[key] = ((await as('POST', '/v1/agendas', { item: { topic, links: { tasks: [], artifacts: [] }, tabs: 'not-needed', ...item }, newItem: { reason: 'a different thing' } })) as { id: string }).id;
  };
  await add('pick', { title: 'Which database for the shop?', type: 'choice',
    overview: [
      { label: 'Premise', text: 'The shop keeps its orders in one file. In the evening many people buy at the same time, and then the file is too slow: an order takes nine seconds.', more: 'the shop is so slow at night, fix it' },
      { label: 'Decided before', text: 'It stays on your own computer.' },
      { label: 'Risk', text: 'Changing it later takes about two days.' },
    ],
    now: 'Both were tried with 50,000 orders.\n\nPick one of the two.',
    tabs: [{ id: 'numbers', title: 'Numbers', body: '| | Postgres | SQLite |\n| --- | --- | --- |\n| 50,000 orders | 2 s | 9 s |' }, { id: 'spec', 'from-work': 'spec', task: ids.task7 }],
    options: [{ label: 'Postgres', detail: 'fast with many users, one more program to run.' }, { label: 'SQLite', detail: 'nothing to run, slower with many users.' }],
    recommended: 'Postgres', why: 'The shop has many users in the evening.', after: 'I move the orders tonight.' });
  await add('bare', { title: 'The night check works again', type: 'got-it', now: 'Fixed. The check of last night is complete.\n\nThe disk was full. Old copies are now deleted after 30 days.', after: 'Nothing more.' });
  say(JSON.stringify(ids));
});
afterAll(async () => { await world?.stop().catch(() => undefined); });
const facts = (page: Page) => page.evaluate(() => ({
  cards: [...document.querySelectorAll<HTMLElement>('[data-item-card]')].map(c => [c.dataset.itemCard, c.dataset.tone, c.textContent]),
  tabs: [...document.querySelectorAll('[data-item-tab]')].map(t => [t.textContent, t.getAttribute('aria-selected'), t.querySelector('svg') !== null]),
  now: [...document.querySelectorAll('[data-now-part] h2')].map(h => h.textContent),
  answers: [...document.querySelectorAll<HTMLButtonElement>('[data-answer]')].map(b => [b.textContent, b.disabled, Math.round(b.getBoundingClientRect().bottom)]),
  first: document.querySelector('[data-plan-first]')?.textContent ?? null, starts: document.querySelector('[data-yes-starts]')?.textContent ?? null,
  boxes: document.querySelectorAll('textarea').length, folds: [...document.querySelectorAll('[data-item-below-toggle]')].map(f => f.textContent), high: innerHeight,
}));
for (const width of [390, 1280])
  test(`walk at ${width}`, async () => {
    const page = await paired(width);
    const go = async (ask: string | undefined, whose = true) => {
      await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${whose ? LEAD_FERRET + '/' : ''}${ask}`);
      await page.locator('[data-ask-page]').first().waitFor({ timeout: 90_000 });
      await page.locator('[data-now-part], [data-item-card]').first().waitFor({ timeout: 60_000 });
      await pageSettled(page).catch(() => undefined);
    };
    const tell = async (name: string) => { await shot(page, `${name}-${width}`); say(`${name} ${width} ${JSON.stringify(await facts(page))}`); };
    await go(ids.pick); await tell('pick');
    expect((await facts(page)).cards.map(card => card[0])).toEqual(['Premise', 'Decided before', 'Risk']);
    await page.click('[data-item-card-more]'); await page.waitForTimeout(300); await tell('pick-more');
    await page.locator('[data-item-tab]').filter({ hasText: 'later 7' }).click(); await page.waitForTimeout(2_000); await tell('pick-embed');
    await go(ids.bare); await tell('bare');
    const ask = ids['ask' + width];
    await go(ask); await tell('spec-now');
    const before = await facts(page);
    expect(before.answers.find(each => String(each[0]).startsWith('Approve'))?.[1]).toBe(true);
    await page.click('[data-plan-open]');
    await page.getByText('The map is loaded when somebody scrolls to it.').filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLButtonElement>('[data-answer]')].every(b => !b.disabled), null, { timeout: 20_000 }).catch(() => say('APPROVE STAYS HELD'));
    await tell('spec-tab');
    const seen = await page.evaluate(() => { const v = (s: string) => { const b = document.querySelector(s)?.getBoundingClientRect(); return b === undefined ? null : [Math.round(b.top), Math.round(b.bottom)]; }; return { head: v('.fy-ask-head'), tabs: v('[role="tablist"]'), goal: v('[data-item-pane]:not([hidden]), .fy-work-doc__text h2'), text: v('.fy-work-doc__text'), dock: v('[data-ask-page] :is(.fy-ask-reply, .fy-ask-foot)'), note: document.querySelector('[data-note-before-yes]')?.textContent, itemTabs: v('.fy-item [role="tablist"]') }; });
    say('PLACES ' + width + ' ' + JSON.stringify(seen)); expect((seen.text?.[0] ?? 9_999) + 60, 'the spec is in sight above the buttons').toBeLessThan(seen.dock?.[0] ?? 0); expect(seen.note ?? '').toMatch(/own words:\s*\S/u);
    await page.locator('.fy-item__open').first().click().then(async () => { await page.waitForTimeout(2_500); say('ORIGINAL ' + width + ' ' + new URL(page.url()).pathname.replace(world.daemonId, 'd') + new URL(page.url()).search); await shot(page, 'original-' + width); }, error => say('NO OPEN ' + String(error).slice(0, 200)));
    await go(ask); await page.click('[data-plan-open]').catch(() => undefined);
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLButtonElement>('[data-answer]')].every(b => !b.disabled), null, { timeout: 20_000 }).catch(() => undefined);
    await page.locator('[data-answer]').filter({ hasText: 'Approve' }).first().click({ timeout: 10_000 });
    await page.waitForTimeout(3_000); await shot(page, 'approved-' + width);
    const after = JSON.parse((await world.adminCall('GET', '/v1/agendas/' + ask)).text) as { state?: string; closedAs?: string };
    const board = (await world.adminCall('GET', '/v1/board/tasks/' + ids['task' + width])).text;
    say('AFTER ' + width + ' item ' + after.state + ' task ' + (/"stage":"[^"]*"/u.exec(board)?.[0] ?? '') + ' ' + (/"approved[^,]*,/iu.exec(board)?.[0] ?? ''));
    expect(after.state).not.toBe('open');
  });

test('a low phone, 390x660: the end of the spec can be read, and a new version holds the yes again', async () => {
  const page = await paired(390); await page.setViewportSize({ width: 390, height: 660 });
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${LEAD_FERRET}/${ids.ask660}`);
  await page.locator('[data-plan-open]').click({ timeout: 90_000 });
  await page.getByText('The map is loaded when somebody scrolls to it.').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1_500); await shot(page, 'low-open');
  await page.evaluate(() => { const s = document.querySelector('.fy-ask-sheet') as HTMLElement; s.scrollTop = s.scrollHeight; });
  await page.waitForTimeout(500); await shot(page, 'low-end');
  const ends = await page.evaluate(() => { const last = [...document.querySelectorAll('.fy-work-doc__text p, .fy-work-doc__text li')].at(-1)?.getBoundingClientRect(); const dock = document.querySelector('[data-ask-page] :is(.fy-ask-reply, .fy-ask-foot)')?.getBoundingClientRect(); return [Math.round(last?.bottom ?? 0), Math.round(dock?.top ?? 0)]; });
  say('LOW END ' + JSON.stringify(ends)); expect(ends[0]).toBeLessThanOrEqual(ends[1] ?? 0);
  const yes = page.locator('[data-answer]').filter({ hasText: 'Approve' }).first();
  expect(await yes.isDisabled()).toBe(false);
  await as('PUT', `/v1/board/tasks/${ids.task660}/spec`, { markdown: SPEC.replace('two seconds', 'one second') });
  await page.waitForTimeout(6_000); await shot(page, 'low-newer');
  say('NEWER ' + JSON.stringify({ url: new URL(page.url()).pathname.replace(world.daemonId, 'd'), yes: await yes.isDisabled().catch(() => 'gone'), words: (await page.locator('[data-ask-page]').first().innerText()).slice(0, 400) }));
});
