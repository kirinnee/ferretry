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

const SETS = {
  390: { first: 'Colour for the garden door', second: 'Seeds under the kitchen window', allow: 'Run the watering script', login: 'The login for the garden ended' },
  1280: { first: 'Roof of the bird house', second: 'Supper on the long table', allow: 'Run the lantern script', login: 'The login for the orchard ended' },
} as const;
test('a full device: a Request is no agenda item', async () => {
  await enter(false);
  for (const [width, height] of [[390, 844], [1280, 900]] as const) {
    const tell = (...w: unknown[]) => say('REQ', width, ...w);
    await page.setViewportSize({ width, height });
    const S = SETS[width];
    const two = [await raise(item({ newTopic: `${S.first} plan`, title: S.first })), await raise(item({ newTopic: `${S.second} plan`, title: S.second }))];
    const allow = await request('create', `create-spend:made-up-x${width}-one`, 'permission', S.allow);
    const later = await request('create', `create-spend:made-up-y${width}-two`, 'permission', `${S.allow} again`);
    const login = await request('logins', `logins.login-ended:made-up-${width}`, 'notice', S.login);
    tell('marks', await askState(allow), await askState(login), 'items', await askState(two[0] as string));

    await page.goto(at('asks'));
    await inGroup(login).waitFor({ timeout: 90_000 });
    await sleep(2_000);
    tell('an old link leads to', where(), 'steps', await page.evaluate(() => history.length));
    tell('the Inbox', await onPage(), 'sizes', await wide(), 'menu', await badge());
    await pic(`req-${width}-page`);

    // Later, Bring back, Put away.
    await menu(inGroup(login), /^Later: /u);
    tell('Later', await rowOf(login), await onPage());
    await page.locator('[data-requests-later] summary').click();
    await sleep(500);
    await pic(`later-${width}`);
    await menu(inFold(login), /^Bring back/u);
    tell('Bring back', await rowOf(login));
    await menu(inGroup(login), /^Put away/u);
    tell('Put away', await rowOf(login), await askState(login), await onPage());

    // Open a command to allow: its X leads back here, its answer too, and never on to an item of the Agenda.
    await inGroup(allow).locator('[data-request-open]').click();
    await page.locator(`[data-ask-page][data-ask="${allow}"]`).waitFor({ timeout: 30_000 });
    await sleep(2_500);
    tell('opened', where(), 'over', await over(), 'X', await page.locator('[data-ask-close]').first().getAttribute('aria-label'), 'answers', await page.locator('[data-answer]').evaluateAll(all => all.map(n => `${n.getAttribute('data-answer')}=${n.textContent}`)));
    await pic(`req-${width}-open`);
    await page.locator('[data-ask-close]').first().click();
    await sleep(1_200);
    tell('X leads to', where(), 'over', await over());
    await inGroup(allow).locator('[data-request-open]').click();
    await page.locator(`[data-ask-page][data-ask="${allow}"] [data-answer]:not([disabled])`).first().waitFor({ timeout: 30_000 });
    await sleep(2_500);
    tell('pressed Allow', await press('[data-ask-page] [data-answer]:not([disabled])', allow));
    await sleep(2_000);
    tell('after Allow', where(), 'over', await over(), await askState(allow), await onPage());
    await pic(`req-${width}-after-allow`);
    await page.goBack(); await sleep(1_500);
    tell('Back after Allow', where(), 'an item open', await page.locator('[data-ask-page]').count());

    // The Agenda: no Request in it, and after its last item no Request either.
    await page.goto(at('agenda'));
    await page.locator(`[data-ask="${two[0]}"]`).first().waitFor({ timeout: 60_000 });
    await sleep(1_500);
    tell('Agenda list', await page.locator('.fy-asks__rows [data-ask]').evaluateAll(all => all.map(n => n.getAttribute('data-ask'))), 'places', await page.locator('[data-places-nav] [data-place]').evaluateAll(all => all.map(n => n.getAttribute('data-place'))));
    await pic(`req-${width}-agenda`);
    await page.locator(`[data-ask="${two[0]}"] button`).first().click();
    for (const id of await page.locator('.fy-asks__rows [data-ask]').evaluateAll(() => [] as string[])) void id;
    await page.locator('[data-ask-page]').first().waitFor({ timeout: 30_000 });
    for (let turn = 0; turn < 6; turn += 1) {
      const now = page.locator('[data-ask-page]').first();
      if ((await now.count()) === 0) break;
      const id = (await now.getAttribute('data-ask')) ?? '';
      await page.locator('[data-ask-page] button:has-text("Green")').first().waitFor({ timeout: 30_000 });
      await sleep(2_500);
      tell('answered', id, await press('[data-ask-page] button:has-text("Green")', id));
      await sleep(1_200);
    }
    tell('after the last item', where(), 'the other Request still open', await rowOf(later), await askState(later));
    await page.goto(at('agenda?place=requests'));
    await sleep(3_000);
    tell('an old link to the Requests place', where(), await onPage());
    await pic(`req-${width}-only-requests`);
    await page.locator('[data-inbox-filter="done"]').click();
    await sleep(2_000);
    tell('Done', await onPage());

    // A ferret that stands at a Request and has nothing else open: the first page and the sidebar must say so.
    const stands = await request('create', `create-spend:made-up-h${width}-home`, 'permission', `${S.allow} for the ferret`, { about: { kind: 'ferret', ref: TALK_FERRET }, from: TALK_FERRET });
    await page.goto(at(''));
    // A fresh computer shows its setup guide in this place until it is skipped.
    const skip = page.getByRole('button', { name: 'Skip for now' });
    await skip.or(page.locator('.fy-need__title')).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
    if (await skip.count() > 0) { await skip.first().click(); await sleep(1_500); }
    await page.locator('.fy-need__title').first().waitFor({ timeout: 60_000 }).catch(() => undefined);
    await sleep(5_000);
    tell('FIRST PAGE', stands, await askState(stands), await page.locator('.fy-need').evaluateAll(all => all.map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').trim())), 'nothing needs you', await page.getByText('Nothing needs you right now').count(), 'sidebar', await page.locator('[data-sbar-needs-you]').evaluateAll(all => all.map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').trim())), 'menu', await badge());
    await pic(`home-${width}`);
    await page.locator('.fy-need').filter({ hasText: 'for the ferret' }).getByRole('button').first().click({ timeout: 15_000 });
    await sleep(2_500);
    tell('FIRST PAGE opens', where(), await page.locator('[data-ask-page]').first().getAttribute('data-ask').catch(() => 'no page'));
  }
});

