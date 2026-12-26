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
test('who takes a sideways finger', async () => {
  await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('The tents are booked', 'got-it', {}) });
  await ok('POST', '/v1/agendas', { newItem: { reason: 'Another question.' }, item: item('Which band plays', 'choice', { need: 'Which band should play from five to eight?', after: 'I write to the band.', options: [{ label: 'The Owls' }, { label: 'Four Spoons' }], recommended: 'The Owls', why: 'They live on the street.' }) });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/agenda');
  await page.locator('.fy-asks__rows [data-ask]').first().waitFor({ timeout: 60_000 });
  await sleep(2_500);
  const card = page.getByRole('button', { name: 'Not now' }).first();
  if (await card.isVisible().catch(() => false)) await card.click().catch(() => undefined);
  await page.locator('[data-sort-quickly]').first().click();
  await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
  await sleep(2_500);
  await page.evaluate(() => {
    const w = window as unknown as { log: string[] }; w.log = [];
    for (const type of ['pointerdown', 'pointermove', 'pointercancel', 'pointerup', 'touchstart', 'touchmove', 'touchcancel', 'touchend', 'scroll', 'contextmenu', 'selectstart'])
      document.addEventListener(type, e => { const p = e as PointerEvent; w.log.push(type + (p.clientX === undefined ? '' : '@' + Math.round(p.clientX)) + (type.startsWith('pointer') ? p.pointerType : '')); }, { capture: true, passive: true });
  });
  for (const at of ['[data-ask-why]', '.fy-ask-part__text', '.fy-ask-need__label', '.fy-ask-head']) {
    const chain = await page.evaluate(s => {
      const out: string[] = [];
      let e = document.querySelector('[data-deck] ' + s) as HTMLElement | null;
      const b = e?.getBoundingClientRect();
      if (b !== undefined) e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) as HTMLElement | null;
      for (; e !== null && !e.matches('.fy-deck'); e = e.parentElement) { const c = getComputedStyle(e); out.push(e.tagName.toLowerCase() + '.' + String(e.className).split(' ').slice(0, 2).join('.') + ' ' + c.overflowX + '/' + c.overflowY + ' ' + c.touchAction + (e.hasAttribute('inert') ? ' INERT' : '')); }
      return out;
    }, at);
    console.log('PRESS chain ' + at + ' ' + chain.join(' < '));
    const box = await page.locator('[data-deck] ' + at).first().boundingBox();
    if (box === null) continue;
    const x = box.x + box.width / 2; const y = box.y + box.height / 2;
    await page.evaluate(() => { (window as unknown as { log: string[] }).log.length = 0; });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let k = 1; k <= 10; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 9 * k, y }] });
    await sleep(200);
    console.log('PRESS finger ' + at + ' ground ' + (await page.locator('.fy-deck__ground').count()) + ' ' + (await page.evaluate(() => (window as unknown as { log: string[] }).log.join(' '))));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(700);
  }
});
