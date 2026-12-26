/** THROWAWAY: Requests and rights: a Request is no agenda item, and a device that only reads and chats answers none, in the real app over the real daemon. Made-up words only. */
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
  const made = await asTalk('POST', '/v1/agendas', { item: body, newItem: { reason: 'It is about another thing in the garden.' } });
  say('raise', made.status, made.text.slice(0, 300));
  if (made.status !== 200) throw new Error('not raised');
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


const where = () => new URL(page.url()).pathname.replace(world.daemonId, 'M').replace(encodeURIComponent(world.daemonId), 'M') + new URL(page.url()).search;
const pic = async (name: string) => { await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 }); };
const over = async () => (await page.locator('[data-overlay-screen]').count()) > 0;
const at = (rest: string) => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/${rest}`;
/** Presses and tells, from inside the page: when the item was gone, and what stood there in that very frame. */
const press = async (selector: string, id: string) => {
  await page.evaluate(pressed => {
    const probe = { at: 0, gone: 0, then: '', most: 0 };
    (window as unknown as { probe: typeof probe }).probe = probe;
    document.addEventListener('click', () => {
      probe.at = performance.now();
      const look = (): void => {
        const items = [...document.querySelectorAll('[data-ask-page]')];
        probe.most = Math.max(probe.most, items.length);
        if (items.some(n => n.getAttribute('data-ask') === pressed)) requestAnimationFrame(look);
        else { probe.gone = performance.now(); probe.then = items[0]?.getAttribute('data-ask') ?? (document.querySelector('[data-overlay-screen]') === null ? 'the chat' : 'the overlay with no item'); }
      };
      requestAnimationFrame(look);
    }, { capture: true, once: true });
  }, id);
  await page.locator(selector).first().click();
  await page.waitForFunction(() => (window as unknown as { probe: { gone: number } }).probe.gone > 0, null, { timeout: 30_000 }).catch(() => undefined);
  return await page.evaluate(() => { const p = (window as unknown as { probe: { at: number; gone: number; then: string; most: number } }).probe; return { ms: Math.round(p.gone - p.at), then: p.then, most: p.most }; });
};


const enter = async (limited: boolean) => {
  const minted = await world.adminCall('POST', '/v1/pair/code', limited ? { grants: 'limited' } : {});
  const body = JSON.parse(minted.text) as { code: string; pairUrl: string };
  const fp = new URL(body.pairUrl).hash.split(';').find(part => part.startsWith('fp='))?.slice(3) ?? '';
  ({ context, page } = await world.phone());
  await page.goto(`${world.siteOrigin}/pair`);
  await page.evaluate(f => { window.location.hash = f; }, `v1;url=${encodeURIComponent(world.daemonOrigin)};code=${body.code};fp=${fp}`);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
};
/** A Request as its own plugin raises it: the raiser and the key say that it is one. */
const request = async (plugin: string, key: string, kind: string, title: string) => {
  const ref = await world.raiseAs?.(plugin, { kind, title, why: 'Made-up words for a walk.' } as never, crypto.randomUUID(), key);
  const id = /A\d+/u.exec(String(ref))?.[0] ?? '';
  say('request', plugin, kind, title, id);
  return id;
};
const rowOf = async (id: string) => { const r = JSON.parse((await world.adminCall('GET', '/v1/requests/rows')).text) as Record<'open' | 'later' | 'ended', { id: string }[]>; return (['open', 'later', 'ended'] as const).filter(k => r[k].some(x => x.id === id)); };
const askState = async (id: string) => { const r = JSON.parse((await world.adminCall('GET', `/v1/agenda/asks/${id}`)).text) as { state?: string; waiting?: string; request?: string; closeReason?: string }; return [r.state, r.waiting, r.request, r.closeReason]; };
const onPage = async () => await page.locator('[data-request]').evaluateAll(all => all.map(n => `${n.getAttribute('data-request')} ${n.getAttribute('data-request-state')}`));

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
});
afterAll(async () => { await world?.stop(); });


const LINE = '[data-agenda-line]';
const numbers = async () => await page.evaluate(() => ({
  chip: document.querySelector('[data-agenda-line]')?.textContent ?? null,
  badges: [...document.querySelectorAll('[data-nav] [class*="badge"], .fy-nav__badge')].map(n => (n.textContent ?? '').trim()).filter(t => t !== ''),
  title: document.title,
}));

const gotIt = (title: string, where: string, over: Record<string, unknown> = {}) => ({ title, type: 'got-it', about: 'You asked: why is it so dear?', where, need: 'Press Got it.', tabs: 'not-needed', after: 'Nothing more.', ...over });
const reply = async (id: string, body: unknown) => {
  const { etag } = await read(id);
  const done = await world.adminCall('POST', `/v1/agendas/${id}/answer`, { etag, reply: body });
  if (done.status !== 200) throw new Error(`answer ${done.status} ${done.text}`);
};
const write = async (id: string, body: Record<string, unknown>) => {
  const { etag, topic } = await read(id);
  const put = async (stillTrue?: string[]) => await asTalk('PUT', `/v1/agendas/${id}`, { etag, item: { ...body, topic }, ...(stillTrue === undefined ? {} : { stillTrue }) });
  let done = await put();
  // As a ferret does: it confirms the lines the refusal names.
  const named = /Not written: ([a-z, ]+) (?:is|are) word for word/u.exec(done.text)?.[1];
  if (done.status === 400 && named !== undefined) done = await put(named.split(', '));
  if (done.status !== 200) throw new Error(`put ${done.status} ${done.text}`);
};
const listed = async () => await page.locator('[data-agenda-drawer] [data-ask]').evaluateAll(all => all.map(n => [n.getAttribute('data-ask'), (n.textContent ?? '').replace(/\s+/gu, ' ').slice(0, 70)]));
test('what waits for a press counts, a Got it too', async () => {
  await enter(false);
  let n = 0;
  let garden = '';
  const NAMES = [['Paint for the shed', 'Colour of the gate', 'Tiles for the roof'], ['Wood for the bridge', 'Lamps along the path', 'Fish for the pond']] as const;
  for (const [width, height] of [[390, 844], [1280, 900]] as const) {
    const [SHED, GATE, ROOF] = NAMES[n] as (typeof NAMES)[number];
    n += 1;
    const tell = (...w: unknown[]) => say('ACK', width, ...w);
    await page.setViewportSize({ width, height });
    const openChat = async () => { await page.goto(at(`ferrets/${TALK_FERRET}/chat`)); await page.locator('[data-slot="main"] [contenteditable="true"]').first().waitFor({ timeout: 90_000 }); await sleep(4_500); };
    const asked = await raise(item({ ...(garden === '' ? { newTopic: 'Jobs in the garden' } : { topic: garden }), title: SHED }));
    garden = (await read(asked)).topic;
    const decided = await raise(item({ topic: garden, title: GATE }));
    await reply(asked, { type: 'words', text: 'Why is it so dear?' });
    await reply(decided, { type: 'choice', choice: 'green' });
    await openChat();
    tell('both answered, nothing written yet', await numbers());
    await write(asked, gotIt(SHED, 'It is the good paint: it lasts ten years.'));
    await write(decided, gotIt(GATE, 'The gate is green.'));
    tell('the answer to words', await askState(asked), 'the result of a press', await askState(decided));
    await sleep(3_000);
    tell('LIVE, without a reload', await numbers());
    const question = await raise(item({ topic: garden, title: ROOF }));
    await openChat();
    tell('with a question beside it', await numbers());
    await page.locator(LINE).click();
    await sleep(1_500);
    tell('the list: the question first', await listed(), 'question', question, 'got it', asked, 'asleep', decided);
    await pic(`ack-${width}-list`);
    await page.locator(`[data-agenda-drawer] [data-ask="${asked}"] button`).first().click();
    await page.locator(`[data-ask-page][data-ask="${asked}"]`).first().waitFor({ timeout: 30_000 });
    await sleep(2_000);
    await pic(`ack-${width}-page`);
    const press = page.locator('[data-ask-page] [data-answer="got-it"], [data-ask-page] button:has-text("Got it")').first();
    tell('its Got it', await press.count());
    await press.click();
    await sleep(2_500);
    tell('pressed', await askState(asked));
    await openChat();
    tell('after the press', await numbers());
    await write(decided, gotIt(GATE, 'The paint was sold out: it is NOT green.', { ack: true }));
    await write(asked, gotIt(SHED, 'The shed is painted.'));
    await sleep(3_000);
    tell('could not be done comes back; the next result sleeps', await askState(decided), await askState(asked), await numbers());
    await page.goto(at(''));
    await sleep(4_000);
    tell('Home names it', await page.getByText(GATE).count(), await numbers());
    await pic(`ack-${width}-home`);
    await reply(decided, { type: 'got-it' });
    await reply(question, { type: 'choice', choice: 'green' });
    await openChat();
    tell('all pressed', await numbers());
  }
});
