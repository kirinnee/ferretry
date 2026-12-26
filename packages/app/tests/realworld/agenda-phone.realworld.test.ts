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
const item = (title: string, type: string, extra: Record<string, unknown>) => ({
  newTopic: title, title, type,
  about: 'The street party is on the first Saturday of May. Forty neighbours said they will come, and the street is closed to cars from noon.',
  where: 'The tables and the lamps are ready. The band has said yes. Only the last small things are open.',
  need: 'Read this once.', tabs: 'not-needed', after: 'Nothing more.', ...extra,
});
const LONG = `The plan has three parts, and two of them are done. The baker brings the bread at ten, the band sets up at noon, and the lamps go on at dusk. Every house on the street has a note with the times, so nobody has to ask.

What is left is the rain plan. If it rains before noon, the tables move into the school hall, which is free all day and has room for sixty people. The caretaker opens the side door at nine and locks it again at ten in the evening.

| What | Who brings it | How many | When it arrives | Where it goes |
| --- | --- | --- | --- | --- |
| Tables | The school | 12 | Friday, 4 PM | Along the north side |
| Lamps | Mina | 20 | Saturday, 9 AM | Over the street |
| Bread | The bakery by the bridge | 60 | Saturday, 10 AM | The long table |

- The street is closed to cars from noon to midnight.
- The band plays from five to eight, with one break.
- Everybody takes one chair home at the end.`;
const picture = async (name: string, sizes: number[], schemes: ('light' | 'dark')[] = ['light'], css?: string) => {
  const style = css === undefined ? undefined : await page.addStyleTag({ content: css });
  for (const colorScheme of schemes)
    for (const width of sizes) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await sleep(700);
      await page.screenshot({ path: `${shots}/${name}-${width}-${colorScheme}.jpg`, type: 'jpeg', quality: 80 });
      const box = await page.locator('.fy-ask-choice, .fy-item__main').first().boundingBox().catch(() => null);
      console.log(`PRESS ${name} ${width} ${colorScheme} button ${box === null ? '-' : Math.round(box.width) + 'x' + Math.round(box.height)}`);
    }
  await style?.evaluate(node => (node as HTMLElement).remove());
  await page.emulateMedia({ colorScheme: 'light' });
};
const open = async (id: string) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(itemUrl(id));
  await page.locator(`[data-ask-page][data-ask="${id}"]`).waitFor({ timeout: 90_000 });
  await page.locator('.fy-ask-choice:not([disabled]), .fy-item__main:not([disabled]), [contenteditable="true"]').first().waitFor({ timeout: 90_000 });
  await sleep(3_000);
};
const where = async (name: string) => {
  const said = await page.evaluate(() => {
    const box = (s: string) => { const e = document.querySelector(s) as HTMLElement | null; if (e === null) return null; const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom), 'h' + Math.round(b.height), 'sh' + e.scrollHeight, 'st' + Math.round(e.scrollTop), getComputedStyle(e).overflowY]; };
    const lastAnswer = [...document.querySelectorAll('.fy-ask-choice, .fy-item__main')].at(-1)?.getBoundingClientRect();
    return { win: innerHeight, main: box('.fy-main'), deck: box('.fy-deck'), card: box('.fy-deck__card'), page: box('[data-ask-page]'), sheet: box('.fy-ask-sheet'), head: box('.fy-ask-head'), reply: box('[data-ask-reply]'), lastAnswer: lastAnswer === undefined ? null : [Math.round(lastAnswer.top), Math.round(lastAnswer.bottom)] };
  });
  console.log('PRESS ' + name + ' ' + JSON.stringify(said));
};
test('an item on a phone, moved by a finger', async () => {
  const topic = (await ok('POST', '/v1/topics', { topic: { title: 'What we do when it rains', premise: 'p', context: '', tabs: [] } })).id;
  const long = (await ok('POST', '/v1/agendas', { agenda: {
    title: 'The rain plan of the street party', topic, premise: 'The street party is on the first Saturday of May, and rain is possible.', context: '', whereWeAre: LONG,
    rounds: [{ after: 'I tell every house where to go.', action: { type: 'choice', recommended: 'hall', why: 'It is free all day.',
      options: [{ id: 'hall', label: 'Use the school hall', detail: 'Room for sixty people.' }, { id: 'wait', label: 'Move it a week', detail: 'The band is free then too.' }] } }],
    links: { tasks: [], artifacts: [] } } })).id as string;
  await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('The tents are booked', 'got-it', {}) });
  await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('Which band plays', 'choice', { need: 'Which band should play from five to eight?', after: 'I write to the band.', options: [{ label: 'The Owls' }, { label: 'Four Spoons' }], recommended: 'The Owls', why: 'They live on the street.' }) });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const pull = async (x: number, from: number, to: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] });
    for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + ((to - from) * i) / 12 }] }); await sleep(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(700);
  };
  const shot = async (name: string) => { await page.screenshot({ path: shots + '/phone-' + name + '.jpg', type: 'jpeg', quality: 80 }); };
  for (const [width, height] of [[390, 844], [360, 640]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/agenda');
    await page.locator('.fy-asks__rows [data-ask]').first().waitFor({ timeout: 60_000 });
    await sleep(2_500);
    const card = page.getByRole('button', { name: 'Not now' }).first();
    if (await card.isVisible().catch(() => false)) await card.click().catch(() => undefined);
    const first = await page.locator('.fy-asks__rows [data-ask]').first().boundingBox();
    console.log('PRESS list ' + width + ' first row at ' + Math.round(first?.y ?? -1));
    await shot('list-' + width);
    if (!(await page.locator('[data-sort-quickly]').isVisible().catch(() => false))) { await page.locator('[data-agenda-more], [data-places-more]').first().click(); await sleep(400); await shot('menu-' + width); }
    await page.locator('[data-sort-quickly], [role="menuitem"]:has-text("Sort quickly")').first().click();
    await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
    await sleep(2_500);
    for (let i = 0; i < 4 && !(await page.locator('[data-deck] h1').first().innerText()).includes('rain plan'); i++) {
      await page.locator('[data-ask-more]').first().click(); await sleep(400);
      await page.getByRole('menuitem', { name: 'Skip' }).click(); await sleep(1_500);
    }
    await where('deck ' + width + ' rest'); await shot('deck-' + width);
    await pull(width / 2, height * 0.62, height * 0.2);
    const side = async (name: string, at: string, dx: number) => {
      const box = await page.locator('[data-deck] ' + at).first().boundingBox();
      if (box === null) { console.log('PRESS ' + name + ' no box'); return; }
      const x = box.x + box.width * (dx < 0 ? 0.8 : 0.3); const y = Math.min(Math.max(box.y + box.height / 2, 80), height - 100 < box.y ? box.y + box.height / 2 : height - 100);
      const was = await page.locator('[data-deck] h1').first().innerText();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 12, y }] }); await sleep(16); }
      const ground = await page.locator('.fy-deck__pill').count();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(900);
      const slid = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('[data-deck] .table-wrap')].map(e => e.scrollLeft)));
      console.log('PRESS side ' + width + ' ' + name + ' ground ' + ground + ' table slid ' + slid + ' same item ' + (was === (await page.locator('[data-deck] h1').first().innerText())));
    };
    for (const dx of [-45, -100, -170, 45, 100, 170]) {
      const x = dx < 0 ? width * 0.85 : width * 0.2; const y = height * 0.52;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 12, y }] }); await sleep(16); }
      console.log('PRESS pill ' + width + ' ' + dx + ' ' + JSON.stringify(await page.locator('.fy-deck__pill').allInnerTexts()));
      await shot('pill' + dx + '-' + width);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }); await sleep(400);
    }
    await side('table by finger', '.table-wrap', -160);
    await side('from the head, short', '.fy-ask-head', -60);
    await side('from the message box', '[data-ask-reply] textarea, [data-deck] [data-ask-reply] [contenteditable="true"]', -160);
    await side('from the words, short', '.fy-ask-page__answers', -60);
    await side('from the words, short 2', '[data-ask-why], .fy-ask-part__text', -60);
    await where('deck ' + width + ' pulled once'); await shot('deck-pulled-' + width);
    for (let i = 0; i < 6; i++) await pull(width / 2, height * 0.62, height * 0.15);
    await where('deck ' + width + ' pulled to the end'); await shot('deck-end-' + width);
    if (process.env.LOOK_NEW === undefined && width === 390) {
      await page.addStyleTag({ content: '.fy-ask-sheet { overscroll-behavior: auto !important; }' });
      await pull(width / 2, height * 0.62, height * 0.2);
      await where('deck ' + width + ' WITHOUT contain'); 
    }
    if (width === 390) {
      // The keyboard is up: about 400 px are left. A long typed text: the box stops growing and scrolls in itself.
      await page.setViewportSize({ width: 390, height: 400 });
      const field = page.locator('[data-deck] .fy-composer :is(textarea, [contenteditable="true"])').first();
      await field.click(); await sleep(500);
      await where('keyboard empty'); await shot('keyboard-empty');
      await page.keyboard.type('One line about the tables. ', { delay: 5 }); await sleep(400);
      await where('keyboard one line');
      for (let i = 0; i < 14; i++) { await page.keyboard.type('A longer thought about the rain and who brings the lamps. ', { delay: 1 }); }
      await sleep(600);
      await where('keyboard long'); await shot('keyboard-long');
      console.log('PRESS field ' + JSON.stringify(await field.evaluate(e => ({ h: e.clientHeight, sh: e.scrollHeight, y: getComputedStyle(e).overflowY }))));
      await page.setViewportSize({ width: 390, height: 844 }); await sleep(500);
      await where('typed, keyboard away');
      for (const w of [344, 360, 390]) {
        await page.setViewportSize({ width: w, height: 400 }); await sleep(600);
        console.log('PRESS words at ' + w + ' ' + JSON.stringify(await page.evaluate(() => {
          const field = document.querySelector('[data-deck] .fy-composer :is(textarea, [contenteditable="true"])') as HTMLElement;
          const docks = [...document.querySelectorAll('[data-deck] .fy-composer-dock')].map(d => getComputedStyle(d).flexDirection + ' ' + d.querySelectorAll('button').length);
          return { field: Math.round(field.getBoundingClientRect().width), docks, box: Math.round(document.querySelector('[data-deck] [data-ask-reply]')?.getBoundingClientRect().height ?? 0), sideways: document.documentElement.scrollWidth };
        })));
        await shot('typed-' + w);
        const caret = async (when: string) => console.log('PRESS caret at ' + w + ' ' + when + ' ' + JSON.stringify(await page.evaluate(() => {
          const field = document.querySelector('[data-deck] .fy-composer :is(textarea, [contenteditable="true"])') as HTMLElement;
          const box = document.querySelector('[data-deck] [data-ask-reply]')?.getBoundingClientRect();
          const range = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0).cloneRange() : null;
          let line = range?.getClientRects()[0] ?? null;
          if (line === null && range !== null && range.startContainer.nodeType === 3 && range.startOffset > 0) { range.setStart(range.startContainer, range.startOffset - 1); line = [...range.getClientRects()].at(-1) ?? null; }
          const scroller = (() => { let e: HTMLElement | null = field; while (e !== null && e.scrollHeight <= e.clientHeight + 1) e = e.parentElement; return e; })();
          const r = scroller?.getBoundingClientRect();
          return { tag: field.tagName, active: field.contains(document.activeElement) || field === document.activeElement, line: line === null ? null : [Math.round(line.top), Math.round(line.bottom)], scroller: r === undefined ? null : [scroller!.className.slice(0, 40), Math.round(r.top), Math.round(r.bottom), Math.round(scroller!.scrollTop), scroller!.scrollHeight - scroller!.clientHeight], box: box === undefined ? null : [Math.round(box.top), Math.round(box.bottom)], window: innerHeight };
        })));
        await caret('resized only');
        await page.keyboard.type(' and one more word', { delay: 30 }); await sleep(250); await caret('typed at the end'); await shot('caret-end-' + w);
        for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowUp'); await sleep(250); await caret('nine lines up');
        await page.keyboard.type('x', { delay: 30 }); await sleep(250); await caret('typed in the middle');
        await page.keyboard.press('Control+End'); await page.keyboard.type(' z', { delay: 30 }); await sleep(250); await caret('typed at the end again');
      }
      await page.setViewportSize({ width: 390, height: 844 }); await sleep(400);
      await page.keyboard.press('Control+A'); await page.keyboard.press('Delete'); await sleep(300);
      // Paint, as on his phone.
      await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); }); await sleep(400);
      await where('empty again');
    }
    await page.goto(itemUrl(long));
    await page.locator('[data-ask-page]').waitFor({ timeout: 60_000 });
    await sleep(2_500);
    await where('item ' + width + ' rest'); await shot('item-' + width);
    for (let i = 0; i < 6; i++) await pull(width / 2, height * 0.62, height * 0.15);
    await where('item ' + width + ' end'); await shot('item-end-' + width);
  }
});
