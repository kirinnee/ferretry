import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
setDefaultTimeout(900_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
let world: World;
let page: Page;
let context: BrowserContext;
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const sleep = (ms: number) => page.waitForTimeout(ms);
const itemUrl = (id: string) =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${encodeURIComponent(TALK_FERRET)}/${encodeURIComponent(id)}`;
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


const ok = async (method: string, path: string, body?: unknown) => {
  const got = await asTalk(method, path, body);
  if (got.status !== 200) throw new Error(method + ' ' + path + ' ' + got.status + ' ' + got.text.slice(0, 400));
  return JSON.parse(got.text) as Record<string, any>;
};
const item = (title: string, type: string, extra: Record<string, unknown>) => ({
  newTopic: title, title, type,
  about: 'The street party is on the first Saturday of May. Forty neighbours said they will come, and the street is closed to cars from noon.',
  where: 'The tables and the lamps are ready. The band has said yes. Only the last small things are open.',
  need: 'Read this once.', tabs: 'not-needed', after: 'Nothing more.', ...extra,
});
const LONG = `The plan has three parts, and two of them are done. The baker brings the bread at ten, the band sets up at noon, and the lamps go on at dusk. Every house on the street has a note with the times, so nobody has to ask.

What is left is the rain plan. If it rains before noon, the tables move into the school hall, which is free all day and has room for sixty people. The caretaker opens the side door at nine and locks it again at ten in the evening.

| What | Who brings it | How many | When it arrives | Where it goes |
| --- | --- | --- | --- | --- |
| Tables | The school | 12 | Friday, 4 PM | Along the north side |
| Lamps | Mina | 20 | Saturday, 9 AM | Over the street |
| Bread | The bakery by the bridge | 60 | Saturday, 10 AM | The long table |

- The street is closed to cars from noon to midnight.
- The band plays from five to eight, with one break.
- Everybody takes one chair home at the end.`;
const picture = async (name: string, sizes: number[], schemes: ('light' | 'dark')[] = ['light'], css?: string) => {
  const style = css === undefined ? undefined : await page.addStyleTag({ content: css });
  for (const colorScheme of schemes)
    for (const width of sizes) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await sleep(700);
      await page.screenshot({ path: `${shots}/${name}-${width}-${colorScheme}.jpg`, type: 'jpeg', quality: 80 });
      const box = await page.locator('.fy-ask-choice, .fy-item__main').first().boundingBox().catch(() => null);
      console.log(`PRESS ${name} ${width} ${colorScheme} button ${box === null ? '-' : Math.round(box.width) + 'x' + Math.round(box.height)}`);
    }
  await style?.evaluate(node => (node as HTMLElement).remove());
  await page.emulateMedia({ colorScheme: 'light' });
};
const open = async (id: string) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(itemUrl(id));
  await page.locator(`[data-ask-page][data-ask="${id}"]`).waitFor({ timeout: 90_000 });
  await page.locator('.fy-ask-choice:not([disabled]), .fy-item__main:not([disabled]), [contenteditable="true"]').first().waitFor({ timeout: 90_000 });
  await sleep(3_000);
};
test('the look of an item', async () => {
  const news = (await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('The tents are booked', 'got-it', {}) })).id as string;
  const read = await ok('GET', '/v1/agendas/' + news);
  const { newTopic: _made, ...again } = item('The tents are booked', 'got-it', { where: 'The tables, the lamps and both tents are ready. The band has said yes.' }) as Record<string, unknown>;
  await ok('PUT', '/v1/agendas/' + news, { etag: read.etag, item: { ...again, topic: read.agenda.topic }, stillTrue: ['about', 'need'] });
  const pick = (await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('Which band plays', 'choice', {
    need: 'Which band should play from five to eight?', after: 'I write to the band and tell the street.',
    options: [{ label: 'The Owls' }, { label: 'Four Spoons' }], recommended: 'The Owls', why: 'They live on the street.' }) })).id as string;
  const todo = (await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('Before the party', 'todo', {
    need: 'Do these before Friday.', after: 'I tell the street that all is ready.',
    steps: [{ id: 'key', text: 'Get the key of the school hall', detail: 'The caretaker has it.' }, { id: 'signs', text: 'Put up the two signs' }] }) })).id as string;
  const topic = (await ok('POST', '/v1/topics', { topic: { title: 'What we do when it rains', premise: 'p', context: '', tabs: [] } })).id;
  const long = (await ok('POST', '/v1/agendas', { agenda: {
    title: 'The rain plan of the street party', topic, premise: 'The street party is on the first Saturday of May, and rain is possible.', context: '', whereWeAre: LONG,
    rounds: [{ after: 'I tell every house where to go.', action: { type: 'choice', recommended: 'hall', why: 'It is free all day.',
      options: [{ id: 'hall', label: 'Use the school hall', detail: 'Room for sixty people, and the kitchen is open.' }, { id: 'wait', label: 'Move it a week', detail: 'The band is free then too.' }] } }],
    links: { tasks: [], artifacts: [] } } })).id as string;
  const words = await ok('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'add', title: 'A name for the party', subject: 'A name for the party', why: 'Made-up words for a picture.',
    premise: 'The street party is in May.', context: 'Nothing else waits on it.', howToResolve: 'What should it be called?', ask: { kind: 'open-question' } });
  const named = (words.items as { id: string; subject: string }[]).find(each => each.subject === 'A name for the party')?.id as string;
  const all = [390, 1280, 1600];
  await open(news);
  const card = page.getByRole('button', { name: 'Not now' }).first();
  if (await card.isVisible().catch(() => false)) await card.click().catch(() => undefined);
  await picture('gotit', all, ['light', 'dark']);
  const COLUMNS = '@media (min-width: 64rem) { .fy-ask-parts [data-agenda-round] { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--gap-md) 2.5rem } .fy-ask-parts [data-agenda-round] > :is(:last-child:nth-child(odd), :has(table)) { grid-column: 1 / -1 } }';
  if (process.env.LOOK_NEW !== undefined) {
    await picture('gotit-tall', [390, 1280], ['light', 'dark'], '.kt-btn.fy-ask-choice { min-height: 4rem !important; align-items: center !important }');
    await picture('gotit-columns', [1280, 1600], ['light'], COLUMNS);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('[data-ask-more]').first().click();
      await sleep(400);
      await page.screenshot({ path: `${shots}/menu-${width}-light.jpg`, type: 'jpeg', quality: 80 });
      await page.getByRole('menuitem', { name: 'What changed' }).click();
      await page.locator('[data-changes-since]').waitFor({ timeout: 20_000 });
      await sleep(600);
      await page.screenshot({ path: `${shots}/changed-${width}-light.jpg`, type: 'jpeg', quality: 80 });
      await page.locator('[data-changes-close]').click();
    }
  }
  await open(pick);
  await picture('choice', all, ['light']);
  await picture('choice', [1280], ['dark']);
  await open(todo);
  await picture('todo', all);
  await open(long);
  await picture('long', all);
  if (process.env.LOOK_NEW !== undefined) await picture('long-columns', [1280, 1600], ['light'], COLUMNS);
  if (process.env.LOOK_NEW !== undefined) {
    await page.setViewportSize({ width: 390, height: 844 });
    console.log('PRESS sheet390 ' + JSON.stringify(await page.locator('.fy-ask-sheet').first().boundingBox()) + ' sideways ' + (await page.evaluate(() => document.documentElement.scrollWidth)));
  }
  await open(named);
  await picture('words', [390, 1280]);
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
  await page.locator('.fy-asks__rows [data-ask]').first().waitFor({ timeout: 60_000 });
  await sleep(2_000);
  await picture('list', all);
  expect(await page.locator('[data-ask]').count()).toBeGreaterThan(3);
});
