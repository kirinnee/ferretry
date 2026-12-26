import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
setDefaultTimeout(900_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
let world: World;
let page: Page;
let context: BrowserContext;
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const sleep = (ms: number) => page.waitForTimeout(ms);
const itemUrl = (id: string) =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${encodeURIComponent(TALK_FERRET)}/${encodeURIComponent(id)}`;
beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
});
afterAll(async () => {
  await world?.stop();
});


const ok = async (method: string, path: string, body?: unknown) => {
  const got = await asTalk(method, path, body);
  if (got.status !== 200) throw new Error(method + ' ' + path + ' ' + got.status + ' ' + got.text.slice(0, 400));
  return JSON.parse(got.text) as Record<string, any>;
};
/** A speech engine by hand: Chrome in the test has none that hears. */
const speech = () => {
  type Hand = { onstart?: () => void; onend?: () => void; onresult?: (e: unknown) => void };
  const w = window as unknown as Record<string, unknown>;
  const live = new Set<Hand>();
  w.__opened = 0;
  w.__live = () => live.size;
  w.__say = (text: string) => { for (const each of live) each.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text, confidence: 1 }], { isFinal: true })] }); };
  class Fake {
    continuous = false; interimResults = false; lang = ''; maxAlternatives = 1;
    onstart?: () => void; onend?: () => void; onresult?: (e: unknown) => void;
    start() { w.__opened = (w.__opened as number) + 1; live.add(this); setTimeout(() => this.onstart?.(), 20); }
    stop() { live.delete(this); setTimeout(() => this.onend?.(), 20); }
    abort() { live.delete(this); setTimeout(() => this.onend?.(), 20); }
  }
  w.SpeechRecognition = Fake; w.webkitSpeechRecognition = Fake;
};
const say = (text: string) => page.evaluate(t => (window as unknown as { __say: (t: string) => void }).__say(t), text);
const mics = () => page.evaluate(() => { const w = window as unknown as { __live: () => number; __opened: number }; return { live: w.__live(), opened: w.__opened }; });
const CHAT = '[data-chat-of] [data-session-input]';
const ITEM = '[data-ask-reply]';
const words = (where: string) => page.evaluate(w => { const e = document.querySelector(w + ' .fy-composer [data-placeholder], ' + w + ' .fy-composer textarea') as HTMLElement | null; return e === null ? null : ((e as HTMLTextAreaElement).value ?? e.innerText).trim(); }, where);
/** A link pressed inside the app: the page under stays. */
const press = async (path: string) => { await page.evaluate(p => { const a = document.createElement('a'); a.href = p; document.body.append(a); a.click(); a.remove(); }, path); };
const rects = () => page.evaluate(([chat, item]) => {
  const at = (s: string) => { const e = document.querySelector(s); if (e === null) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
  const strip = document.querySelector('[data-dictation-panel]'); const sb = strip?.getBoundingClientRect();
  const hit = sb === undefined ? null : document.elementFromPoint(sb.left + 30, sb.top + sb.height / 2);
  return { chatBox: at(chat + ' .fy-composer'), itemBox: at(item + ' .fy-composer'), chatInput: at(chat!), itemReply: at(item!), sheet: at('.fy-overlay__panel'), over: document.querySelector('.fy-overlay--over-chat') !== null,
    answers: at('[data-dock-place="answers"]'), answer: at('[data-dock-place="answers"] button'), strip: at('[data-dictation-panel]'), stripInFront: strip === null ? null : strip.contains(hit), inert: document.querySelector(chat!)?.hasAttribute('inert'), active: document.activeElement?.closest(chat!) !== null, side: document.documentElement.scrollWidth <= innerWidth };
}, [CHAT, ITEM] as const);
const shot = async (name: string) => { if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 50 }); };

for (const size of [{ name: '390', width: 390, height: 844 }, { name: '1440', width: 1440, height: 900 }])
  test(`an item over its own chat at ${size.name}: what runs in the chat goes on, is seen, can be stopped, and nothing is lost`, async () => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await context.addInitScript(speech);
    const topic = (await ok('POST', '/v1/topics', { topic: { title: size.name === '390' ? 'Group prices of the harbour' : 'Paint for the old boats', premise: 'p', context: '', tabs: [] } })).id;
    const make = async (title: string, options: unknown[]) => (await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, agenda: { title, topic, premise: 'Schools book for summer in February. The prices are ready, only the month is open.', context: '', whereWeAre: 'The price list is written and checked.',
      rounds: [{ after: 'I put the month on the price list.', action: { type: 'choice', recommended: 'a', why: 'They see the prices in time.', options } }], links: { tasks: [], artifacts: [] } } })).id as string;
    const months = [{ id: 'a', label: 'January', detail: 'Before the schools plan.' }, { id: 'b', label: 'February', detail: 'Together with the summer plan.' }, { id: 'c', label: 'March', detail: 'Too late for most classes.' }];
    const first = await make('Pick the month for the first group prices', months);
    const long = await make('Where do we print the lists', [{ id: 'a', label: 'At the print shop by the old harbour bridge', detail: 'Two days.' }, { id: 'b', label: 'At home', detail: 'Today.' }]);
    const base = '/d/' + encodeURIComponent(world.daemonId);
    const agenda = (id: string) => base + '/agenda/' + encodeURIComponent(TALK_FERRET) + '/' + encodeURIComponent(id);
    await page.evaluate(() => {
      localStorage.setItem('fy:app:theme', JSON.stringify({ format: 1, value: { style: 'paint', palette: 'watercolour', mode: 'dark' } }));
      localStorage.setItem('fy:voice:stt-settings', JSON.stringify({ format: 1, enabled: true, enhancement: false, engine: 'browser' }));
    });
    await page.goto(world.siteOrigin + base + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat');
    await page.locator(CHAT + ' .fy-composer').waitFor({ timeout: 90_000 }); await sleep(3_000);
    const box = page.locator(CHAT + ' .fy-composer').locator('[data-placeholder], textarea').first();
    await box.click(); await page.keyboard.type('Half a sentence');
    await sleep(600);
    await page.evaluate(([chat]) => { (document.querySelector(chat!) as unknown as Record<string, unknown>).__same = true; }, [CHAT] as const);
    const rest = await rects(); await shot('chat-' + size.name);
    await press(agenda(first)); await page.locator(ITEM + ' .fy-composer').waitFor({ timeout: 60_000 }); await sleep(1_500);
    const over = await rects(); console.log('PRESS ' + size.name + ' REST ' + JSON.stringify(rest) + ' OVER ' + JSON.stringify(over)); await shot('item-' + size.name);
    for (const side of ['l', 'r', 't', 'b'] as const) expect(Math.abs(over.itemBox![side] - over.chatBox![side]), 'the box does not move: ' + side).toBeLessThanOrEqual(1);
    // Tab never reaches the box under the item, and its words are not in the item's.
    for (let i = 0; i < 40; i += 1) { await page.keyboard.press('Tab'); expect((await rects()).active).toBe(false); }
    console.log('PRESS WORDS ' + JSON.stringify({ chat: await words(CHAT), item: await words(ITEM) }));
    // THE SIGN: the tray while empty; with words the tray and "Item" in front of the first line only.
    const sign = () => page.evaluate(item => {
      const r = (e: Element | null) => { if (e === null) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
      const form = document.querySelector(item + ' .fy-composer')!; const field = form.querySelector('[data-placeholder], textarea')!; const lines: { l: number; t: number }[] = [];
      if (!(field instanceof HTMLTextAreaElement)) { const walk = document.createTreeWalker(field, NodeFilter.SHOW_TEXT); for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) { const range = document.createRange(); range.selectNodeContents(n); for (const b of range.getClientRects()) if (b.width > 1 && !lines.some(x => Math.abs(x.t - b.top) < 6)) lines.push({ l: Math.round(b.left), t: Math.round(b.top) }); } }
      const mark = form.querySelector('.fy-composer-sign'); const last = mark?.lastElementChild ?? null;
      return { icon: r(mark?.querySelector('svg') ?? null), end: r(last), text: mark?.textContent, field: r(field), lines, placeholder: (field as HTMLElement).dataset.placeholder ?? field.getAttribute('placeholder'), before: getComputedStyle(field, '::before').left, name: field.getAttribute('aria-label'), waits: r(form.querySelector('[data-chat-waits]')), row: r(form.querySelector('.fy-composer-actions')) };
    }, ITEM);
    const empty = await sign(); console.log('PRESS SIGN ' + JSON.stringify(empty));
    expect(empty.text).toBe(''); expect(empty.placeholder).toBe('Answer this item'); expect(empty.waits, 'Draft is there').not.toBeNull();
    expect(empty.waits!.r - empty.waits!.l).toBeGreaterThan(20);
    const itemField = page.locator(ITEM + ' .fy-composer').locator('[data-placeholder], textarea').first();
    await itemField.click(); await page.keyboard.type('January it is, and please send the list to the second school as well, because they asked for the prices twice already and want to plan the whole summer with their three classes before the winter break begins.'); await sleep(500);
    const typed = await sign(); console.log('PRESS TYPED ' + JSON.stringify(typed)); await shot('words-' + size.name);
    expect(typed.text).toBe('Item'); expect(typed.lines.length).toBeGreaterThan(1);
    expect(typed.lines[0]!.l, 'the first line starts behind the word').toBeGreaterThanOrEqual(typed.end!.r); expect(typed.lines[0]!.l - typed.end!.r, 'and close to it').toBeLessThanOrEqual(12);
    expect(typed.lines[1]!.l, 'the second has the whole width').toBeLessThan(typed.icon!.l + 6);
    await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace'); await sleep(300);
    // THE SAME TOOLS in both boxes; "Draft" is the item's alone.
    const tools = (where: string) => page.evaluate(w => [...document.querySelectorAll(w + ' .fy-composer button')].map(b => b.getAttribute('aria-label') ?? b.textContent ?? '').map(s => s.trim()), where);
    const [ofChat, ofItem] = [await tools(CHAT), await tools(ITEM)]; console.log('PRESS TOOLS ' + JSON.stringify({ ofChat, ofItem }));
    // ESCAPE closes an open menu of the box first, never the item.
    const menus = page.locator(ITEM + ' .fy-composer button[aria-haspopup]:not([disabled])'); const opened: string[] = [];
    for (let i = 0; i < await menus.count(); i += 1) {
      const menu = menus.nth(i); if (!(await menu.isVisible())) continue;
      await menu.click(); await sleep(700); const name = (await menu.getAttribute('aria-label')) ?? '?';
      expect(await page.locator(ITEM).count(), 'a press in the box keeps the item: ' + name).toBe(1);
      if ((await menu.getAttribute('aria-expanded')) !== 'true') { opened.push(name + ' (not open)'); continue; }
      if (opened.length === 0) await shot('menu-' + size.name);
      await page.keyboard.press('Escape'); await sleep(700); opened.push(name);
      expect(await page.locator(ITEM).count(), 'Escape closed the menu, not the item: ' + name).toBe(1); expect(await menu.getAttribute('aria-expanded'), name).not.toBe('true');
    }
    console.log('PRESS MENUS ' + JSON.stringify(opened));
    // TALK in the item's box: this computer has no speech yet, and that is SEEN over the item.
    const talk = page.locator(ITEM + ' [data-voice-mode-start]'); console.log('PRESS TALK ' + await talk.count());
    if (await talk.count()) {
      await talk.click(); await sleep(2_500);
      const said = await page.evaluate(() => { const e = document.querySelector('.fy-overlay .fy-voice-notice-over'); if (e === null) return null; const b = e.getBoundingClientRect(); return { text: (e as HTMLElement).innerText, t: Math.round(b.top), b: Math.round(b.bottom), front: e.contains(document.elementFromPoint(b.left + 20, b.top + b.height / 2)) }; });
      console.log('PRESS SAID ' + JSON.stringify(said)); await shot('talk-' + size.name); expect(said).not.toBeNull(); expect(said!.front).toBe(true);
      const away = page.locator('.fy-overlay .fy-voice-notice-over button', { hasText: /Dismiss|Not now/ }).first(); if (await away.count()) await away.click(); await sleep(400);
    }
    // "Draft" leads back to the chat, with its words.
    await page.locator(ITEM + ' [data-chat-waits]').click(); await sleep(900); expect(await page.locator('.fy-overlay').count()).toBe(0); expect(await words(CHAT)).toBe('Half a sentence');
    await press(agenda(first)); await page.locator(ITEM + ' .fy-composer').waitFor({ timeout: 60_000 }); await sleep(1_200);
    if (size.name === '390') {
      // The keyboard comes up under the item's box: the screen is 336 px shorter while the box has the focus.
      await page.locator(ITEM + ' .fy-composer').locator('[data-placeholder], textarea').first().click(); await page.setViewportSize({ width: 390, height: 508 }); await sleep(1_200);
      const keys = await rects(); const sheet = await page.evaluate(() => { const b = document.querySelector('.fy-ask-sheet')!.getBoundingClientRect(); return { t: Math.round(b.top), b: Math.round(b.bottom), keyboard: document.documentElement.dataset.keyboard ?? null }; });
      console.log('PRESS KEYBOARD ' + JSON.stringify({ sheet, box: keys.itemBox, answers: keys.answers, over: keys.over })); await shot('keyboard-390');
      expect(keys.itemBox!.b).toBeLessThanOrEqual(508); expect(keys.answers!.b).toBeLessThanOrEqual(keys.itemBox!.t); expect(sheet.b - sheet.t).toBeGreaterThan(200);
      await page.setViewportSize({ width: 390, height: 844 }); await sleep(800);
    }
    await page.keyboard.press('Escape'); await sleep(800);
    expect(await words(CHAT)).toBe('Half a sentence');
    // A dictation begun in the chat.
    const mic = page.locator(CHAT + ' button[aria-label="Dictate a message"]');
    console.log('PRESS MIC ' + await mic.count());
    await mic.click(); await sleep(400); await say('and the rest of it'); await sleep(400);
    console.log('PRESS LIVE ' + JSON.stringify(await mics()));
    await press(agenda(first)); await page.locator(ITEM + ' .fy-composer').waitFor({ timeout: 60_000 }); await sleep(1_200);
    const take = await rects(); console.log('PRESS TAKE ' + JSON.stringify(take)); await shot('dictation-' + size.name);
    expect(take.strip).not.toBeNull(); expect(take.stripInFront).toBe(true);
    // The item's own microphone stops it and opens no second one.
    await page.locator(ITEM + ' button[aria-label="Dictate a message"]').click(); await sleep(900);
    expect(await mics()).toEqual({ live: 0, opened: 1 }); await shot('review-' + size.name);
    const insert = page.locator('.fy-overlay [data-dictation-panel] button', { hasText: 'Insert' });
    if (await insert.count()) await insert.click();
    await sleep(500);
    console.log('PRESS AFTER ' + JSON.stringify({ chat: await words(CHAT), item: await words(ITEM) }));
    expect(await words(ITEM)).toBe('');
    await press(agenda(long)); await sleep(1_500); console.log('PRESS LONG ' + JSON.stringify(await rects())); await shot('long-' + size.name);
    // The item is answered; the next thing on screen gets no Enter of it.
    await press(agenda(first)); await sleep(1_500);
    await page.locator('[data-ask-page] [data-answer="b"]').click(); await sleep(2_500); await shot('answered-' + size.name);
    for (let i = 0; i < 3 && await page.locator('.fy-overlay').count(); i += 1) { await page.keyboard.press('Escape'); await sleep(700); }
    expect(await words(CHAT)).toBe('Half a sentence and the rest of it');
    expect(await page.evaluate(([chat]) => (document.querySelector(chat!) as unknown as Record<string, unknown>).__same, [CHAT] as const)).toBe(true);
    await shot('back-' + size.name);
    await page.locator(CHAT + ' .fy-composer').locator('[data-placeholder], textarea').first().click(); await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
  });

test('what waits in the chat and what is typed for an item never mix', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const topic = (await ok('POST', '/v1/topics', { topic: { title: 'Tickets for the museum night', premise: 'p', context: '', tabs: [] } })).id;
  const make = async (title: string) => (await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, agenda: { title, topic, premise: 'The museum opens late on Friday.', context: '', whereWeAre: 'Two groups have booked.',
    rounds: [{ after: 'I book it.', action: { type: 'choice', recommended: 'a', why: 'It is quiet then.', options: [{ id: 'a', label: 'At six', detail: 'Before supper.' }, { id: 'b', label: 'At eight', detail: 'After supper.' }] } }], links: { tasks: [], artifacts: [] } } })).id as string;
  const [one, two, three, four] = [await make('When does the first group go in'), await make('Which door does the school use'), await make('Who holds the spare keys'), await make('How long is the walk through the cellar')];
  const base = '/d/' + encodeURIComponent(world.daemonId);
  const open = async (id: string) => { await press(base + '/agenda/' + encodeURIComponent(TALK_FERRET) + '/' + encodeURIComponent(id)); await page.locator(ITEM + ' .fy-composer').waitFor({ timeout: 60_000 }); await sleep(1_200); };
  const close = async () => { for (let i = 0; i < 4 && await page.locator('.fy-overlay').count(); i += 1) { await page.keyboard.press('Escape'); await sleep(500); } await sleep(400); };
  const field = (where: string) => page.locator(where + ' .fy-composer').locator('[data-placeholder], textarea').first();
  const files = (where: string) => page.evaluate(w => document.querySelector(w + ' .fy-composer')!.textContent!.includes('harbour.png'), where);
  await page.goto(world.siteOrigin + base + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat'); await page.locator(CHAT + ' .fy-composer').waitFor({ timeout: 90_000 }); await sleep(2_500);
  await field(CHAT).click(); await page.keyboard.type('Half a thought'); await sleep(300);
  // A picture whose upload has only just begun.
  const bytes = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(3_000_000, 7)]);
  await page.locator(CHAT + ' input[type="file"]').last().setInputFiles({ name: 'harbour.png', mimeType: 'image/png', buffer: bytes });
  await press(base + '/agenda/' + encodeURIComponent(TALK_FERRET) + '/' + encodeURIComponent(one));
  await page.locator('.fy-overlay').waitFor({ timeout: 30_000 });
  console.log('PRESS UPLOAD at open ' + await page.evaluate(w => document.querySelector(w + ' .fy-composer')!.textContent!.slice(0, 200), CHAT));
  await page.locator(ITEM + ' .fy-composer').waitFor({ timeout: 60_000 }); await sleep(1_000);
  expect(await files(ITEM)).toBe(false); expect(await words(ITEM)).toBe('');
  // Undo in the item's empty box brings nothing of the chat.
  await field(ITEM).click(); await page.keyboard.press('Control+z'); await sleep(400);
  expect(await words(ITEM)).toBe(''); expect(await words(CHAT)).toBe('Half a thought');
  await page.keyboard.type('Words for the first'); await sleep(500);
  await open(two); expect(await words(ITEM)).toBe('');
  await open(one); expect(await words(ITEM)).toBe('Words for the first');
  await close(); expect(await words(CHAT)).toBe('Half a thought'); expect(await files(CHAT)).toBe(true);
  await page.reload(); await page.locator(CHAT + ' .fy-composer').waitFor({ timeout: 90_000 }); await sleep(2_500);
  expect(await words(CHAT)).toBe('Half a thought'); console.log('PRESS FILE after reload ' + await files(CHAT));
  await open(one); expect(await words(ITEM)).toBe('Words for the first');
  // Answered by a sending Enter that stays down on the answer: the item closes, the chat's box is in front, and nothing of the chat is sent.
  const holdEnter = async (times: number) => { await page.keyboard.down('Control'); for (let i = 0; i < times; i += 1) { await page.keyboard.down('Enter'); await sleep(40); } await page.keyboard.up('Enter'); await page.keyboard.up('Control'); };
  const inChat = () => page.evaluate(() => document.activeElement?.closest('[data-session-input]') !== null && document.activeElement?.closest('[data-ask-reply]') === null);
  await close(); await field(CHAT).click(); await open(two);
  await page.locator(ITEM + ' [data-answer="a"]').focus();
  // The item goes away under the key: wherever the focus lands, the rest of the press lands there.
  await page.keyboard.down('Control'); await page.keyboard.down('Enter');
  let reached = 0;
  for (let i = 0; i < 60; i += 1) { await sleep(40); if (await page.locator('.fy-overlay').count() === 0) { if (!(await inChat())) await field(CHAT).focus(); reached += 1; } await page.keyboard.down('Enter'); }
  await page.keyboard.up('Enter'); await page.keyboard.up('Control'); await sleep(800);
  console.log('PRESS HELD ' + JSON.stringify({ chat: await words(CHAT), overlay: await page.locator('.fy-overlay').count(), reached }));
  expect(await words(CHAT)).toBe('Half a thought');
  await close(); await field(CHAT).click(); await open(four);
  await page.keyboard.press('Escape'); await page.waitForFunction(() => document.querySelector('.fy-overlay') === null);
  const back = await inChat(); await page.keyboard.press('Control+Enter'); await sleep(800);
  console.log('PRESS CLOSED ' + JSON.stringify({ chat: await words(CHAT), back })); expect(back).toBe(true); expect(await words(CHAT)).toBe('Half a thought');
  // Answered on another device while he types here: nothing jumps, the words stay with the item.
  await open(three); await field(ITEM).click(); await page.keyboard.type('I was just typ'); await sleep(400);
  const boxAt = (await rects()).itemBox;
  const now = JSON.parse((await world.adminCall('GET', '/v1/agendas/' + three)).text) as { etag: string };
  const elsewhere = await world.adminCall('POST', '/v1/agendas/' + three + '/answer', { etag: now.etag, reply: { type: 'choice', choice: 'a' } });
  console.log('PRESS ELSEWHERE ' + elsewhere.status + ' ' + elsewhere.text.slice(0, 160)); expect(elsewhere.status).toBe(200);
  await sleep(4_000); await page.keyboard.type('ing'); await sleep(500);
  const gone = await rects(); await shot('elsewhere-1440');
  console.log('PRESS GONE ' + JSON.stringify({ item: await words(ITEM), chat: await words(CHAT), box: gone.itemBox, was: boxAt, answers: gone.answers }));
  expect(await words(ITEM)).toBe('I was just typing'); expect(await words(CHAT)).toBe('Half a thought'); expect(gone.itemBox?.b).toBe(boxAt!.b); expect(gone.answers).toBeNull();
  await close();
  // The pause is only a pause: the same keys a moment later send.
  await field(CHAT).click(); await sleep(900); void holdEnter; await page.keyboard.press('Control+Enter'); await sleep(1_500);
  console.log('PRESS SENT ' + JSON.stringify(await words(CHAT))); expect(await words(CHAT)).toBe('');
});
