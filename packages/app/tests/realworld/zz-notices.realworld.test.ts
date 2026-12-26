/** THROWAWAY: notices on the agenda: what counts, what only tells, and what seen does, in the real app over the real daemon. Made-up words only. */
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


const notify = async (line: string, noAck: boolean) => {
  const made = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'add', source: 'agent-raised', sourceRef: null, subject: line, title: line, kind: 'info', why: line, context: null, howToResolve: noAck ? 'Only to read. It goes once you have seen it.' : 'Read it, then press Got it.', surface: true, notice: true, ...(noAck ? { ack: false } : {}) });
  say('fy notify', noAck ? '--no-ack' : '', made.status, /"added":"?([^",}]+)/u.exec(made.text)?.[0] ?? made.text.slice(0, 200));
  return /A\d+/u.exec(/"added":[^,}]+/u.exec(made.text)?.[0] ?? '')?.[0] ?? '';
};
/** How the machine places it, from the same list the app reads. */
const placed = async (...ids: string[]) => {
  const out: string[] = [];
  for (const query of ['', '?state=answered,dismissed,archived']) {
    const list = JSON.parse((await world.adminCall('GET', `/v1/agenda/asks${query}`)).text) as { asks?: Row[]; rows?: Row[]; items?: Row[] };
    for (const row of list.asks ?? list.rows ?? list.items ?? []) if (ids.includes(row.id)) out.push([row.id, row.state, row.noticeAs ?? '-', 'v' + String(row.version ?? '-'), row.closeReason ?? ''].join(' ').trim());
  }
  return out;
};
interface Row { id: string; state: string; noticeAs?: string; version?: number; closeReason?: string }
const file = async () => { try { return await Bun.file(`${world.daemon.home}/state/agenda/notices.json`).json(); } catch { return 'no file'; } };
/** What the ferret was told so far: the lines its stand-in wrote down. */
const told = async () => {
  let n = 0;
  for await (const path of new Bun.Glob('**/projects/**/*.jsonl').scan({ cwd: world.daemon.home, absolute: true, dot: true })) n += (await Bun.file(path).text()).split('"type":"user"').length - 1;
  return n;
};
const filters = async () => await page.locator('[data-inbox-filter]').evaluateAll(all => all.map(n => (n.textContent ?? '').trim()));
const list = async () => await page.locator('[data-place-body="inbox"] li[data-ask]').evaluateAll(all => all.map(n => [n.getAttribute('data-ask'), (n.querySelector('[data-row-answer]')?.textContent ?? 'nothing to press')].join(' ')));
const tab = async (name: string) => { await page.locator(`[data-inbox-filter="${name}"]`).click(); await sleep(2_500); };

test('a full device: what counts, what only tells, and seen', async () => {
  await enter(false);
  say('notices.json at the start', await file());
  for (const [width, height] of [[390, 844], [1280, 900]] as const) {
    const tell = (...w: unknown[]) => say('NOTICE', width, ...w);
    await page.setViewportSize({ width, height });
    await page.goto(at('agenda')); await sleep(4_000);
    tell('before', await filters(), await badge());
    const before = await told();
    const waits = await notify(`The garden page is live now (${width})`, false);
    const tells = await notify(`The seed list is sorted by month (${width})`, true);
    const own = await notify(`The hedge is cut (${width})`, true);
    const money = await request('usage', `budget:garden${width}:daily:2026-12-26:h500`, 'notice', `Login garden ${width} has used half of its day`);
    const line = await request('warden', 'warden:machine-reading', 'notice', 'This computer could not be read for a while');
    const ask = await raise(item({ newTopic: width === 390 ? 'Colour of the gate plan' : 'Supper on the long table plan', title: width === 390 ? 'Colour of the gate' : 'Supper on the long table' }));
    await sleep(4_000);
    tell('raised', await placed(waits, tells, own, money, line, ask), await filters(), await badge());
    await tab('needs');
    tell('Needs you', await list());
    await pic(`n-${width}-needs`);
    await page.goto(at(''));
    const skip = page.getByRole('button', { name: 'Skip for now' });
    await skip.or(page.locator('.fy-need__title')).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
    if ((await skip.count()) > 0) { await skip.first().click(); await sleep(1_500); }
    await sleep(4_000);
    tell('FIRST PAGE', await page.locator('.fy-need').evaluateAll(all => all.map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').trim())), 'sidebar', await page.locator('[data-sbar-needs-you]').evaluateAll(all => all.map(n => (n.textContent ?? '').replace(/\s+/gu, ' ').trim())), 'menu', await badge());
    await pic(`n-${width}-home`);
    // One is opened on its own page and left: only that one is seen.
    await page.goto(at(`agenda/${TALK_FERRET}/${own}`));
    await page.locator(`[data-ask-page][data-ask="${own}"]`).waitFor({ timeout: 60_000 });
    await sleep(2_000);
    tell('open on its page, not left yet', await placed(own), 'buttons', await page.locator('[data-answer]').evaluateAll(all => all.map(n => n.textContent)));
    await pic(`n-${width}-page`);
    await page.locator('[data-ask-close]').first().click(); await sleep(3_000);
    tell('left', where(), await placed(own, tells, line));
    await page.goto(at('agenda')); await page.locator('[data-inbox-filter="updates"]').waitFor({ timeout: 60_000 }); await sleep(2_500);
    tell('a visit that never opened Updates marks nothing', await placed(tells, line));
    await tab('updates');
    tell('Updates', await list(), 'on the screen, not left yet', await placed(tells, line));
    await pic(`n-${width}-updates`);
    await tab('done'); await sleep(2_000);
    tell('left Updates', await placed(tells, line), await filters(), 'Done', await list());
    await pic(`n-${width}-done`);
    tell('file', await file());
    // The raiser says the same again, then new words.
    await request('warden', 'warden:machine-reading', 'notice', 'This computer could not be read for a while');
    tell('the same words again', await placed(line));
    const again = await request('warden', 'warden:machine-reading', 'notice', `This computer could not be read for ${width} minutes`);
    tell('new words', again === line ? 'same row' : `ANOTHER ROW ${again}`, await placed(line, again));
    await tab('needs');
    await page.locator(`[data-place-body="inbox"] [data-ask="${waits}"] [data-row-answer]`).first().click(); await sleep(3_000);
    tell('pressed Got it', await placed(waits), await filters(), await badge());
    tell('lines the ferret was told, before and after', before, await told());
    tell('sideways', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
    // Leaves with new words unseen: the next width sees them.
  }
});

test('a device that only reads and chats marks nothing', async () => {
  const tells = await notify('The pond is full again', true);
  const full = page;
  await enter(true);
  await page.goto(at('agenda')); await page.locator('[data-inbox-filter="updates"]').waitFor({ timeout: 60_000 }); await sleep(2_500);
  await tab('updates'); await sleep(1_500);
  say('LIMITED Updates', await list());
  await tab('needs'); await sleep(2_500);
  say('LIMITED left', await placed(tells), 'alerts', await page.locator('[role="alert"]').allTextContents());
  await pic('n-limited');
  await full.close().catch(() => undefined);
});
