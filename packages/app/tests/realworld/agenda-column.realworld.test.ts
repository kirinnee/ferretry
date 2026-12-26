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

const PREMISE = `The street party is on the first Saturday of May, and rain is possible. Forty neighbours said they will come. The street is closed to cars from noon, so everything heavy has to arrive before that. The baker brings the bread at ten, the band sets up at noon, and the lamps go on at dusk. Every house on the street has a note with the times. What is missing is a place to go if it rains before noon.`;
const CONTEXT = `Last year it rained at eleven and half of the food was lost. The school hall was free, but nobody had asked for the key.`;
const WHERE = `The tables and the lamps are ready.

| What | Who brings it | How many | When it arrives |
| --- | --- | --- | --- |
| Tables | The school | 12 | Friday, 4 PM |
| Lamps | Mina | 20 | Saturday, 9 AM |
| Bread | The bakery by the bridge | 60 | Saturday, 10 AM |`;
const OPTIONS = [{ id: 'hall', label: 'Use the school hall', detail: 'Room for sixty people.' }, { id: 'week', label: 'Move it a week', detail: 'The band is free then too.' }];
const say = async (name: string) => console.log('PRESS ' + name + ' ' + JSON.stringify(await page.evaluate(() => {
  const at = (e: Element) => { const b = e.getBoundingClientRect(); return Math.round(b.left) + ',' + Math.round(b.top) + ' w' + Math.round(b.width); };
  return { page: at(document.querySelector('[data-ask-page]')!), side: document.documentElement.scrollWidth <= innerWidth,
    parts: [...document.querySelectorAll('.fy-ask-sheet h1, .fy-ask-sheet h2, .fy-ask-page__answers')].map(e => (e.matches('.fy-ask-page__answers') ? 'ANSWERS' : e.textContent) + ' ' + at(e)) };
})));
const look = async (plain: boolean, dark: boolean) => {
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' }); await sleep(400);
  if (plain) await page.evaluate(d => { const h = document.documentElement; h.dataset.theme = d ? 'studio-dark' : 'studio-light'; delete h.dataset.style; delete h.dataset.palette; }, dark);
};
const shoot = async (name: string, width: number, plain = false, dark = false) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await look(plain, dark); await sleep(700);
  await say(name + ' ' + width);
  await page.screenshot({ path: `${shots}/${name}-${width}-${plain ? 'plain' : 'paint'}-${dark ? 'dark' : 'light'}.jpg`, type: 'jpeg', quality: 82 });
};
const visit = async (id: string) => { await page.goto(itemUrl(id)); await page.locator('[data-ask-page] .fy-ask-choice').first().waitFor({ timeout: 90_000 }); await sleep(2_500); };
test('one item, wide and narrow', async () => {
  const topic = (await ok('POST', '/v1/topics', { topic: { title: 'What we do when it rains', premise: 'p', context: '', tabs: [] } })).id;
  const make = async (over: Record<string, unknown>) => (await ok('POST', '/v1/agendas', { agenda: {
    title: 'The rain plan of the street party', topic, premise: PREMISE, context: CONTEXT, whereWeAre: WHERE,
    rounds: [{ after: 'I tell every house where to go.', action: { type: 'choice', recommended: 'hall', why: 'It is free all day.', options: OPTIONS } }],
    links: { tasks: [], artifacts: [{ kind: 'plan', title: 'The list of helpers', ref: 'https://example.com/helpers' }] }, ...over } })).id as string;
  const plan = await make({});
  const twice = await make({ title: 'Which band plays from five to eight?', premise: 'Which band plays from five to eight?', whereWeAre: 'Which band plays from five...', context: '', links: { tasks: [], artifacts: [] },
    rounds: [{ after: 'I write to the band.', action: { type: 'choice', recommended: 'owls', why: 'They know our songs.', options: [{ id: 'owls', label: 'The Owls', detail: 'The Owls' }, { id: 'spoons', label: 'Four Spoons', detail: 'They play louder.' }] } }] });
  const paged = (await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('Where the long table stands', 'choice', {
    need: 'Where should the long table stand?', after: 'I draw it on the plan.', tabs: [{ id: 'costs', title: 'Costs', body: 'The table is free. Twelve cloths cost 24 in all.' }, { id: 'notes', title: 'Notes', body: 'The north side has shade until four.' }],
    options: [{ label: 'North side', detail: 'Shade until four.' }, { label: 'Middle', detail: 'Everybody passes it.' }], recommended: 'North side', why: 'Shade until four.' }) }));
  const pagedId = (paged.id ?? paged.agenda?.id) as string;
  await visit(plan);
  const card = page.getByRole('button', { name: 'Not now' }).first(); if (await card.isVisible().catch(() => false)) await card.click().catch(() => undefined);
  for (const width of [390, 1280, 1920]) for (const plain of [false, true]) for (const dark of [false, true]) { if (plain || dark) await shoot('plan', width, plain, dark); else { await visit(plan); await shoot('plan', width); } if (plain && dark) { await page.emulateMedia({ colorScheme: 'light' }); } }
  await visit(twice); for (const width of [390, 1280, 1920]) await shoot('twice', width);
  if (pagedId !== undefined) { await visit(pagedId); for (const width of [390, 1280, 1920]) await shoot('tabs', width); }
  if (process.env.LOOK_NEW !== undefined) for (const wide of ['readable', 'balanced']) {
    const had = await page.evaluate(w => { const out: string[] = []; for (const k of Object.keys(localStorage)) { try { const v = JSON.parse(localStorage.getItem(k)!); if (v?.device !== undefined) { v.device['conversationWidth'] = w; localStorage.setItem(k, JSON.stringify(v)); out.push(k); } } catch {} } return out; }, wide);
    console.log('PRESS width key ' + JSON.stringify(had));
    await visit(plan); for (const width of [1280, 1920]) await shoot('width-' + wide, width);
  }
});
