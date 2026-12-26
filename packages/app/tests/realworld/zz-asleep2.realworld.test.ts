/** THROWAWAY: the owner's point 4 in the real app over the real daemon. Made-up words only. */
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR as string;
let world: World;
let page: Page;
let context: BrowserContext;
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) => (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const say = (...words: unknown[]) => console.log('WALK', ...words.map(w => (typeof w === 'string' ? w : JSON.stringify(w))));
const sleep = (ms: number) => page.waitForTimeout(ms);

const item = (over: Record<string, unknown>) => ({
  title: 'Colour for the garden door', type: 'choice', about: 'You asked: which colour for the door?',
  where: 'The door is sanded and dry.', need: 'Pick a colour.', tabs: 'not-needed',
  options: [{ label: 'Green', detail: 'It matches the hedge.' }, { label: 'Blue', detail: 'It matches the gate.' }],
  recommended: 'Green', why: 'It matches the hedge.', after: 'I paint it today.', ...over,
});
const got = (title: string, where: string) => ({ title, type: 'got-it', about: 'You said: green, but only the outside.', where, need: 'Press Got it.', tabs: 'not-needed', after: 'Nothing more.' });
const read = async (id: string) => JSON.parse((await asTalk('GET', `/v1/agendas/${id}`)).text) as { etag: string; state: string; waiting: string; topic: string; agenda: { rounds: { reply?: unknown }[] } };
const state = async (id: string) => { const r = await read(id); return { state: r.state, waiting: r.waiting, replies: r.agenda.rounds.map(x => x.reply ?? null) }; };
const raise = async (body: Record<string, unknown>) => {
  const made = await asTalk('POST', '/v1/agendas', { item: body });
  say('raise', made.status, made.text.slice(0, 300));
  return (JSON.parse(made.text) as { id: string }).id;
};
const put = async (id: string, body: Record<string, unknown>) => {
  const { etag, topic } = await read(id);
  const done = await asTalk('PUT', `/v1/agendas/${id}`, { etag, item: { ...body, ...(topic === id ? {} : { topic }) } });
  say('put', done.status, done.text.slice(0, 260));
};
const shot = async (name: string) => {
  for (const [w, h] of [[390, 844], [1280, 900]] as const)
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ colorScheme: scheme });
      await sleep(900);
      await page.screenshot({ path: `${shots}/${name}-${w}-${scheme}.jpg`, type: 'jpeg', quality: 80 });
    }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
};
const clean = async () => {
  for (const name of ['Not now', 'Dismiss', 'Close notice']) {
    const b = page.getByRole('button', { name }).first();
    if ((await b.count()) > 0 && (await b.isVisible())) { await b.click().catch(() => undefined); await sleep(400); }
  }
  await page.evaluate(() => {
    const heading = [...document.querySelectorAll('*')].find(n => n.children.length === 0 && n.textContent === 'Name this machine');
    let card: Element | null = heading ?? null;
    while (card?.parentElement && !card.querySelector('button')) card = card.parentElement;
    card?.remove();
  });
};
const base = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;
const words = async (sel: string) => (await page.locator(sel).allInnerTexts()).map(t => t.replace(/\s+/gu, ' ').trim());

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(f => { window.location.hash = f; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
});
afterAll(async () => { await world?.stop(); });

const BOX = '[data-ask-reply] textarea, [data-ask-reply] [contenteditable="true"], [data-ask-reply] [role="textbox"]';
const look = async (name: string) => {
  await page.goto(base());
  await sleep(4_000);
  await clean();
  say(name, 'list says', (await words('main')).join(' | ').slice(0, 900));
  await shot(name);
};

const words4 = async (id: string, text: string) => {
  await page.goto(`${base()}?ask=${id}`);
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 90_000 });
  await sleep(3_000);
  await clean();
  await page.locator(BOX).first().click();
  await page.keyboard.type(text);
  await sleep(600);
  await page.locator('[data-composer-send]').first().click();
  await sleep(3_000);
};
const switchOff = async (name: string) => {
  const file = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=plugins.yaml')).text) as { etag: string; text: string };
  const put = await world.adminCall('PUT', '/v1/config/file', { path: 'plugins.yaml', text: `${file.text.trimEnd()}\n  ${name}: off\n`, etag: file.etag });
  say('switched off', name, put.status, put.text.slice(0, 200));
  await sleep(4_000);
};

test('on its topic, and with topics off', async () => {
  void context;
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await raise(item({ newTopic: 'The garden door' }));
  const { topic } = await read(id);
  await words4(id, 'Green, but only the outside.');
  await put(id, got('Colour for the garden door', 'The outside is green. It dries until tomorrow.'));
  say('after the result', await state(id));
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/topic/${topic}?tab=decisions`);
  await sleep(4_000);
  await clean();
  const tab = page.getByRole('tab', { name: /Decisions/u }).first();
  if ((await tab.count()) > 0) await tab.click().catch(() => undefined);
  await sleep(1_500);
  say('the topic says', (await words('main')).at(-1)?.slice(0, 700));
  say('new answers', await words('[data-new-answers]'), await page.locator('[data-new-answers] a').first().getAttribute('href').catch(() => 'none'));
  await shot('7-topic');
  await page.goto(base());
  await sleep(3_000);
  await page.getByRole('button', { name: /^Updates/u }).or(page.getByRole('tab', { name: /^Updates/u })).or(page.getByRole('link', { name: /^Updates/u })).first().click().catch(() => undefined);
  await sleep(1_500);
  say('updates says', (await words('main')).at(-1)?.slice(0, 500));
  await shot('8-updates');

  await switchOff('topics');
  const alone = await raise(item({ title: 'Oil for the gate?' }));
  await words4(alone, 'Yes, on Sunday.');
  say('topics off, after the typed reply', await state(alone));
  await put(alone, got('Oil for the gate?', 'The oil is on the list for Sunday.'));
  say('topics off, after the result', await state(alone));
  await look('9-topics-off');
  await put(alone, item({ title: 'Which oil?', need: 'Pick one.', about: 'You said: on Sunday.', why: 'It is thin.', after: 'I buy it.', options: [{ label: 'Thin' }, { label: 'Thick' }], recommended: 'Thin', where: 'The shop has two.' }));
  say('topics off, after a new question', await state(alone));

  await switchOff('agenda');
  const reply = await asTalk('GET', `/v1/agendas/${alone}`);
  say('agenda off, a read', reply.status, reply.text.slice(0, 160));
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`);
  await sleep(4_000);
  await clean();
  say('agenda off, the home page', (await words('main')).join(' | ').slice(0, 300));
});
