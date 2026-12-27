/** THROWAWAY: one ferret with its agenda off, in the real app over the real daemon. Made-up words only. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
const request = async (plugin: string, key: string, kind: string, title: string, more: Record<string, unknown> = {}) => {
  const ref = await world.raiseAs?.(plugin, { kind, title, why: 'Made-up words for a walk.', ...more } as never, crypto.randomUUID(), key);
  const id = /A\d+/u.exec(String(ref))?.[0] ?? '';
  say('request', plugin, kind, title, id);
  return id;
};
const rowOf = async (id: string) => { const r = JSON.parse((await world.adminCall('GET', '/v1/requests/rows')).text) as Record<'open' | 'later' | 'ended', { id: string }[]>; return (['open', 'later', 'ended'] as const).filter(k => r[k].some(x => x.id === id)); };
const askState = async (id: string) => { const r = JSON.parse((await world.adminCall('GET', `/v1/agenda/asks/${id}`)).text) as { state?: string; waiting?: string; request?: string; closeReason?: string }; return [r.state, r.waiting, r.request, r.closeReason]; };
const inGroup = (id: string) => page.locator(`[data-place-group="requests"] [data-ask="${id}"]`);
const inFold = (id: string) => page.locator(`[data-requests-later] [data-ask="${id}"]`);
const onPage = async () => ({ group: await page.locator('[data-place-group="requests"] li[data-ask]').evaluateAll(all => all.map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').trim())), later: await page.locator('[data-requests-later] li[data-ask]').evaluateAll(all => all.map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').trim())), inbox: await page.locator('[data-place-body="inbox"] li[data-ask]').evaluateAll(all => all.map(n => n.getAttribute('data-ask'))), empty: await page.locator('[data-asks-empty]').allTextContents() });
const menu = async (row: import('playwright-core').Locator, name: RegExp) => { await row.locator('[data-row-more]').first().click(); await page.getByRole('menuitem', { name }).first().click(); await sleep(2_000); };
const wide = async () => await page.evaluate(() => ({ sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll<HTMLElement>('[data-place-group="requests"] button')].map(b => Math.round(b.getBoundingClientRect().height)), rows: [...document.querySelectorAll<HTMLElement>('[data-place-group="requests"] li[data-ask]')].map(b => Math.round(b.getBoundingClientRect().height)) }));
const badge = async () => await page.locator('nav a, nav button, [data-nav-item]').evaluateAll(all => all.map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').trim()).filter(x => /Inbox|Requests|Agenda/u.test(x)));

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
});
afterAll(async () => { await world?.stop(); });


const chat = () => at('ferrets/' + TALK_FERRET + '/chat');
const THINGS = { 390: ['Colour of the gate', 'Painting the gate', 'A bench by the pond', 'Where people sit'], 1280: ['Seeds for the spring', 'Vegetables this year', 'Lamps along the path', 'Light after dark'] } as const;
const typed = (): { role: string; text: string }[] => {
  const file = (world.talk as { transcript: { file(): string } }).transcript.file();
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { type: string; message?: { content?: unknown } }).filter(l => l.type === 'user').map(l => ({ role: 'user', text: ((l.message?.content as { text?: string }[])[0]?.text) ?? '' }));
};
const NOTE = 'From Ferretry, not from the owner: ';
const send = async (words: string) => {
  const box = page.locator('[data-slot="main"] [contenteditable="true"]').first();
  await box.click();
  await page.keyboard.type(words, { delay: 5 });
  await page.locator('[data-slot="main"] [data-composer-send]').first().click();
  for (let n = 0; n < 60 && !typed().some(t => t.text.startsWith(words)); n += 1) await sleep(500);
  await sleep(2_500);
  const found = typed().filter(t => t.text.startsWith(words)).map(t => t.text);
  if (found.length === 0) {
    await pic(`x-lost-${words.replace(/\W+/gu, '-')}`);
    say('LOST', words, 'transcript', typed().map(t => t.text.slice(0, 200)));
    say('LOST rows', (JSON.parse((await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/sends`)).text) as { sends: Record<string, unknown>[] }).sends.slice(-6));
  }
  return found;
};

const row = (key: string) => page.locator('[data-session-action-item="' + key + '"]:visible').first();
const KEYS = ['agenda', 'work', 'topics'] as const;
type Key = (typeof KEYS)[number];
const NAME = { agenda: 'agenda', work: 'work', topics: 'topics' } as const;
const open = async () => {
  await page.locator('[data-modes-trigger]:visible').first().click();
  for (const key of KEYS) await row(key).waitFor({ timeout: 20_000 });
  await sleep(1_200);
};
const shut = async () => { await page.keyboard.press('Escape'); await sleep(900); };
const flip = async (key: Key) => {
  const before = (await row(key).innerText()).replace(/\s+/gu, ' ');
  await row(key).locator('input').click();
  await sleep(1_500);
  return { key, before, after: (await row(key).innerText()).replace(/\s+/gu, ' ') };
};
const path = (key: Key) => `/v1/ferrets/${TALK_FERRET}/${NAME[key]}-mode`;
const mode = async (key: Key) => (JSON.parse((await world.adminCall('GET', path(key))).text) as { enabled: boolean }).enabled;
const modes = async () => ({ agenda: await mode('agenda'), work: await mode('work'), topics: await mode('topics') });
const bubbles = async (words: string) => (await page.locator('[data-slot="main"]').first().innerText()).split(words).length - 1;
const boxes = async () => await page.locator('[data-session-action-item]:visible').evaluateAll(all => all.map(n => { const b = n.getBoundingClientRect(); const parts = [...n.children].map(c => { const r = c.getBoundingClientRect(); return [(c.textContent ?? '').slice(0, 60), Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }); return { key: n.getAttribute('data-session-action-item'), left: Math.round(b.left), top: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), over: n.scrollWidth - n.clientWidth, parts }; }));
const task = async (title: string) => await asTalk('POST', '/v1/board/tasks', { kind: 'chore', title, ask: { text: 'Plant the small tree by the wall.', source: 'chat' } });
const topic = async (title: string) => await asTalk('POST', '/v1/topics', { topic: { title, premise: 'You asked how the garden should look.', context: '', tabs: [] } });

for (const [width, height] of [[390, 844], [1280, 900]] as const)
  test(`three switches of one ferret at ${width}`, async () => {
    if (page === undefined) await enter(false);
    await page.setViewportSize({ width, height });
    for (const key of KEYS) say('reset', key, (await world.adminCall('PATCH', path(key), { enabled: true })).status);
    await page.goto(chat());
    await page.locator('[data-slot="main"] [contenteditable="true"]').first().waitFor({ timeout: 90_000 });
    await sleep(3_000);
    await clean();
    // The first line of a reset may still wait: take it out of the way.
    await send(`Good morning at ${width}`);
    const lines = typed().length;
    await open();
    await pic(`4-three-on-${width}`);
    say(width, 'rows of Options', (await page.locator('[data-modes-body]:visible').first().innerText()).replace(/\n+/gu, ' | ').slice(0, 700));
    say(width, 'boxes on', await boxes());
    say(width, 'press', await flip('work'));
    say(width, 'press', await flip('topics'));
    await pic(`5-two-off-${width}`);
    say(width, 'boxes off', await boxes());
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(700);
    await pic(`5-two-off-dark-${width}`);
    await page.emulateMedia({ colorScheme: 'light' });
    await shut();
    expect(await modes()).toEqual({ agenda: true, work: false, topics: false });
    expect(typed().length, 'a press types nothing').toBe(lines);
    const t1 = await task(`Plant a tree ${width}`);
    say(width, 'new task while off', t1.status, t1.text.slice(0, 400));
    expect(t1.status).toBe(403);
    expect(t1.text).toContain('Work is off for you');
    const p1 = await topic(width === 390 ? "The wall by the street" : "Birds in the winter");
    say(width, 'new topic while off', p1.status, p1.text.slice(0, 400));
    expect(p1.status).toBe(409);
    const made = await asTalk('POST', '/v1/agendas', { item: item({ title: THINGS[width][0], newTopic: THINGS[width][1] }) });
    say(width, 'item with newTopic while topics off', made.status, made.text.slice(0, 300));
    expect(made.status).toBe(200);
    const topics = await world.adminCall('GET', '/v1/topics');
    expect(topics.text, 'no topic was made').not.toContain(THINGS[width][1]);
    const back = await asTalk('PATCH', path('topics'), { enabled: true });
    say(width, 'the ferret turns topics on itself', back.status, back.text.slice(0, 300));
    expect(back.status).toBe(403);
    expect(await mode('topics')).toBe(false);
    const own = await asTalk('PATCH', path('topics'), { enabled: false });
    say(width, 'the ferret turns topics off itself', own.status, own.text.slice(0, 200));
    const missing: string[] = [];
    for (const part of ['agenda', 'work', 'topics']) {
      const text = await asTalk('GET', `/v1/instructions/${part}`);
      say(width, 'instructions --text', part, text.status, text.text.length, text.text.slice(0, 160));
      if (text.status !== 200) missing.push(`${part} ${text.status}`);
    }
    const words = `Water the roses at ${width}`;
    const got1 = await send(words);
    say(width, 'typed', got1);
    expect(got1[0]?.split(NOTE), 'two lines, one a part').toHaveLength(3);
    expect(got1[0]).toContain('Work is OFF for you.');
    expect(got1[0]).toContain('Topics are OFF for you.');
    expect(await bubbles(words), 'one bubble').toBe(1);
    expect(await bubbles(NOTE.trim()), 'no note on the page').toBe(0);
    expect(await bubbles('are OFF for you')).toBe(0);
    await pic(`6-bubble-${width}`);
    await page.reload();
    await page.locator('[data-slot="main"] [contenteditable="true"]').first().waitFor({ timeout: 90_000 });
    await sleep(3_000);
    await clean();
    expect(await bubbles(words), 'one bubble after a reload').toBe(1);
    expect(await bubbles(NOTE.trim())).toBe(0);
    expect((await send(`And the tulips at ${width}`)).join(''), 'said once').not.toContain(NOTE);
    await open();
    say(width, 'after a reload', await boxes());
    for (const key of ['work', 'topics', 'work', 'topics', 'work', 'topics'] as const) say(width, 'press', await flip(key));
    await pic(`7-on-again-${width}`);
    await shut();
    expect(await modes()).toEqual({ agenda: true, work: true, topics: true });
    const last = await send(`Now the lawn at ${width}`);
    say(width, 'typed', last);
    expect(last[0]?.split(NOTE)).toHaveLength(3);
    expect(last[0]).toContain('Work is now ON');
    expect(last[0]).toContain('Topics are now ON');
    const t2 = await task(`Plant a tree ${width}`);
    say(width, 'new task while on', t2.status, t2.text.slice(0, 300));
    expect(t2.text).not.toContain('Work is off for you');
    const p2 = await topic(width === 390 ? "The wall by the street" : "Birds in the winter");
    say(width, 'new topic while on', p2.status, p2.text.slice(0, 200));
    expect(p2.status).toBe(200);
    const log = await world.adminCall('GET', '/v1/audit');
    say(width, 'security log', log.status, [...new Set(log.text.match(/[a-z]+\.mode-changed/gu) ?? [])]);
    const folder = dirname((world.talk as { transcript: { file(): string } }).transcript.file());
    const started = readdirSync(folder).filter(f => f.startsWith('argv-')).sort().map(f => readFileSync(join(folder, f), 'utf8'));
    say(width, 'what the start gave', started.map(a => [a.length, a.includes('fy task new'), a.includes('fy topic'), a.includes('fy agenda')]), (await world.adminCall('GET', '/v1/ferrets/' + TALK_FERRET)).text.match(/"(role|parent|mode)":"[^"]*"/gu));
    say(width, 'sideways', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
    say(width, 'no text in this world for', missing);
  });