test('a device that only reads and chats is refused, in words, and nothing changes', async () => {
  const one = await raise(item({ newTopic: 'Paint for the fence plan', title: 'Paint for the fence' }));
  const allow = await request('create', 'create-spend:made-up-z-three', 'permission', 'Run the hedge script');
  const login = await request('logins', 'logins.login-ended:made-up-limited', 'notice', 'The login for the shed ended');
  const full = page;
  await enter(true);
  const said = async () => await page.locator('[role="alert"], [data-row-said], [data-refused-answer], [data-ask-refused], [data-request-failed]').evaluateAll(all => all.map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').trim()).filter(t => t !== ''));
  for (const [width, height] of [[390, 844], [1280, 900]] as const) {
    const tell = (...w: unknown[]) => say('LIMITED', width, ...w);
    await page.setViewportSize({ width, height });
    await page.goto(at('agenda'));
    await inGroup(login).waitFor({ timeout: 90_000 });
    await sleep(2_000);
    await menu(inGroup(login), /^Later: /u);
    tell('Later on a Request', await said(), await rowOf(login));
    await menu(inGroup(login), /^Put away/u);
    tell('Put away', await said(), await rowOf(login), await askState(login));
    await pic(`limited-${width}-requests`);
    await inGroup(allow).locator('[data-request-open]').click();
    await page.locator('[data-ask-page] [data-answer]:not([disabled])').first().waitFor({ timeout: 30_000 });
    await sleep(2_500);
    await page.locator('[data-ask-page] [data-answer]:not([disabled])').first().click();
    await sleep(3_000);
    tell('Allow', where(), await said(), await askState(allow));
    await pic(`limited-${width}-after-allow`);
    await page.goto(at('agenda'));
    await page.locator(`[data-place-body="inbox"] [data-ask="${one}"]`).first().waitFor({ timeout: 60_000 });
    await sleep(2_000);
    tell('what the Agenda says of the refused Allow', await said());
    await page.locator(`[data-place-body="inbox"] [data-ask="${one}"]`).getByRole('button', { name: /^More for/u }).first().click();
    await page.getByRole('menuitem', { name: /Later: /u }).first().click();
    await sleep(2_500);
    tell('Later in the three dots', await said(), await state(one));
    await pic(`limited-${width}-agenda`);
    await page.locator(`[data-place-body="inbox"] [data-ask="${one}"]`).getByRole('button', { name: /^More for/u }).first().click();
    await page.getByRole('menuitem', { name: /Not needed/u }).first().click();
    await page.locator('[data-row-close]').first().click({ timeout: 20_000 });
    await sleep(2_500);
    tell('Close it in the three dots', await said(), await state(one));
    await page.goto(at(`agenda/${TALK_FERRET}/${one}`));
    await page.locator('[data-ask-page] button:has-text("Green")').first().waitFor({ timeout: 60_000 });
    await sleep(2_500);
    await page.locator('[data-ask-page] button:has-text("Green")').first().click();
    await sleep(3_000);
    await page.goto(at('agenda'));
    await sleep(4_000);
    tell('an answer', await said(), await state(one));
    await pic(`limited-${width}-answer`);
  }
  await full.close().catch(() => undefined);
});
