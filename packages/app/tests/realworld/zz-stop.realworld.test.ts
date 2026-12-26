/** THROWAWAY: who reads aloud while an item lies over its chat. Made-up words only. */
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
/** Why a chat cannot be read, said once at the start. */
const rowsSaid = async () => {
  const file = world.talk?.transcript.file() ?? '';
  world.talk?.transcript.append(['The garden gate is open.']);
  for (let i = 0; i < 12; i += 1) {
    const got = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`);
    if (got.text.includes('garden gate') || i === 11) { say('ROWS', i, got.status, got.text.slice(0, 260)); break; }
    await sleep(1_000);
  }
  const ls = Bun.spawnSync(['sh', '-c', 'ls -la "$1"; head -c 700 "$2"; echo; cat "$3"', 'sh', file.slice(0, file.lastIndexOf('/')), file, file.replace(/projects\/.*$/u, 'conversation.json')]);
  say('ROWS files', ls.stdout.toString().slice(0, 1_300));
};

const chat = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`;
const over = async () => (await page.locator('[data-overlay-screen]').count()) > 0;
const pic = async (name: string) => { await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 }); };
type Spoken = { at: number; what: string; text: string };
const spoken = async (): Promise<Spoken[]> => await page.evaluate(() => (window as unknown as { zzSpoken?: Spoken[] }).zzSpoken ?? []);
/** The browser's own voice, played by nobody: each sentence takes 6 seconds and is written down, and so is each stop. */
const voice = () => {
  const log: { at: number; what: string; text: string }[] = [];
  (window as unknown as { zzSpoken: typeof log }).zzSpoken = log;
  const note = (what: string, text: string) => log.push({ at: Math.round(performance.now()), what, text });
  let queue: { u: SpeechSynthesisUtterance; timer?: ReturnType<typeof setTimeout> }[] = [];
  const next = () => {
    const now = queue[0];
    if (now === undefined || now.timer !== undefined) return;
    note('speaks', now.u.text.slice(0, 80));
    now.u.onstart?.(new Event('start') as SpeechSynthesisEvent); now.u.dispatchEvent(new Event('start'));
    now.timer = setTimeout(() => { queue.shift(); note('done', now.u.text.slice(0, 40)); now.u.onend?.(new Event('end') as SpeechSynthesisEvent); now.u.dispatchEvent(new Event('end')); next(); }, 6_000);
  };
  const fake = {
    speak(u: SpeechSynthesisUtterance) { queue.push({ u }); next(); },
    cancel() { if (queue.length > 0) note('stopped', queue[0]?.u.text.slice(0, 40) ?? ''); for (const each of queue) clearTimeout(each.timer); queue = []; },
    pause() {}, resume() {},
    getVoices: () => [{ name: 'Garden voice', lang: 'en-US', voiceURI: 'garden', localService: true, default: true }],
    get speaking() { return queue.length > 0; }, get pending() { return queue.length > 1; }, get paused() { return false; },
    addEventListener() {}, removeEventListener() {}, onvoiceschanged: null,
  };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: fake });
  // The real utterance takes only the browser's own voice objects, so it is a stand-in too.
  class Words extends EventTarget {
    text: string; voice: unknown = null; lang = ''; rate = 1; pitch = 1; volume = 1;
    onstart: unknown = null; onend: unknown = null; onerror: unknown = null; onboundary: unknown = null; onpause: unknown = null; onresume: unknown = null; onmark: unknown = null;
    constructor(text = '') { super(); this.text = text; }
  }
  Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: Words });
};


/** Every Stop of the one reading: where it is, whether a finger reaches it, what it lies over. */
const stopsNow = async () => await page.locator('[data-auto-read] button').evaluateAll(all => all.map(b => {
  const r = b.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const screen = b.closest('[data-overlay-screen]');
  const others = [...(screen ?? document.body).querySelectorAll('button, [contenteditable="true"], a')].filter(n => n !== b && !b.contains(n) && !n.contains(b));
  const over = others.map(n => ({ n, q: n.getBoundingClientRect() })).filter(({ n, q }) => q.width > 0 && getComputedStyle(n).visibility !== 'hidden' && q.left < r.right - 1 && q.right > r.left + 1 && q.top < r.bottom - 1 && q.bottom > r.top + 1).map(({ n, q }) => [n.getAttribute('aria-label') ?? (n.textContent ?? '').trim().slice(0, 30), Math.round(q.left), Math.round(q.top), Math.round(q.width), Math.round(q.height)]);
  return { inOverlay: screen !== null, name: b.getAttribute('aria-label') ?? b.textContent, box: [r.left, r.top, r.width, r.height].map(Math.round), whole: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, fingerHits: hit !== null && b.contains(hit), liesOver: over };
}));
test('the Stop beside the box of the item that lies over its chat', async () => {
  await context.addInitScript(voice);
  await context.addInitScript(() => { try { localStorage.setItem('fy:voice:live-settings', JSON.stringify({ format: 1, autoRead: true, readAloudButton: true })); } catch { /* no storage on this page */ } });
  const id = await raise(item({ newTopic: 'The garden door', title: 'Colour for the garden door' }));
  for (const [width, height] of [[390, 844], [1280, 900]] as const) {
    const tell = (...w: unknown[]) => say('STOP', width, ...w);
    await page.setViewportSize({ width, height });
    await page.goto(chat());
    await page.locator('button[data-agenda-line]').first().waitFor({ timeout: 90_000 });
    await sleep(3_000);
    await clean();
    await page.locator('[data-slot="main"] [contenteditable="true"]').first().click();
    await page.keyboard.type(`Tell me about the pond, ${width}`, { delay: 5 });
    await page.locator('[data-slot="main"] [data-composer-send]').first().click();
    await sleep(3_000);
    await page.locator('button[data-agenda-line]').first().click();
    await sleep(700);
    await page.locator(`[data-agenda-drawer] [data-ask="${id}"] button`).first().click();
    await page.locator(`[data-overlay-screen] [data-ask-page][data-ask="${id}"]`).waitFor({ timeout: 30_000 });
    await sleep(2_500);
    tell('before the reply, stops', await stopsNow());
    const already = (await spoken()).length;
    world.talk?.transcript.append([`The pond is clear and the frogs are back, ${width}. The water stands at the second stone and the lilies are open since Tuesday. The heron came twice and left with nothing.`]);
    const deadline = Date.now() + 20_000;
    while ((await spoken()).length === already && Date.now() < deadline) await sleep(150);
    await sleep(1_800);
    tell('over', await over(), 'spoken', (await spoken()).slice(already));
    tell('stops while it reads', await stopsNow());
    await pic(`stop-${width}-reading`);
    const mine = page.locator('[data-overlay-screen] [data-auto-read] button').first();
    if ((await mine.count()) === 0) { tell('NO STOP beside the item'); continue; }
    const before = (await spoken()).length;
    await mine.click({ timeout: 10_000 });
    await sleep(700);
    tell('after the press', (await spoken()).slice(before), 'stops', await stopsNow(), 'item still open', await over());
    await sleep(8_000);
    tell('8 seconds later', (await spoken()).slice(before), 'stops', await stopsNow());
    await pic(`stop-${width}-after`);
    const place = world.talk?.transcript.file() ?? '';
    await Bun.write(place.replace(/[^/]*$/u, 'quick'), '1');
    world.talk?.transcript.append(['Done with that.']);
    await sleep(6_000);
  }
});
