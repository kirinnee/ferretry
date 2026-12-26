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
/** The contrast of every text colour of a ferret's message that stands on the page's own ground, at the darkest and the lightest place of the ground behind the whole chat. */
const contrast = async (): Promise<unknown> => {
  const facts = await page.evaluate(() => { const seen = new Map<string, string>(); const ctx = document.createElement('canvas').getContext('2d')!; for (const row of document.querySelectorAll('[data-transcript-kind="assistant"]')) for (const el of row.querySelectorAll('p,li,strong,h2,a,blockquote,time,span')) { if ((el.textContent ?? '').trim() === '' || el.getClientRects().length === 0 || el.closest('.h-anchor,.sr-only') !== null) continue; let up: Element | null = el, own = true, see = 1; while (up !== null && up !== row.parentElement) { const s = getComputedStyle(up); see *= Number(s.opacity); if (s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.backgroundImage !== 'none') own = false; up = up.parentElement; } if (!own || see < 0.05) continue; ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = getComputedStyle(el).color; ctx.fillRect(0, 0, 1, 1); const key = [...ctx.getImageData(0, 0, 1, 1).data].join(',') + '|' + see.toFixed(2); if (!seen.has(key)) seen.set(key, `${el.tagName} ${getComputedStyle(el).fontSize} ${(el.textContent ?? '').trim().slice(0, 20)}`); } return [...seen]; });
  const box = await page.evaluate(() => { const row = document.querySelector('[data-transcript-kind="assistant"]')!; let log: Element | null = row; while (log !== null && !/(auto|scroll)/u.test(getComputedStyle(log).overflowY)) log = log.parentElement; const l = (log ?? document.body).getBoundingClientRect(), r = row.parentElement!.getBoundingClientRect(); const x = Math.max(0, r.left), y = Math.max(0, l.top); return { x, y, width: Math.min(innerWidth, r.right) - x, height: Math.min(innerHeight, l.bottom) - y }; });
  const hide = await page.addStyleTag({ content: '[data-transcript-kind], [data-transcript-kind] * { visibility: hidden !important; transition: none !important; animation: none !important }' }); await Bun.sleep(500);
  const png = (await page.screenshot({ clip: box, scale: 'css' })).toString('base64'); if (process.env.GROUND === '1') writeFileSync(join(shots, `ground-${Date.now()}.png`), Buffer.from(png, 'base64')); await hide.evaluate(el => (el as HTMLElement).remove()); await Bun.sleep(200);
  return page.evaluate(async ([png, facts]) => { const img = new Image(); img.src = `data:image/png;base64,${png as string}`; await img.decode(); const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d')!; g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; const lum = (r: number, gg: number, b: number) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b); }; const px: [number, string][] = []; for (let i = 0; i < d.length; i += 28) px.push([lum(d[i]!, d[i + 1]!, d[i + 2]!), `${d[i]},${d[i + 1]},${d[i + 2]}`]); px.sort((a, b) => a[0] - b[0]); const lo = px[Math.floor(px.length * 0.002)]!, hi = px[Math.floor(px.length * 0.998)]!; const lines = (facts as [string, string][]).map(([key, who]) => { const [rgba, see] = key.split('|') as [string, string]; const [r, gg, b, al] = rgba.split(',').map(Number) as [number, number, number, number]; const a = (al / 255) * Number(see); const at = (ground: [number, string]) => { const [x, y, z] = ground[1].split(',').map(Number) as [number, number, number]; const t = lum(r * a + x * (1 - a), gg * a + y * (1 - a), b * a + z * (1 - a)); return (Math.max(ground[0], t) + 0.05) / (Math.min(ground[0], t) + 0.05); }; return [Math.min(at(lo), at(hi)), `dark ${at(lo).toFixed(2)} light ${at(hi).toFixed(2)} ${who}`] as const; }).sort((a, b) => a[0] - b[0]).map(one => one[1]); return { size: `${img.width}x${img.height}`, darkest: lo[1], lightest: hi[1], lines }; }, [png, facts] as const);
};
const boxes = () => page.evaluate(() => [...document.querySelectorAll('[data-fy-hypermedia]')].filter(e => e.getClientRects().length > 0).map(e => { const s = getComputedStyle(e); return [s.backgroundColor, s.borderTopWidth, s.boxShadow === 'none' ? 0 : 1, s.paddingTop, s.paddingLeft].join(' '); }).filter((one, i, all) => all.indexOf(one) === i));
let named = false;
const naming = async (): Promise<void> => { const card = page.locator('[data-name-machine]').first(); for (let i = 0; i < (named ? 4 : 40); i += 1) { if (await card.isVisible().catch(() => false)) { await page.locator('[data-name-machine-skip]').first().click({ timeout: 3_000 }).catch(() => undefined); await Bun.sleep(600); if (!(await card.isVisible().catch(() => false))) { named = true; return; } } await Bun.sleep(350); } };
const LOOKS = [['paint', 'watercolour'], ['accessible', 'contrast']] as const;
test('pictures', async () => {
  const cdp = await context.newCDPSession(page);
  for (const [style, palette] of few ? LOOKS.slice(0, 1) : LOOKS) for (const mode of few ? ['dark'] : ['dark', 'light']) for (const width of [390, 1280]) {
    const height = width === 390 ? 844 : 900; await page.setViewportSize({ width, height });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width === 390 });
    const name = `${tag}-${width}-${style}-${palette}-${mode}`; const shot = (what: string) => page.screenshot({ path: join(shots, `${name}-${what}.jpg`), type: 'jpeg', quality: 72 }).catch(e => say('noshot', String(e).slice(0, 120)));
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [APP_STORAGE.theme, JSON.stringify({ format: 1, value: { style, palette, keepPalette: true, mode, textScale: 'default' } })] as const);
    await open(''); say('home', { name, theme: await page.evaluate(() => JSON.stringify(document.documentElement.dataset)), cards: await page.locator('.fy-home-card, section.fy-hm').count() }); if (palette === 'watercolour') await shot('home');
    await open(`/ferrets/${TALK_FERRET}/chat`); await page.getByText('Shall I book it?').first().waitFor({ timeout: 25_000 }).catch(async () => { say('nochat', { name, url: page.url().slice(-60), text: (await page.evaluate(() => document.body.innerText)).replace(/\s+/gu, ' ').slice(0, 400), errors: errors.slice(-4) }); await shot('nochat'); }); await naming(); await Bun.sleep(500);
    say('boxes', { name, boxes: await boxes(), kinds: await page.evaluate(() => [...document.querySelectorAll('[data-transcript-kind]')].map(e => e.getAttribute('data-transcript-kind')).join(',')), side: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1) });
    say('contrast', { name, least: await contrast().catch(e => String(e).slice(0, 200)) });
    await page.getByText('Shall I book it?').first().scrollIntoViewIfNeeded(); await Bun.sleep(400); await shot('chat-end');
    await page.getByText('Which train do we take?').first().scrollIntoViewIfNeeded(); await page.mouse.move(width / 2, 300); for (let i = 0; i < 6; i += 1) { await page.evaluate(() => { const row = document.querySelector('[data-transcript-kind="user"]'); let box: Element | null = row; while (box !== null && !/(auto|scroll)/u.test(getComputedStyle(box).overflowY)) box = box.parentElement; if (box !== null) { box.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })); box.scrollTop = Math.max(0, box.scrollTop - 700); } }); await Bun.sleep(250); }; await Bun.sleep(600); await shot('chat-start');
    if (palette === 'watercolour' && !few) for (const [what, path] of [['item', ids.item && `/agenda/${TALK_FERRET}/${ids.item}`], ['topic', ids.topic && `/topic/${ids.topic}?tab=plan`], ['task', ids.task && `/task/${ids.task}`], ['file', `/ferrets/${TALK_FERRET}/chat?file=trip.md`]] as const) {
      if (!path) continue; await open(path); await naming(); await Bun.sleep(500); if (what === 'item') await page.getByRole('tab', { name: 'Plan' }).first().click({ timeout: 4_000 }).catch(() => undefined); await Bun.sleep(500);
      say('page', { name, what, url: await page.evaluate(() => location.pathname.replace(/fy_daemon_[\w-]+/u, '<d>') + location.search), boxes: await boxes(), head: (await page.evaluate(() => document.body.innerText)).replace(/\s+/gu, ' ').slice(0, 160) }); await shot(what);
    }
  }
  say('errors', errors.slice(0, 8));
});
