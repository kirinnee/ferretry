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

test('point 4', async () => {
  void context;
  let topic: Record<string, unknown> = { newTopic: 'The garden door' };
  let id: string;
  try { id = await raise(item(topic)); } catch { topic = {}; id = await raise(item({})); }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base()}?ask=${id}`);
  await page.locator('[data-ask-page]').first().waitFor({ timeout: 90_000 });
  await sleep(5_000);
  await clean();
  await page.locator(BOX).first().waitFor({ timeout: 60_000 });
  await page.locator(BOX).first().click();
  await page.keyboard.type('Green, but only the outside.');
  await sleep(700);
  say('lines before send', await words('.fy-ask-page__line'));
  await shot('1-typed');
  await page.locator('[data-composer-send]').first().click();
  await sleep(4_000);
  say('after the typed reply', await state(id));
  say('page says', await words('[data-ask-hint], [data-ask-sent], .fy-ask-page__meta'));
  await shot('2-after-send');
  await look('3-list-after-reply');
  if ((await read(id)).state !== 'answered') {
    const { etag } = await read(id);
    const pressed = await asTalk('POST', `/v1/agendas/${id}/answer`, { etag, reply: { type: 'choice', choice: 'green' } });
    say('pressed instead', pressed.status, pressed.text.slice(0, 200));
    const ownerPress = await world.adminCall('POST', `/v1/agendas/${id}/answer`, { etag, reply: { type: 'choice', choice: 'green' } });
    say('pressed as the owner', ownerPress.status, ownerPress.text.slice(0, 200), await state(id));
  }
  await put(id, got('Colour for the garden door', 'The outside is green. It dries until tomorrow.'));
  say('after the result', await state(id));
  await look('4-list-after-result');
  await page.goto(`${base()}?ask=${id}`);
  await sleep(4_000);
  await shot('5-item-after-result');
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/topic/${(await read(id)).topic}?tab=decisions`);
  await sleep(4_000);
  await clean();
  await page.getByRole('tab', { name: /Decisions/u }).first().click().catch(() => undefined);
  await sleep(1_500);
  say('new answers on the topic', await words('[data-new-answers]'));
  await shot('7-topic');
  await page.goto(base());
  await sleep(3_000);
  await page.getByRole('button', { name: /^Updates/u }).or(page.getByRole('tab', { name: /^Updates/u })).or(page.getByRole('link', { name: /^Updates/u })).first().click().catch(() => undefined);
  await sleep(1_500);
  say('updates says', (await words('main')).at(-1)?.slice(0, 500));
  await shot('8-updates');
  const chat = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`;
  await page.goto(chat);
  await sleep(6_000);
  await clean();
  say('chat address', page.url(), 'says', (await words('main')).at(-1)?.slice(0, 700));
  await shot('11-chat');
  const chip = page.locator('button[data-agenda-line]').first();
  say('chip', await chip.count(), (await chip.count()) > 0 ? `${await chip.innerText()} / ${await chip.getAttribute('aria-label')}` : '');
  if ((await chip.count()) > 0) { await chip.click().catch(() => undefined); await sleep(1_500); await shot('12-chip-open'); say('list', (await words('[role="dialog"], [data-agenda-list], [popover]')).join(' | ').slice(0, 500)); }
  await put(id, item({ title: 'A second coat on the door?', need: 'Say yes or no.', about: 'You said: green, but only the outside. One coat is thin.', why: 'It lasts longer.', after: 'I paint it tomorrow.', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 'Yes', where: 'The first coat is thin in two places.' }));
  say('after a new question', await state(id));
  await look('6-list-new-question');
});
