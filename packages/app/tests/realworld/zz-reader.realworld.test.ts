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

test('one reader aloud, with the item open over the chat', async () => {
  await context.addInitScript(voice);
  await context.addInitScript(() => { try { localStorage.setItem('fy:voice:live-settings', JSON.stringify({ format: 1, autoRead: true, readAloudButton: true })); } catch { /* no storage on this page */ } });
  const id = await raise(item({ newTopic: 'The garden door', title: 'Colour for the garden door' }));
  for (const [width, height] of (process.env.READER_SHORT === '1' ? [[390, 844]] : [[390, 844], [1280, 900]]) as [number, number][]) {
    await rowsSaid();
    const tell = (...w: unknown[]) => say('READER', width, ...w);
    await page.setViewportSize({ width, height });
    for (const part of ['the chat alone', 'the item over the chat, a tap in it', 'the item over the chat, a key in its box', 'the item over the chat, its X'] as const) {
      await page.goto(chat());
      await page.locator('button[data-agenda-line]').first().waitFor({ timeout: 90_000 });
      await sleep(3_000);
      await clean();
      const box = page.locator('[data-slot="main"] [contenteditable="true"]').first();
      await box.click();
      await page.keyboard.type(`Tell me about the pond, ${width}, ${part}`, { delay: 5 });
      await page.locator('[data-slot="main"] [data-composer-send]').first().click();
      await sleep(3_000);
      if (part !== 'the chat alone') {
        await page.locator('button[data-agenda-line]').first().click();
        await sleep(700);
        await page.locator(`[data-agenda-drawer] [data-ask="${id}"] button`).first().click();
        await page.locator(`[data-overlay-screen] [data-ask-page][data-ask="${id}"]`).waitFor({ timeout: 30_000 });
        await sleep(2_500);
      }
      // What the daemon and the browser say, side by side, from the reply on.
      const line: string[] = [];
      let watching = true;
      const from = Date.now();
      const watcher = (async () => {
        let state = '';
        let said = (await spoken()).length;
        while (watching) {
          const now = JSON.parse((await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/prompt`)).text) as { turnState?: string };
          if (now.turnState !== state) { state = now.turnState ?? '-'; line.push(`${Date.now() - from} turn ${state}`); }
          const all = await spoken().catch(() => []);
          for (const each of all.slice(said)) line.push(`${Date.now() - from} voice ${each.what}: ${each.text.slice(0, 40)}`);
          said = Math.max(said, all.length);
          await new Promise(done => setTimeout(done, 150));
        }
      })();
      const already = (await spoken()).length;
      const turn = async () => (await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/prompt`)).text.slice(0, 160);
      const during = await turn();
      world.talk?.transcript.append([`The pond is clear and the frogs are back, ${width}. The water stands at the second stone and the lilies are open since Tuesday.`]);
      const deadline = Date.now() + 15_000;
      while ((await spoken()).length === already && Date.now() < deadline) await sleep(200);
      await sleep(2_000);
      tell(part, 'over', await over(), 'spoken', (await spoken()).slice(already), 'state', (JSON.parse((await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`)).text) as { state?: string }).state);
      const stops = await page.locator('[data-auto-read]').evaluateAll(all => all.map(n => { const b = n.querySelector('button'); if (b === null) return 'no button'; const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { inOverlay: n.closest('[data-overlay-screen]') !== null, box: [r.left, r.top, r.width, r.height].map(Math.round), reachable: top !== null && b.contains(top) }; }));
      tell(part, 'turn while it works', during, 'after', await turn());
      tell(part, 'stop buttons', stops);
      if (part === 'the chat alone') {
        tell('WHY', await page.evaluate(() => ({
          log: Array.isArray((window as unknown as { zzSpoken?: unknown }).zzSpoken), voices: window.speechSynthesis.getVoices().length, utterance: typeof SpeechSynthesisUtterance,
          setting: localStorage.getItem('fy:voice:live-settings'), visible: document.visibilityState, focus: document.hasFocus(),
          rows: [...document.querySelectorAll('[data-slot="main"] .fy-message')].map(n => (n.textContent ?? '').slice(0, 60)).slice(-4),
          buttons: [...document.querySelectorAll('button')].map(n => n.getAttribute('aria-label') ?? n.textContent ?? '').filter(w => /aloud|read|voice/iu.test(w)).slice(0, 12),
        })));
        const aloud = page.getByRole('button', { name: /read aloud/iu }).last();
        if ((await aloud.count()) > 0) { await aloud.click(); await sleep(1_500); tell('WHY after a press on Read aloud', await spoken()); await aloud.click().catch(() => undefined); await sleep(500); }
      }
      await pic(`reader-${width}-${part === 'the chat alone' ? 'chat' : part.endsWith('box') ? 'key' : part.endsWith('X') ? 'x' : 'tap'}`);
      const before = (await spoken()).length;
      if (part.endsWith('a tap in it')) await page.locator('[data-overlay-screen] [data-ask-page] h1, [data-overlay-screen] [data-ask-page] h2, [data-overlay-screen] [data-ask-page] p').first().click();
      else if (part.endsWith('its box')) { await page.locator('[data-overlay-screen] [contenteditable="true"]').first().focus(); await page.keyboard.type('a'); }
      else if (part.endsWith('its X')) await page.locator('[data-overlay-screen] [data-ask-close]').first().click();
      else await page.locator('[data-slot="main"] .fy-transcript').first().click({ position: { x: 20, y: 60 } });
      await sleep(600);
      tell(part, 'after the tap or key', (await spoken()).slice(before));
      await sleep(8_000);
      tell(part, 'later', (await spoken()).slice(before));
      if (part.endsWith('its X')) {
        // The item is closed: the next reply is heard once, from the chat.
        tell(part, 'over after the X', await over());
        await Bun.write((world.talk?.transcript.file() ?? '').replace(/[^/]*$/u, 'quick'), '1');
        const count = (await spoken()).length;
        await box.click();
        await page.keyboard.type(`And the garden door, ${width}`, { delay: 5 });
        await page.locator('[data-slot="main"] [data-composer-send]').first().click();
        await sleep(3_000);
        world.talk?.transcript.append([`The garden door is painted, ${width}. It dries until the evening.`]);
        const until = Date.now() + 15_000;
        while ((await spoken()).length === count && Date.now() < until) await sleep(200);
        await sleep(2_000);
        tell(part, 'NEXT REPLY', (await spoken()).slice(count));
      }
      watching = false;
      await watcher;
      tell(part, 'TIMELINE', line);
      // From here on the attention check is answered at once; and every part starts when no turn runs.
      const place = world.talk?.transcript.file() ?? '';
      await Bun.write(place.replace(/[^/]*$/u, 'quick'), '1');
      world.talk?.transcript.append(['Done with that.']);
      await sleep(6_000);
      if (process.env.READER_SHORT === '1') { const file = world.talk?.transcript.file() ?? ''; for (const line of (await Bun.file(file.replace(/[^/]*$/u, 'fake.log')).text()).split('\n').slice(-14)) tell('LOG', line); }
    }
  }
});
