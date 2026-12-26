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
const row = () => page.locator('[data-session-action-item="agenda"]:visible').first();
const flip = async () => {
  await page.locator('[data-modes-trigger]:visible').first().click();
  await row().waitFor({ timeout: 20_000 });
  await sleep(700);
  const before = (await row().innerText()).replace(/\s+/gu, ' ');
  await row().locator('input').click();
  await sleep(1_500);
  const after = (await row().innerText()).replace(/\s+/gu, ' ');
  return { before, after };
};
const shut = async () => { await page.keyboard.press('Escape'); await sleep(900); };
const mode = async () => (JSON.parse((await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/agenda-mode`)).text) as { enabled: boolean }).enabled;
const bubbles = async (words: string) => (await page.locator('[data-slot="main"]').first().innerText()).split(words).length - 1;
const chip = async () => (await page.locator('button[data-agenda-line]:visible').allInnerTexts()).map(t => t.replace(/\s+/gu, ' ').trim());

for (const [width, height] of [[390, 844], [1280, 900]] as const)
  test(`the agenda of one ferret, off and on, at ${width}`, async () => {
    if (page === undefined) await enter(false);
    await page.setViewportSize({ width, height });
    await world.adminCall('PATCH', `/v1/ferrets/${TALK_FERRET}/agenda-mode`, { enabled: true });
    const id = await raise(item({ title: THINGS[width][0], newTopic: THINGS[width][1] }));
    await page.goto(chat());
    await page.locator('button[data-agenda-line]').first().waitFor({ timeout: 90_000 });
    await sleep(3_000);
    await clean();
    expect(await mode()).toBe(true);
    const lines = typed().length;
    await page.locator('[data-modes-trigger]:visible').first().click();
    await row().waitFor({ timeout: 20_000 });
    await sleep(900);
    await pic(`1-options-on-${width}`);
    say(width, 'first rows of Options', (await page.locator('[data-modes-body]:visible').first().innerText()).replace(/\n+/gu, ' | ').slice(0, 400));
    await shut();
    const off = await flip();
    say(width, 'press', off);
    await pic(`2-options-off-${width}`);
    await shut();
    expect(await mode()).toBe(false);
    expect(typed().length, 'the press types nothing').toBe(lines);
    // From the press on: its own item is refused, the notice and what is open are not.
    const refused = await asTalk('POST', '/v1/agendas', { item: item({ title: THINGS[width][2], newTopic: THINGS[width][3] }) });
    say(width, 'new item', refused.status, refused.text.slice(0, 400));
    expect(refused.status).toBe(409);
    const old = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'add', source: 'agent-raised', sourceRef: null, subject: `The pond leaks at ${width}`, title: `The pond leaks at ${width}`, kind: 'info', why: 'It leaks.', context: null, howToResolve: 'Read it.', surface: true, notice: true });
    say(width, 'fy notify', old.status);
    expect(old.status).toBe(200);
    say(width, 'chip while off', await chip());
    // The chip while off is josey's piece of tonight: asserted once that is in (CHIP=1).
    if (process.env.CHIP === '1') expect((await chip()).length).toBe(1);
    const secret = await request('vault', `vault.input:walk-${width}`, 'input', `Type the garden password, ${width}`);
    say(width, 'password request stands', await askState(secret));
    // The next message carries the line, once, and the bubble holds only the owner's words.
    const words = `Water the roses at ${width}`;
    const got1 = await send(words);
    say(width, 'typed', got1);
    expect(got1).toHaveLength(1);
    expect(got1[0]?.split(NOTE)).toHaveLength(2);
    expect(got1[0]).toContain('Agenda is OFF for you.');
    expect(await bubbles(words), 'one bubble').toBe(1);
    expect(await bubbles(NOTE.trim()), 'no note on the page').toBe(0);
    expect(await bubbles('Agenda is OFF'), 'no row of its own').toBe(0);
    await pic(`3-bubble-${width}`);
    await page.reload();
    await page.locator('[data-slot="main"] [contenteditable="true"]').first().waitFor({ timeout: 90_000 });
    await sleep(3_000);
    await clean();
    expect(await bubbles(words), 'one bubble after a reload').toBe(1);
    expect(await bubbles(NOTE.trim())).toBe(0);
    const second = await send(`And the tulips at ${width}`);
    expect(second.join(''), 'said once').not.toContain(NOTE);
    // on, off, on: only the last one goes, and never under a command
    for (let n = 0; n < 3; n += 1) { say(width, 'press again', await flip()); await shut(); }
    expect(await mode()).toBe(true);
    const command = await send('/status');
    say(width, 'a command', command);
    expect(command.join('')).not.toContain(NOTE);
    const last = await send(`Now the lawn at ${width}`);
    say(width, 'typed', last);
    expect(last[0]?.split(NOTE)).toHaveLength(2);
    expect(last[0]).toContain('now ON');
    const again = await asTalk('POST', '/v1/agendas', { item: item({ title: THINGS[width][2], newTopic: THINGS[width][3] }) });
    expect(again.status).toBe(200);
    say(width, 'the open item', await state(id));
    say(width, 'page', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
  });

test('a ferret that starts with its agenda off reads it at the end of its instructions', async () => {
  const folder = dirname((world.talk as { transcript: { file(): string } }).transcript.file());
  const argv = () => readdirSync(folder).filter(f => f.startsWith('argv-')).sort().map(f => readFileSync(join(folder, f), 'utf8'));
  expect(argv().at(-1)).not.toContain('Agenda is OFF for you.');
  await world.adminCall('PATCH', `/v1/ferrets/${TALK_FERRET}/agenda-mode`, { enabled: false });
  const starts = argv().length;
  say('started again', await world.talkAgain?.(), starts, argv().length);
  await sleep(2_000);
  const text = argv().at(-1) ?? '';
  say('argv', argv().map(a => [a.length, a.slice(0, 300), a.slice(-300)]));
  expect(argv().length).toBeGreaterThan(starts);
  expect(text).toContain('Agenda is OFF for you.');
  say('the end of the instructions', text.slice(Math.max(0, text.indexOf('Agenda is OFF') - 200), text.indexOf('Agenda is OFF') + 700));
});
