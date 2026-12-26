/** Pictures of a ferret's message without a box, everywhere the prose is drawn. Throwaway; invented words. */
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { APP_STORAGE } from '../../src/storage/names.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
setDefaultTimeout(1_100_000);
const shots = process.env.SHOTS as string; const few = process.env.FEW === '1'; const tag = process.env.TAG ?? 'after';
mkdirSync(shots, { recursive: true });
const say = (kind: string, value: unknown): void => { const line = `${kind} ${JSON.stringify(value)}`.slice(0, 900); console.log(`PIC ${line}`); };
let world: World; let page: Page; let context: BrowserContext; const errors: string[] = []; const ids: Record<string, string> = {};
const F = '`'.repeat(3);
const LONG = ['Here is the plan for the **family trip**, in three parts.', '', '## Before we leave', '', '- Book the six beds beside the lake', '- Fill the gas bottle, see `packing/list.md`', '- Tell the neighbours', '', '| Day | Where | Hours by car |', '|---|---|---|', '| Friday | Home to the lake | 3 |', '| Saturday | Around the lake | 1 |', '| Sunday | Back home | 3 |', '', `${F}ts`, 'const beds = 6;', "console.log(`We need ${beds} beds`);", F, '', '> The weather is best in June.', '', `${F}terminal`, '$ weather lake', 'sunny, 24 degrees', F, '', 'Shall I book it?'].join('\n');
const make = async (key: string, path: string, body: unknown): Promise<string | undefined> => { const a = await (world.adminCall as (m: string, p: string, b: unknown, f: string) => Promise<{ status: number; text: string }>)("POST", path, body, TALK_FERRET); const v = a.status < 300 ? (JSON.parse(a.text) as { id?: string; task?: { id?: string } }) : undefined; const id = v?.id ?? v?.task?.id; if (id !== undefined) ids[key] = id; say('made', { key, status: a.status, id, ...(id === undefined ? { a: a.text.slice(0, 300) } : {}) }); return id; };
const base = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
const still = async (): Promise<void> => { let last = ''; for (let i = 0; i < 16; i += 1) { const now = await page.evaluate(() => `${location.href}|${document.body.innerText.length}|${document.querySelectorAll('*').length}`); if (now === last) return; last = now; await Bun.sleep(450); } };
const open = async (path: string): Promise<void> => { await page.goto(`${base()}${path}`, { timeout: 60_000 }); await still(); for (let i = 0; i < 2; i += 1) { const no = page.getByRole('button', { name: 'Not now' }).first(); if (await no.isVisible().catch(() => false)) { await no.click({ timeout: 3_000 }).catch(() => undefined); await still(); } } const later = page.getByRole('button', { name: 'Not now' }).first(); const skip = page.getByRole('button', { name: 'Skip for now' }).first(); if (await skip.isVisible().catch(() => false)) { await skip.click({ timeout: 3_000 }).catch(() => undefined); await still(); } if (await later.isVisible().catch(() => false)) { await later.click({ timeout: 3_000 }).catch(() => undefined); await still(); } };
beforeAll(async () => {
  world = await startWorld({ seed: 11, talk: true, board: false, daemonBinary: process.env.FYD as string });
  const target = await world.pairTarget(); ({ context, page } = await world.phone());
  page.on('console', one => void (one.type() === 'error' && errors.push(one.text().slice(0, 160)))); page.on('pageerror', one => void errors.push(`page: ${one.message.slice(0, 160)}`));
  await page.goto(target.url); await page.evaluate(f => void (window.location.hash = f), target.fragment); await pageSettled(page, 60_000);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]'); await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  const topic = await make('topic', '/v1/topics', { topic: { title: 'The family trip', premise: 'A trip for six people.', context: 'Made-up words.', tabs: [{ id: 'plan', title: 'Plan', type: 'summary', body: LONG }] } });
  await make('item', '/v1/agendas', { item: { title: 'Pick the month', ...(topic === undefined ? {} : { topic }), about: 'The weather decides when everybody travels.', where: 'not-needed', need: 'Pick the month, please.', tabs: [{ id: 'plan', title: 'Plan', body: LONG }], type: 'choice', options: [{ label: 'June' }, { label: 'July' }], recommended: 'June', why: 'It is dry.', after: 'I book the beds.', urgency: 1 } });
  const record0 = JSON.parse(await Bun.file(join(world.daemon.home, 'state', 'ferrets', TALK_FERRET, 'ferret.json')).text()) as { folder: string };
  Bun.spawnSync(['git', 'init', '-q', record0.folder]);
  const project = await make('project', '/v1/projects', { kind: 'existing-folder', path: record0.folder, name: 'Camping' });
  if (project !== undefined) say('board', (await world.adminCall('PUT', `/v1/board/projects/${project}/switch`, { on: true })).status);
  await make('task', '/v1/board/tasks', { kind: 'feature', title: 'Buy six beds', ask: { text: 'Please get the camping things ready.', source: 'chat' }, premise: LONG });
  const talk = world.talk; if (talk === undefined) throw new Error('no talk');
  const record = JSON.parse(await Bun.file(join(world.daemon.home, 'state', 'ferrets', TALK_FERRET, 'ferret.json')).text()) as { folder: string };
  writeFileSync(join(record.folder, 'trip.md'), `# The family trip\n\n${LONG}\n`);
  const user = (text: string): void => appendFileSync(talk.transcript.file(), `${JSON.stringify({ type: 'user', sessionId: talk.transcript.session(), uuid: crypto.randomUUID(), parentUuid: null, timestamp: new Date().toISOString(), message: { role: 'user', content: text } })}\n`);
  talk.transcript.append(['The lake is free in June.']); user('Which train do we take?');
  talk.transcript.append(['The one at 9:40. It is **direct**, and the seats are booked.']);
  user('[message · fyi from ferret mira (session mvmirab1-5e7d0b1e) — not from the owner] To reply: fy send mira "<reply>"\nThe tent is mended and dry. It has a new label on its bag.');
  talk.transcript.append(['Good, then the tent is done.', LONG]);
  await Bun.sleep(2500);
  let rows = { status: 0, text: '' }; for (let i = 0; i < 30 && !rows.text.includes('Shall I book it?'); i += 1) { await Bun.sleep(1000); rows = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`); } say('rows', { status: rows.status, bytes: rows.text.length, has: rows.text.includes('Shall I book it?'), start: rows.text.slice(0, 200) });
});
afterAll(async () => { await world?.stop(); });

const card = () => page.locator('[data-name-machine]');
const cards = async () => (await card().count()) > 0 && (await card().first().isVisible());
const shot = async (what: string): Promise<void> => { await page.evaluate(() => { const f = document.querySelector<HTMLInputElement>('#name-machine-field'); if (f !== null) f.value = 'lake-house-pc'; for (const e of document.querySelectorAll('*')) for (const n of e.childNodes) if (n.nodeType === 3 && /ip-\d+-\d+-\d+-\d+/u.test(n.textContent ?? '')) n.textContent = (n.textContent ?? '').replace(/ip-\d+-\d+-\d+-\d+/gu, 'lake-house-pc'); }); await page.screenshot({ path: join(shots, `${tag}-${what}.jpg`), type: 'jpeg', quality: 72 }); };
const size = async (width: number): Promise<void> => { await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await still(); await Bun.sleep(600); };
const go = async (path: string): Promise<void> => { await page.evaluate(p => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, new URL(base() + path).pathname); await still(); await Bun.sleep(900); };
test('the naming card', async () => {
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [APP_STORAGE.theme, JSON.stringify({ format: 1, value: { style: 'paint', palette: 'watercolour', keepPalette: true, mode: 'dark', textScale: 'default' } })] as const);
  await page.goto(`${base()}/ferrets/${TALK_FERRET}/chat`, { timeout: 60_000 }); await page.getByText('Shall I book it?').first().waitFor({ timeout: 40_000 }).catch(() => say('nochat', page.url().slice(-40)));

  const focus = () => page.evaluate(() => { const e = document.activeElement; return e === null ? 'none' : `${e.tagName}#${e.id}.${e.className}`.slice(0, 80); });
  const facts = async () => ({ card: await cards(), overlay: await page.locator('[data-overlay-screen]').count(), focus: await focus(), side: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1) });
  const again = () => page.evaluate(() => { let n = 0; for (let i = 0; i < localStorage.length; i += 1) { const k = localStorage.key(i)!; const raw = localStorage.getItem(k) ?? ''; if (!raw.includes('"deviceId"') || !raw.includes('"daemons"')) continue; const v = JSON.parse(raw); const list = v.daemons ?? v.value?.daemons; if (!Array.isArray(list)) continue; for (const one of list) { one.askName = true; n += 1; } localStorage.setItem(k, JSON.stringify(v)); } return n; });
  await size(390); await go(''); say('skip', await page.getByRole('button', { name: 'Skip for now' }).first().click({ timeout: 8_000 }).then(() => 'pressed', e => String(e).slice(0, 200))); await Bun.sleep(1200); say('home', await facts());
  for (const width of [390, 1280]) {
    say('offer waits again', await again());
    await page.goto(`${base()}/agenda/${TALK_FERRET}/${ids.item}`, { timeout: 60_000 }); await size(width); await page.locator('[data-overlay-screen]').first().waitFor({ timeout: 20_000 }).catch(() => undefined); await Bun.sleep(2500);
    say('item opened cold', { width, ...(await facts()) }); await shot(`${width}-item-cold`);
    say('close', await page.locator('[data-overlay-close]').first().click({ timeout: 8_000 }).then(() => 'pressed', e => String(e).replace(/\s+/gu, ' ').slice(0, 300))); await still(); await Bun.sleep(1500);
    say('closed, on Home', { width, ...(await facts()), at: await page.evaluate(() => location.pathname.split('/').length) }); await shot(`${width}-home-after-close`);
  }
  say('errors', errors.slice(0, 8));
});
