/**
 * JOIN B WALK (kaiya), the rows of saturday-walk-order.md, at phone size: a person's usual things with the agenda, over a real daemon and a real Chrome.
 * Test-only and throwaway: made-up words, no model, no login, nothing leaves loopback. Findings are printed as text lines:
 *   WALK <n> | PASS|FAIL|NOTE | what | detail
 * and pictures go to FY_WALK_SHOTS (JPEG). Every step is wrapped, so one broken step never hides the next.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_WALK_SHOTS ?? '/tmp/fy-walk-shots';
let world: World;
let page: Page;
let context: BrowserContext;
const ids: Record<string, string> = {};
const consoleErrors: string[] = [];
let n = 0;

type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);

const say = (kind: 'PASS' | 'FAIL' | 'NOTE', what: string, detail = ''): void => {
  console.log(`WALK ${String(n)} | ${kind} | ${what}${detail === '' ? '' : ` | ${detail.replace(/\s+/gu, ' ').slice(0, 600)}`}`);
};
const sleep = (ms: number) => page.waitForTimeout(ms);
const shot = async (name: string): Promise<void> => {
  await page.screenshot({ path: `${shots}/${String(n).padStart(2, '0')}-${name}.jpg`, type: 'jpeg', quality: 70 });
};

/** What is wrong with the page as a person sees it, without a model: sideways scroll, raw words, an error page. */
const pageProblems = async (): Promise<string[]> => {
  const found = await page.evaluate(() => {
    const out: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > window.innerWidth + 1) out.push(`sideways scroll: page ${root.scrollWidth} wide in ${window.innerWidth}`);
    const text = document.body.innerText;
    if (/\bundefined\b|\[object |\bNaN\b|\bnull\b/u.test(text)) out.push('raw word on the page (undefined / [object / NaN / null)');
    if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u.test(text)) out.push('a raw id (uuid) is visible');
    if (/something went wrong|unexpected error/iu.test(text)) out.push('an error screen');
    for (const el of Array.from(document.querySelectorAll('button, a, [role=button]'))) {
      const box = el.getBoundingClientRect();
      if (box.width > 0 && box.height > 0 && (box.height < 24 || box.width < 24) && (el.textContent ?? '').trim() !== '')
        out.push(`small tap target ${Math.round(box.width)}x${Math.round(box.height)}: ${(el.textContent ?? '').trim().slice(0, 30)}`);
    }
    return out.slice(0, 6);
  });
  return found;
};

const step = async (name: string, body: () => Promise<void>): Promise<void> => {
  n += 1;
  try {
    await body();
  } catch (error) {
    say('FAIL', name, error instanceof Error ? error.message.split('\n')[0] : String(error));
    await shot(`FAIL-${name.replace(/[^a-z0-9]+/giu, '-').slice(0, 30)}`).catch(() => undefined);
  }
};

/** The in-process daemon starts a ferret with the process PATH: give it ONLY the rig's harness folder (the stand-in claude and git), as the rig's own wrapper does while it boots. */
const useHarnessPath = async (): Promise<string> => {
  const fsx = await import('node:fs');
  const tmp = process.env.TMPDIR ?? '/tmp';
  const dirs = fsx.readdirSync(tmp).filter(d => d.startsWith('fy-bn-harness-')).map(d => `${tmp}/${d}`);
  const dir = dirs.at(-1) ?? '';
  process.env.PATH = dir;
  return dir;
};
const raise = async (key: string, title: string, extra: Record<string, unknown>): Promise<void> => {
  const answered = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, {
    action: 'add',
    title,
    subject: title,
    why: 'Made-up words for a walk of the agenda.',
    premise: 'The family trip is almost planned.',
    context: 'Nothing else waits on it.',
    ...extra,
  });
  if (answered.status !== 200) {
    say('FAIL', `raising ${key}`, `${answered.status}: ${answered.text.slice(0, 300)}`);
    return;
  }
  const items = (JSON.parse(answered.text) as { items: { id: string; subject: string }[] }).items;
  const fresh = items.find(item => item.subject === title);
  if (fresh !== undefined) ids[key] = fresh.id;
  else say('FAIL', `raising ${key}`, 'no item came back');
};

// ─── the rows ────────────────────────────────────────────────────────────────────────────────────────────────────────
const row = (no: string, verdict: 'SEEN' | 'WRONG' | 'NOT SEEN', what: string, detail = ''): void => {
  console.log(`ROW ${no} | ${verdict} | ${what}${detail === '' ? '' : ` | ${detail.replace(/\s+/gu, ' ').slice(0, 700)}`}`);
};
/** One row, never able to hide the next: a thrown step is "NOT SEEN" with the rig's own words and a picture. */
const rowRun = async (no: string, body: () => Promise<void>): Promise<void> => {
  n += 1;
  try {
    await body();
  } catch (error) {
    row(no, 'NOT SEEN', 'the rig step failed', error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error));
    await shot(`FAIL-row-${no}`).catch(() => undefined);
  }
};

const agendaUrl = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;
const openAgenda = async (): Promise<void> => { await page.goto(agendaUrl()); await page.waitForLoadState('domcontentloaded'); await sleep(2_500); await tidy(); };
const openItem = async (words: string): Promise<void> => {
  const rowEl = page.getByText(words, { exact: false }).first();
  await rowEl.waitFor({ timeout: 15_000 });
  await rowEl.click();
  await sleep(1_500);
};
const base = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
const chatUrl = () => `${base()}/ferrets/${TALK_FERRET}/chat`;
const queueUrl = () => `${base()}/queues`;
const bodyText = async (): Promise<string> => (await page.locator('body').innerText()).replace(/\s+/gu, ' ');
const gotoPage = async (url: string, wait = 3_500): Promise<void> => {
  await page.goto(url);
  await page.waitForLoadState('domcontentloaded');
  await sleep(wait);
  await tidy();
};
const composer = () => page.locator('.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"], .fy-composer-input-layer [role="textbox"], .fy-composer textarea').first();
const sendButton = () => page.getByRole('button', { name: /^send/iu }).first();
/** A 4x4 PNG, made up here: no owner picture, nothing from a real screen. */
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFklEQVR4nGP8z8Dwn4EIwDiqkL4KAAD/PwQCSr3M4QAAAABJRU5ErkJggg==', 'base64');
const typeAndSend = async (words: string, withPicture = false): Promise<void> => {
  const box = composer();
  await box.click({ timeout: 10_000 });
  if (withPicture) await page.locator('input[type="file"][accept="image/*"][multiple]').first().setInputFiles({ name: 'tiny.png', mimeType: 'image/png', buffer: TINY_PNG });
  if (withPicture) await sleep(800);
  await page.keyboard.type(words);
  await sleep(300);
  await sendButton().click({ timeout: 8_000 });
};
const ownRowOf = (words: string) => page.locator('[data-transcript-kind="user"]', { hasText: words }).last();
const ferretRows = async (): Promise<string[]> => {
  const r = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`);
  try { return ((JSON.parse(r.text) as { rows?: { kind?: string; text?: string }[] }).rows ?? []).map(x => `${x.kind}: ${x.text ?? ''}`); } catch { return [`HTTP ${r.status}`]; }
};

const chooserText = async (): Promise<string> => {
  const opener = page.locator('[aria-haspopup], [role="combobox"], select').first();
  const found = await page.evaluate(() => Array.from(document.querySelectorAll('button, [role=combobox], select, [aria-haspopup]')).map(b => ((b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '')).trim().replace(/\s+/gu, ' ').slice(0, 36)).slice(0, 18));
  say('NOTE', 'the controls on the New ferret page', found.join(' ; '));
  if ((await opener.count()) > 0) { await opener.click({ timeout: 3_000 }).catch(() => undefined); await sleep(1_200); }
  const opts = await page.evaluate(() => Array.from(document.querySelectorAll('option, [role=option], [role=menuitem], [role=menuitemradio]')).map(o => (o.textContent ?? '').trim().replace(/\s+/gu, ' ').slice(0, 50)));
  return (await bodyText()) + ' OPTIONS: ' + opts.join(' ; ');
};

const queueDump = async (when: string): Promise<string> => {
  const q = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/queue`);
  let s = q.text.slice(0, 200);
  try { s = ((JSON.parse(q.text) as { messages?: { text?: string; state?: string; attachmentIds?: string[]; lane?: string }[] }).messages ?? []).slice(-4).map(m => `[${m.state} ${m.lane ?? ''} att=${(m.attachmentIds ?? []).length} "${(m.text ?? '').replace(/\s+/gu, ' ').slice(0, 90)}"]`).join(' '); } catch { /* keep raw */ }
  const f = (await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`)).text.match(/"state":"[a-z_]+"/u)?.[0] ?? '?';
  say('NOTE', 'queue ' + when, `ferret ${f}: ${s}`);
  return s;
};
const chatUserRows = async (): Promise<string> => (await page.evaluate(() => Array.from(document.querySelectorAll('[data-transcript-kind="user"]')).slice(-4).map(e => `{imgs=${e.querySelectorAll('img').length} ${(e as HTMLElement).innerText.replace(/\s+/gu, ' ').slice(0, 130)}}`).join(' ')));
const skipSetup = async (): Promise<void> => {
  await gotoPage(base(), 3_000);
  const skip = page.locator('[data-first-run-stepper-skip]').first();
  if ((await skip.count()) > 0) { await skip.click({ timeout: 5_000 }).catch(() => undefined); await sleep(2_000); }
  say('NOTE', 'first-run setup card after Skip for now', (await bodyText()).includes('Get this machine ready') ? 'STILL THERE' : 'gone');
};
beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false, ...(process.env.FY_WALK_FYD ? { daemonBinary: process.env.FY_WALK_FYD } : {}) });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
  const opts = (...labels: string[]) => ({ kind: 'multiple-choice', options: labels.map(label => ({ label })) });
  await raise('c1', 'Pick the picnic blanket', { why: 'The old blanket is torn.', premise: 'The picnic is on Saturday.', context: 'Only the colour is open.', howToResolve: 'Which colour?', ask: opts('Green', 'Blue') });
  await raise('c2', 'Choose the music for the walk', { why: 'The walk needs a tune.', premise: 'A small speaker is packed.', context: 'Two playlists exist.', howToResolve: 'Which playlist?', ask: opts('Calm', 'Lively') });
  await raise('c3', 'Name the garden gnome', { why: 'The gnome has no name yet.', premise: 'It stands by the gate.', context: 'Any name will do.', howToResolve: 'Give a name.', ask: { kind: 'open-question' } });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200)); });
  page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.message.slice(0, 200)}`));
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
});
afterAll(async () => { await world?.stop(); });
const tidy = async (): Promise<void> => {
  const later = page.getByRole('button', { name: 'Not now' }).first();
  if ((await later.count()) > 0) await later.click({ timeout: 3_000 }).catch(() => undefined);
  for (let round = 0; round < 3; round += 1) {
    const close = page.locator('button[aria-label^="Dismiss" i], button[aria-label^="Close" i]').first();
    if ((await close.count()) === 0 || !(await close.isVisible())) return;
    await close.click().catch(() => undefined);
    await sleep(250);
  }
};

test('JOIN B rows at 390 wide', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  const only = (process.env.WALK_ROWS ?? '').split(',').filter(Boolean);
  const want = (no: string): boolean => only.length === 0 || only.includes(no);

  // ROW 20: "Sort quickly" on the phone with ONE LONG item among short ones
  if (only.includes('20')) await rowRun('20', async () => {
    const para = (n: number) => `Paragraph ${n}: the long garden plan names every bed, every row of beans, the watering days, the order of the weeding and the name of each helper, so that a person has to scroll to reach the end of it.`;
    const longWhy = Array.from({ length: 10 }, (_, i) => para(i + 1)).join('\n\n').slice(0, 2000);
    await raise('long', 'Long item about the whole garden plan', { why: longWhy, premise: Array.from({ length: 10 }, (_, i) => para(40 + i)).join('\n\n').slice(0, 2000), context: (Array.from({ length: 8 }, (_, i) => para(60 + i)).join('\n\n').slice(0, 1700) + '\n\nTHE END OF THE LONG ITEM stands here, last.'), howToResolve: 'Which bed first?', ask: { kind: 'multiple-choice', options: [{ label: 'Beans first' }, { label: 'Peas first' }, { label: 'Herbs first' }] } });
    await raise('short1', 'Short item one', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha one' }, { label: 'Beta one' }] } });
    await raise('short2', 'Short item two', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha two' }, { label: 'Beta two' }] } });
    for (const k of ['c1', 'c2', 'c3']) if (ids[k] !== undefined) say('NOTE', `row 20 the ferret withdraws ${k}`, String((await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: ids[k] })).status));
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoPage(agendaUrl());
    await page.getByRole('button', { name: /sort quickly/iu }).first().click({ timeout: 8_000 });
    await sleep(2_500);
    await shot('row20-start');
    const probe = () => page.evaluate(() => {
      const vh = window.innerHeight;
      const all = Array.from(document.querySelectorAll('*')) as HTMLElement[];
      const scrollers = all.filter(e => e.scrollHeight > e.clientHeight + 20 && /(auto|scroll)/u.test(getComputedStyle(e).overflowY) && e.clientHeight > 100).map(e => ({ e, room: e.scrollHeight - e.clientHeight }));
      scrollers.sort((x, y) => y.room - x.room);
      const sc = scrollers[0]?.e;
      const heading = (document.querySelector('h1, h2, [role=heading]') as HTMLElement | null)?.innerText?.slice(0, 50) ?? '';
      const counter = all.find(e => e.children.length === 0 && /^\d+\/\d+$/u.test((e.textContent ?? '').trim()));
      const titleOf = counter?.parentElement?.innerText.replace(/\s+/gu, ' ').slice(0, 60) ?? heading;
      const buttons = Array.from(document.querySelectorAll('button')).filter(b => /^(beans first|peas first|herbs first|alpha one|beta one|alpha two|beta two|green|blue|calm|lively|got it)$/iu.test((b.textContent ?? '').trim())) as HTMLElement[];
      const info = buttons.map(b => { const r = b.getBoundingClientRect(); const cx = r.left + r.width / 2; const cy = Math.min(Math.max(r.top + r.height / 2, 0), vh - 1); const top = document.elementFromPoint(cx, cy); return { t: (b.textContent ?? '').trim().slice(0, 18), top: Math.round(r.top), bottom: Math.round(r.bottom), inView: r.top >= 0 && r.bottom <= vh, free: top === b || b.contains(top) }; });
      const endEl = all.find(e => e.children.length === 0 && /THE END OF THE LONG ITEM/u.test(e.textContent ?? ''));
      const er = endEl?.getBoundingClientRect();
      return { title: titleOf, scrollerTop: sc === undefined ? -1 : Math.round(sc.scrollTop), scrollRoom: sc === undefined ? -1 : Math.round(scrollers[0]!.room), endVisible: er === undefined ? null : er.top >= 0 && er.bottom <= vh, endTop: er === undefined ? null : Math.round(er.top), buttons: info, docScrollable: document.documentElement.scrollHeight > vh + 20, vh };
    });
    const scrollEnd = () => page.evaluate(() => { const all = Array.from(document.querySelectorAll('*')) as HTMLElement[]; const sc = all.filter(e => e.scrollHeight > e.clientHeight + 20 && /(auto|scroll)/u.test(getComputedStyle(e).overflowY) && e.clientHeight > 100).sort((x, y) => (y.scrollHeight - y.clientHeight) - (x.scrollHeight - x.clientHeight))[0]; if (sc !== undefined) sc.scrollTop = sc.scrollHeight; else window.scrollTo(0, document.documentElement.scrollHeight); });
    const out: string[] = [];
    let longSeen = false; let longOk = false; let topOk = true; let nextOk = true; let steps = 0;
    for (; steps < 5; steps += 1) {
      const p0 = await probe();
      say('NOTE', `row 20 step ${steps} first look`, JSON.stringify(p0));
      const isLong = p0.scrollRoom > 100;
      await shot(`row20-step${steps}-top`);
      if (isLong) {
        longSeen = true;
        const reachedBefore = p0.buttons.length > 0 && p0.buttons.every(b => b.inView && b.free);
        await scrollEnd(); await sleep(800);
        const p1 = await probe();
        say('NOTE', `row 20 step ${steps} long item scrolled to its end`, JSON.stringify(p1));
        await shot(`row20-step${steps}-end`);
        longOk = p1.endVisible === true && p1.buttons.length > 0 && p1.buttons.every(b => b.inView && b.free);
        out.push(`long item: scroll room ${p0.scrollRoom}px; end line visible after scrolling: ${String(p1.endVisible)}; answers (${p1.buttons.map(b => b.t + (b.inView ? '' : ' OUT OF VIEW') + (b.free ? '' : ' COVERED')).join(', ')}); answers already reachable before scrolling: ${String(reachedBefore)}`);
      }
      const choice = page.getByRole('button', { name: /^(beans first|alpha one|alpha two|green|calm|got it)$/iu }).first();
      if ((await choice.count()) === 0) { out.push('no answer button at step ' + steps); break; }
      await choice.click({ timeout: 6_000 }).catch(() => out.push('answer press failed at step ' + steps));
      await sleep(2_500);
      const p2 = await probe();
      say('NOTE', `row 20 step ${steps} after the answer`, JSON.stringify(p2));
      if (p2.title === p0.title && p2.buttons.length > 0) nextOk = false;
      if (p2.scrollerTop > 4) topOk = false;
      if (/agenda$|^$/u.test(p2.title) && p2.buttons.length === 0) break;
    }
    const later = page.getByRole('button', { name: /^later/iu }).first();
    say('NOTE', 'row 20 Later control', String(await later.count()));
    await shot('row20-end');
    row('20', longSeen && longOk && topOk && nextOk ? 'SEEN' : longSeen ? 'WRONG' : 'NOT SEEN', 'Sort quickly at 390 with one long item: end reachable by scrolling, answers reachable and pressable, next item at its top', `topOk=${topOk} nextMoved=${nextOk} steps=${steps}; ${out.join(' | ')}`);
  });

  // ROW 20b (maleigha): in Sort quickly by FINGER: pull on the long item, swipe on items 2 and 3, Later (the clock) with Undo
  if (only.includes('20b')) await rowRun('20b', async () => {
    const para = (n: number) => `Paragraph ${n}: the long garden plan names every bed, every row of beans, the watering days, the order of the weeding and the name of each helper, so that a person has to scroll to reach the end of it.`;
    await raise('long', 'Long item about the whole garden plan', { why: Array.from({ length: 10 }, (_, i) => para(i + 1)).join('\n\n').slice(0, 2000), premise: Array.from({ length: 10 }, (_, i) => para(40 + i)).join('\n\n').slice(0, 2000), context: 'The end.', howToResolve: 'Which bed first?', ask: { kind: 'multiple-choice', options: [{ label: 'Beans first' }, { label: 'Peas first' }] } });
    await raise('short1', 'Short item one', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha one' }, { label: 'Beta one' }] } });
    await raise('short2', 'Short item two', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha two' }, { label: 'Beta two' }] } });
    for (const k of ['c1', 'c2', 'c3']) if (ids[k] !== undefined) await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: ids[k] });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoPage(agendaUrl());
    await page.getByRole('button', { name: /sort quickly/iu }).first().click({ timeout: 8_000 });
    await sleep(2_500);
    const cdp = await context.newCDPSession(page);
    const touch = async (x1: number, y1: number, x2: number, y2: number, steps = 12): Promise<void> => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1 }] });
      for (let i = 1; i <= steps; i += 1) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x1 + ((x2 - x1) * i) / steps, y: y1 + ((y2 - y1) * i) / steps }] }); await sleep(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(700);
    };
    const look = () => page.evaluate(() => {
      const all = Array.from(document.querySelectorAll('*')) as HTMLElement[];
      const sc = all.filter(e => e.scrollHeight > e.clientHeight + 20 && /(auto|scroll)/u.test(getComputedStyle(e).overflowY) && e.clientHeight > 100).sort((x, y) => (y.scrollHeight - y.clientHeight) - (x.scrollHeight - x.clientHeight))[0];
      const counter = all.find(e => e.children.length === 0 && /^\d+\/\d+$/u.test((e.textContent ?? '').trim()));
      const head = counter?.parentElement;
      const headBtns = head === undefined || head === null ? [] : Array.from(head.querySelectorAll('button')).map(b => ((b.getAttribute('aria-label') ?? '') + '|' + (b.getAttribute('title') ?? '') + '|' + (b.textContent ?? '').trim()).slice(0, 40));
      return { n: (counter?.textContent ?? '').trim(), head: (head?.innerText ?? '').replace(/\s+/gu, ' ').slice(0, 50), scrollTop: sc === undefined ? -1 : Math.round(sc.scrollTop), room: sc === undefined ? -1 : Math.round(sc.scrollHeight - sc.clientHeight), headBtns, undo: /\bUndo\b/u.test(document.body.innerText) };
    });
    const s0 = await look();
    say('NOTE', 'row 20b the long item before the finger', JSON.stringify(s0));
    await touch(200, 640, 200, 240);
    const s1 = await look();
    say('NOTE', 'row 20b after a finger pull up on the long item', JSON.stringify(s1));
    await shot('row20b-after-pull');
    await page.getByRole('button', { name: /^beans first/iu }).first().click({ timeout: 6_000 }).catch(async () => { await page.evaluate(() => { const all = Array.from(document.querySelectorAll('*')) as HTMLElement[]; const sc = all.filter(e => e.scrollHeight > e.clientHeight + 20 && e.clientHeight > 100)[0]; if (sc !== undefined) sc.scrollTop = sc.scrollHeight; }); await page.getByRole('button', { name: /^beans first/iu }).first().click({ timeout: 6_000 }); });
    await sleep(2_000);
    const s2 = await look();
    say('NOTE', 'row 20b the second item', JSON.stringify(s2));
    await touch(340, 400, 40, 400);
    const s3 = await look();
    say('NOTE', 'row 20b after a finger swipe LEFT on item 2', JSON.stringify(s3));
    await touch(40, 400, 340, 400);
    const s3b = await look();
    say('NOTE', 'row 20b after a finger swipe RIGHT', JSON.stringify(s3b));
    await shot('row20b-after-swipes');
    const clock = page.locator('button[aria-label*="later" i], button[title*="later" i], button[aria-label*="snooze" i], button[aria-label*="clock" i]').first();
    say('NOTE', 'row 20b the clock control', String(await clock.count()) + ' ' + (await clock.evaluate(b => (b.getAttribute('aria-label') ?? '') + '|' + (b.getAttribute('title') ?? '')).catch(() => '?')));
    const before = await look();
    await clock.click({ timeout: 5_000 }).catch(() => undefined);
    await sleep(1_200);
    say('NOTE', 'row 20b after pressing the clock', (await bodyText()).slice(-500));
    await shot('row20b-clock');
    const hour = page.getByRole('button', { name: /1 hour|in an hour|an hour|tonight|tomorrow|later today/iu }).first();
    if ((await hour.count()) > 0) await hour.click({ timeout: 4_000 }).catch(() => undefined);
    await sleep(1_500);
    const afterLater = await look();
    say('NOTE', 'row 20b after Later', JSON.stringify(afterLater));
    await shot('row20b-after-later');
    const undo = page.getByRole('button', { name: /^undo/iu }).first();
    const undoThere = (await undo.count()) > 0;
    if (undoThere) await undo.click({ timeout: 4_000 }).catch(() => undefined);
    await sleep(1_500);
    const afterUndo = await look();
    say('NOTE', 'row 20b after Undo', JSON.stringify(afterUndo));
    await shot('row20b-after-undo');
    const swipeMoved = s3.n !== s2.n || s3b.n !== s3.n || s3.head !== s2.head;
    row('20b', 'NOT SEEN', 'finger rows read by eye from the NOTE lines', JSON.stringify({ pullMovedLongItem: s1.scrollTop > s0.scrollTop, swipeChangedItem: swipeMoved, laterUndoBar: undoThere, itemBackAfterUndo: afterUndo.head === before.head && afterUndo.n === before.n, counters: [s2.n, s3.n, s3b.n, before.n, afterLater.n, afterUndo.n] }));
  });

  // ROW 20c (sky): the swipe in Sort quickly, by the rules of deck.tsx: LEFT = Skip, RIGHT = Later (bar with Undo)
  if (only.includes('20c')) await rowRun('20c', async () => {
    await raise('s1', 'Short item one', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha one' }, { label: 'Beta one' }] } });
    await raise('s2', 'Short item two', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha two' }, { label: 'Beta two' }] } });
    await raise('s3', 'Short item three', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha three' }, { label: 'Beta three' }] } });
    for (const k of ['c1', 'c2', 'c3']) if (ids[k] !== undefined) await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: ids[k] });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoPage(agendaUrl());
    await page.getByRole('button', { name: /sort quickly/iu }).first().click({ timeout: 8_000 });
    await sleep(2_500);
    const cdp = await context.newCDPSession(page);
    const counter = () => page.evaluate(() => { const c = Array.from(document.querySelectorAll('*')).find(e => e.children.length === 0 && /^\d+\/\d+$/u.test((e.textContent ?? '').trim())); return (c?.textContent ?? '').trim() + ' ' + ((c?.parentElement?.innerText ?? '').replace(/\s+/gu, ' ').slice(0, 40)) + (/\bUndo\b/u.test(document.body.innerText) ? ' [UNDO BAR]' : ''); });
    const swipe = async (name: string, dir: 'left' | 'right'): Promise<string> => {
      await sleep(900);
      await page.evaluate(() => { const ae = document.activeElement as HTMLElement | null; if (ae !== null && ae !== document.body) ae.blur(); });
      const sx = dir === 'left' ? 340 : 50; const ex = dir === 'left' ? 150 : 300;
      const pt = await page.evaluate(({ x }) => {
        // a y on plain text: the first paragraph-like element that spans x
        const cands = Array.from(document.querySelectorAll('p, span, div')).filter(e => { const r = e.getBoundingClientRect(); return r.width > 150 && r.height > 14 && r.height < 120 && r.top > 140 && r.bottom < 700 && r.left < x && r.right > x && (e as HTMLElement).innerText.trim().length > 8 && !e.closest('button, a, input, textarea, label, [role=button]'); });
        const el = cands[0]; if (el === undefined) return { y: 300, found: false };
        const r = el.getBoundingClientRect(); return { y: Math.round(r.top + r.height / 2), found: true };
      }, { x: sx });
      const probe = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); const ae = document.activeElement; return { atStart: e === null ? 'none' : `${e.tagName}.${String(e.className).slice(0, 30)} "${((e as HTMLElement).innerText ?? '').replace(/\s+/gu, ' ').slice(0, 24)}"`, onButtonLinkField: e?.closest('button, a, input, textarea, label, select, [role=button]') !== null && e?.closest('button, a, input, textarea, label, select, [role=button]') !== undefined, active: ae === null ? 'none' : `${ae.tagName}.${String((ae as HTMLElement).className).slice(0, 30)}`, coarse: matchMedia('(pointer: coarse)').matches, touchPoints: navigator.maxTouchPoints }; }, { x: sx, y: pt.y });
      const before = await counter();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sx, y: pt.y }] });
      let midDir = '?';
      for (let i = 1; i <= 9; i += 1) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: sx + ((ex - sx) * i) / 9, y: pt.y + (i % 2) }] });
        await sleep(30);
        if (i === 5) midDir = await page.evaluate(() => document.querySelector('.fy-deck__ground')?.getAttribute('data-direction') ?? 'none');
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(1_200);
      const after = await counter();
      const line = `${name}: ${dir} from (${sx},${pt.y}) len ${Math.abs(ex - sx)} px; plainTextFound=${pt.found}; start=${JSON.stringify(probe)}; data-direction mid-way=${midDir}; before="${before}" after="${after}"`;
      say('NOTE', 'row 20c ' + name, line);
      await shot('row20c-' + name.replace(/\W+/gu, '-'));
      return line + '\n';
    };
    const out: string[] = [];
    out.push(await swipe('card 1 LEFT (skip)', 'left'));
    out.push(await swipe('card 2 RIGHT (later)', 'right'));
    const undo = page.getByRole('button', { name: /^undo/iu }).first();
    if ((await undo.count()) > 0) { await undo.click({ timeout: 4_000 }).catch(() => undefined); await sleep(1_500); out.push('Undo pressed; active element now: ' + (await page.evaluate(() => { const ae = document.activeElement as HTMLElement | null; return ae === null ? 'none' : `${ae.tagName}.${String(ae.className).slice(0, 30)}`; })) + '\n'); }
    out.push(await swipe('after Undo, LEFT (skip)', 'left'));
    out.push(await swipe('next card, RIGHT (later)', 'right'));
    row('20c', 'NOT SEEN', 'swipe by the rules of deck.tsx; read the lines: SEEN where the counter moves on (left) or the Undo bar comes (right)', out.join(' || ').slice(0, 1800));
  });

  // ROW 21 (sky/castiel): a ferret stands at a permission question and nothing else is open: first page, sidebar, menu count, agenda, Inbox must all agree
  if (only.includes('21')) await rowRun('21', async () => {
    const { appendFileSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    for (const k of ['c1', 'c2', 'c3']) if (ids[k] !== undefined) await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: ids[k] });
    const dir = dirname(world.talk!.transcript.file());
    say('NOTE', 'row 21 the transcript folder', dir);
    const places = async (when: string, width: number): Promise<Record<string, string>> => {
      await page.setViewportSize({ width, height: width > 600 ? 800 : 844 });
      const got: Record<string, string> = {};
      await gotoPage(base(), 3_000);
      const home = await bodyText();
      got.homeText = home.replace(/Find Ctrl K[\s\S]*?New ferret/u, '[sidebar] New ferret').slice(0, 900);
      got.homeWords = (home.match(/Nothing needs you right now|A ferret just asked something|Needs you|Ferrets now|\bAnswer\b|What is left|Not known yet|No usage data[^.]{0,40}/giu) ?? []).join(' ; ');
      await shot(`row21-HOME-${when.replace(/\W+/gu, '-')}-${width}`);
      got.first = (/(Nothing needs you right now|A ferret just asked something|Open Inbox|Answer\b|Needs you[^.]{0,60}|More waits[^.]{0,40})/giu.exec(home) ?? ['(none of the known words)'])[0];
      got.firstAll = (home.match(/Nothing needs you right now|A ferret just asked something|Open Inbox|\bAnswer\b|Needs you ?\d*|More waits in the Inbox/giu) ?? []).join(' ; ');
      got.sidebar = await page.evaluate(() => (document.body.innerText.match(/NEEDS YOU\s*\d*|Needs you\s*\d*|Nothing needs you right now/gu) ?? []).join(' ; '));
      got.menu = await page.evaluate(() => Array.from(document.querySelectorAll('[aria-label*="need you" i], [aria-label*="Inbox" i], [aria-label*="Agenda" i]')).map(e => (e.getAttribute('aria-label') ?? '') + '=' + ((e as HTMLElement).innerText ?? '').replace(/\s+/gu, ' ').slice(0, 24)).slice(0, 6).join(' ; '));
      await gotoPage(agendaUrl(), 3_000);
      const ag = await bodyText();
      got.agenda = (ag.match(/Nothing needs you right now|Needs an answer \d*|Waiting on you|Requests \d*|Inbox|rm -rf build|permission|Allow/giu) ?? []).slice(0, 8).join(' ; ');
      const q = await world.adminCall('GET', '/v1/questions');
      got.questionsApi = q.text.replace(/\s+/gu, ' ').slice(0, 220);
      say('NOTE', `row 21 ${when} @${width}`, JSON.stringify(got));
      await shot(`row21-${when.replace(/\W+/gu, '-')}-${width}`);
      return got;
    };
    await skipSetup();
    const before = await places('before the question', 1280);
    appendFileSync(`${dir}/walk-ask`, '1\n');
    await sleep(8_000);
    say('NOTE', 'row 21 the ferret and its queue 8 s after the question is drawn', (await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`)).text.replace(/\s+/gu, ' ').slice(0, 400));
    const t8 = await places('10 s after', 1280);
    await sleep(30_000);
    const t55 = await places('55 s after', 1280);
    await sleep(20_000);
    const t85 = await places('90 s after', 1280);
    const t85p = await places('85 s after', 390);
    await sleep(30_000);
    const t115 = await places('115 s after', 1280);
    appendFileSync(`${dir}/walk-free`, '1\n');
    await sleep(8_000);
    const free = await places('after the question is gone', 1280);
    const quiet = (g: Record<string, string>) => /Nothing needs you right now/iu.test(g.firstAll ?? '');
    const counts = (g: Record<string, string>) => /Needs you\s*[1-9]|NEEDS YOU\s*[1-9]|Answer\b|A ferret just asked/iu.test((g.firstAll ?? '') + ' ' + (g.sidebar ?? '') + ' ' + (g.menu ?? ''));
    const split = [t85, t115, t85p].some(g => quiet(g) && (/Needs you\s*[1-9]|NEEDS YOU\s*[1-9]/u.test(g.sidebar ?? '') || /[1-9]/u.test(g.menu ?? '')));
    row('21', split ? 'WRONG' : 'NOT SEEN', 'permission question, nothing else open: places compared at 8, 55, 85, 115 s (1280) and 85 s (390); NOTE the stand-in only DRAWS the question and calls no hook, so the daemon may never tell it as a question', JSON.stringify({ before, t8, t55, t85, t85p, t115, free }).slice(0, 1800));
  });

  // ROW 20d (sky): the swipe from BLANK space on a short card
  if (only.includes('20d')) await rowRun('20d', async () => {
    await raise('s1', 'Short item one', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha one' }, { label: 'Beta one' }] } });
    await raise('s2', 'Short item two', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha two' }, { label: 'Beta two' }] } });
    await raise('s3', 'Short item three', { howToResolve: 'Pick one.', ask: { kind: 'multiple-choice', options: [{ label: 'Alpha three' }, { label: 'Beta three' }] } });
    for (const k of ['c1', 'c2', 'c3']) if (ids[k] !== undefined) await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: ids[k] });
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoPage(agendaUrl());
    await page.getByRole('button', { name: /sort quickly/iu }).first().click({ timeout: 8_000 });
    await sleep(2_500);
    const cdp = await context.newCDPSession(page);
    const counter = () => page.evaluate(() => { const c = Array.from(document.querySelectorAll('*')).find(e => e.children.length === 0 && /^\d+\/\d+$/u.test((e.textContent ?? '').trim())); return (c?.textContent ?? '').trim() + (/\bUndo\b/u.test(document.body.innerText) ? ' [UNDO BAR]' : ''); });
    const blank = async (name: string, dir: 'left' | 'right'): Promise<string> => {
      await sleep(900);
      await page.evaluate(() => { const ae = document.activeElement as HTMLElement | null; if (ae !== null && ae !== document.body) ae.blur(); });
      const sx = dir === 'left' ? 340 : 50; const ex = dir === 'left' ? 150 : 300;
      const info = await page.evaluate(({ x }) => {
        const btns = Array.from(document.querySelectorAll('button')).filter(b => /alpha|beta/iu.test(b.textContent ?? '')).map(b => b.getBoundingClientRect());
        const lowest = btns.length === 0 ? 400 : Math.max(...btns.map(r => r.bottom));
        const y = Math.min(Math.round(lowest + 120), 650);
        const e = document.elementFromPoint(x, y) as HTMLElement | null;
        const chain: string[] = []; let n: HTMLElement | null = e;
        while (n !== null && chain.length < 14) { chain.push(`${n.tagName.toLowerCase()}${n.className ? '.' + String(n.className).split(' ')[0]!.slice(0, 26) : ''}`); if (/fy-deck__stage/u.test(String(n.className))) break; n = n.parentElement; }
        const ae = document.activeElement as HTMLElement | null;
        return { y, lowestButtonBottom: Math.round(lowest), chain: chain.join(' < '), stageInChain: chain.some(c => c.includes('fy-deck__stage')), onButtonLinkField: e?.closest('button, a, input, textarea, label, select, [role=button]') !== null && e?.closest('button, a, input, textarea, label, select, [role=button]') !== undefined, active: ae === null ? 'none' : ae.tagName + '.' + String(ae.className).slice(0, 24), coarse: matchMedia('(pointer: coarse)').matches };
      }, { x: sx });
      const before = await counter();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sx, y: info.y }] });
      let mid = '?';
      for (let i = 1; i <= 9; i += 1) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: sx + ((ex - sx) * i) / 9, y: info.y + (i % 2) }] }); await sleep(30); if (i === 5) mid = await page.evaluate(() => document.querySelector('.fy-deck__ground')?.getAttribute('data-direction') ?? 'none'); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(1_200);
      const after = await counter();
      const line = `${name}: from (${sx},${info.y}) ${Math.abs(ex - sx)} px; start=${JSON.stringify(info)}; data-direction mid-way=${mid}; before="${before}" after="${after}"`;
      say('NOTE', 'row 20d ' + name, line);
      await shot('row20d-' + name.replace(/\W+/gu, '-'));
      return line;
    };
    const out = [await blank('card 1 LEFT from blank space', 'left'), await blank('card 2 RIGHT from blank space', 'right')];
    row('20d', 'NOT SEEN', 'swipe from blank space on a short card: SEEN where the counter moves (left) or the Undo bar comes (right)', out.join(' || ').slice(0, 1800));
  });

  // ROW S2 (noon walk 2): the Inbox once, also with a saved menu order from before that names asks and board
  if (only.includes('S2')) await rowRun('S2', async () => {
    await skipSetup();
    const navWords = async (when: string, width: number): Promise<string> => {
      await page.setViewportSize({ width, height: width > 600 ? 800 : 844 });
      await gotoPage(base(), 3_500);
      if (width < 600) { await page.getByRole('button', { name: /menu/iu }).first().click({ timeout: 4_000 }).catch(() => undefined); await sleep(1_000); }
      const t = await page.evaluate(() => Array.from(document.querySelectorAll('nav a, nav button, [role=navigation] a, [role=navigation] button, [data-nav] a, [data-nav] button, aside a, aside button')).map(e => ((e.getAttribute('aria-label') ?? '') + '|' + (e.textContent ?? '')).trim().replace(/\s+/gu, ' ').slice(0, 30)).filter(x => x.length > 1).slice(0, 40).join(' ; '));
      say('NOTE', `row S2 ${when} @${width}: menu entries`, t);
      await shot(`rowS2-${when.replace(/\W+/gu, '-')}-${width}`);
      return t;
    };
    const plain = await navWords('the menu as it is', 1280);
    const cur = await world.adminCall('GET', '/v1/layouts/current');
    say('NOTE', 'row S2 the layout the daemon serves now', cur.text.replace(/\s+/gu, ' ').slice(0, 500));
    let layout: Record<string, any> = {};
    try { layout = (JSON.parse(cur.text) as { layout: Record<string, any> }).layout; } catch { /* keep empty */ }
    layout.id = 'mine';
    layout.nav = { ...(layout.nav ?? {}), items: ['ferrets', 'agenda', 'asks', 'board', 'projects', 'insights', 'settings'] };
    const file = await world.adminCall('GET', '/v1/config/file?path=layout.yaml');
    let etag: string | undefined; try { etag = (JSON.parse(file.text) as { etag?: string }).etag; } catch { /* new */ }
    const put = await world.adminCall('PUT', '/v1/config/file', { path: 'layout.yaml', text: JSON.stringify(layout), ...(etag === undefined ? {} : { etag }) });
    const st = await world.adminCall('GET', '/v1/config/status');
    try { for (const held of ((JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [])) if (/layout/u.test(held.path)) await world.adminCall('POST', '/v1/config/confirm', { path: held.path, etag: held.etag }); } catch { /* nothing held */ }
    say('NOTE', 'row S2 a saved layout that names agenda, asks and board', `PUT HTTP ${put.status} ${put.text.slice(0, 160)}`);
    await sleep(4_000);
    const saved = await navWords('with the saved order naming asks and board', 1280);
    const savedPhone = await navWords('with the saved order', 390);
    const count = (t: string, re: RegExp) => (t.match(re) ?? []).length;
    const inboxes = count(saved, /Inbox/giu); const boards = count(saved, /Board/giu);
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoPage(agendaUrl(), 3_000);
    const inbox = await bodyText();
    say('NOTE', 'row S2 the Inbox page opens', inbox.slice(0, 400));
    row('S2', inboxes === 1 && boards === 0 && /Inbox|Needs an answer|Waiting on you/u.test(inbox) ? 'SEEN' : 'NOT SEEN', 'saved menu order naming asks and board: the Inbox stands once, no Board entry, the page opens', `plain: ${plain.slice(0, 200)} || saved@1280: ${saved.slice(0, 300)} [Inbox x${inboxes}, Board x${boards}] || saved@390: ${savedPhone.slice(0, 200)}`);
  });

  // ROW S3: the Topic tab beside the chat
  if (only.includes('S3')) await rowRun('S3', async () => {
    await skipSetup();
    await page.setViewportSize({ width: 1280, height: 800 });
    for (let i = 0; i < 6; i += 1) world.talk!.transcript.append([`Filler line ${i} so that the chat has some height to keep.`]);
    await gotoPage(chatUrl(), 4_000);
    const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('[role=tab], [role=tablist] button, [data-panel-tab]')).map(e => (e.getAttribute('aria-label') ?? '') + '|' + ((e as HTMLElement).innerText ?? '').trim().replace(/\s+/gu, ' ').slice(0, 24)).slice(0, 20));
    say('NOTE', 'row S3 the tabs beside the chat', tabs.join(' ; '));
    const scrollOf = () => page.evaluate(() => { const el = Array.from(document.querySelectorAll('*')).filter(e => (e as HTMLElement).scrollHeight > (e as HTMLElement).clientHeight + 30 && /(auto|scroll)/u.test(getComputedStyle(e).overflowY)).sort((x, y) => (y as HTMLElement).scrollHeight - (x as HTMLElement).scrollHeight)[0] as HTMLElement | undefined; return el === undefined ? -1 : Math.round(el.scrollTop); });
    const before = await scrollOf();
    say('NOTE', 'row S3 the header buttons', JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('header button, [role=banner] button, main button')).slice(0, 14).map(b => ((b.getAttribute('aria-label') ?? '') + '|' + (b.getAttribute('title') ?? '') + '|' + (b.textContent ?? '').trim()).slice(0, 36)))));
    const sideBtn = page.locator('button[aria-label*="side" i], button[aria-label*="panel" i], button[title*="side" i], button[aria-label*="details" i]').first();
    say('NOTE', 'row S3 side pane control', String(await sideBtn.count()));
    if ((await sideBtn.count()) > 0) { await sideBtn.click({ timeout: 4_000 }).catch(() => undefined); await sleep(1_500); await shot('rowS3-side-open'); say('NOTE', 'row S3 after opening the side pane', (await bodyText()).slice(-700)); }
    const topic = page.getByRole('tab', { name: /topic/iu }).first();
    const found = (await topic.count()) > 0 ? true : (await page.getByText(/^Topic$/u).count()) > 0;
    say('NOTE', 'row S3 Topic words on the page', String((await bodyText()).match(/.{0,60}Topic.{0,80}/giu)?.slice(0, 4).join(' || ') ?? 'none'));
    if ((await topic.count()) > 0) await topic.click({ timeout: 5_000 }).catch(() => undefined); else await page.getByText(/^Topic$/u).first().click({ timeout: 5_000 }).catch(() => undefined);
    await sleep(1_500);
    const panel = await bodyText();
    const during = await scrollOf();
    say('NOTE', 'row S3 the Topic tab open', panel.slice(-500));
    await shot('rowS3-topic');
    const chatTab = page.getByRole('tab', { name: /chat/iu }).first();
    if ((await chatTab.count()) > 0) await chatTab.click({ timeout: 4_000 }).catch(() => undefined);
    await sleep(1_000);
    const after = await scrollOf();
    row('S3', found ? 'SEEN' : 'NOT SEEN', 'Topic tab beside the chat: opens; chat scroll position kept', `tabs: ${tabs.join(' ; ')}; scroll before ${before}, with Topic open ${during}, back ${after}; panel: ${panel.slice(-250)}`);
  });

  // ROW S4: a wide table in a ferret's message
  if (only.includes('S4')) await rowRun('S4', async () => {
    const head = Array.from({ length: 10 }, (_, i) => `Column${i + 1}LongHeader`).join(' | ');
    const rowTxt = (r: number) => Array.from({ length: 10 }, (_, i) => `cell${r}x${i + 1}withsomelongwords`).join(' | ');
    world.talk!.transcript.append([`Here is the table:\n\n| ${head} |\n| ${Array.from({ length: 10 }, () => '---').join(' | ')} |\n| ${rowTxt(1)} |\n| ${rowTxt(2)} |\n`]);
    for (const [wd, ht] of [[390, 844], [1280, 800]] as const) {
      await page.setViewportSize({ width: wd, height: ht });
      await gotoPage(chatUrl(), 5_000);
      const m = await page.evaluate(() => {
        const table = document.querySelector('table') as HTMLElement | null;
        if (table === null) return { table: false } as const;
        let sc: HTMLElement | null = table.parentElement; while (sc !== null && !(sc.scrollWidth > sc.clientWidth + 2 && /(auto|scroll)/u.test(getComputedStyle(sc).overflowX))) sc = sc.parentElement;
        const before = sc?.scrollLeft ?? -1; if (sc !== null) sc.scrollLeft = 200;
        return { table: true, tableW: Math.round(table.getBoundingClientRect().width), vw: window.innerWidth, pageScrollW: document.documentElement.scrollWidth, scrollerFound: sc !== null, scrollerClientW: sc === null ? -1 : sc.clientWidth, scrollerScrollW: sc === null ? -1 : sc.scrollWidth, movedTo: sc === null ? -1 : Math.round(sc.scrollLeft), was: before };
      });
      say('NOTE', `row S4 table at ${wd}`, JSON.stringify(m));
      await shot(`rowS4-${wd}`);
      const ok = m.table && m.pageScrollW <= m.vw + 1 && (wd > 600 ? true : m.scrollerFound && m.movedTo > 0);
      row('S4', ok ? 'SEEN' : m.table ? 'WRONG' : 'NOT SEEN', `wide table at ${wd}: inside the table can be moved sideways (390), the page never`, JSON.stringify(m));
    }
  });

  // ROW S5: Check now on the quota view
  if (only.includes('S5')) await rowRun('S5', async () => {
    await skipSetup();
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoPage(`${base()}/insights`, 4_000);
    const t = await bodyText();
    say('NOTE', 'row S5 the quota view (Insights)', t.slice(0, 900));
    const btn = page.getByRole('button', { name: /check now/iu }).first();
    const there = (await btn.count()) > 0;
    let after = '';
    if (there) { await btn.click({ timeout: 5_000 }).catch(() => undefined); await sleep(1_000); const mid = await bodyText(); say('NOTE', 'row S5 1 s after one press', (mid.match(/.{0,120}(just now|Checking|checked|Not known)[^.]{0,80}/iu) ?? [mid.slice(0, 200)])[0]); await sleep(9_000); after = await bodyText(); }
    await shot('rowS5-check-now');
    const line = (after.match(/.{0,120}(just now|checked [^.]{0,40}ago|Not known yet|Checked[^.]{0,40})[^.]{0,80}/iu) ?? ['(no checked line)'])[0];
    row('S5', there ? 'SEEN' : 'NOT SEEN', 'Check now: one press, a time or just now, no 0 for unknown', `button ${there}; line after: ${line}`);
  });

  // ROW S6: the menu of the last waiting message at 390: Cancel can be pressed
  if (only.includes('S6')) await rowRun('S6', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoPage(chatUrl(), 3_000);
    await typeAndSend('HOLD-BUSY keep working please');
    await sleep(6_000);
    await typeAndSend('A message that waits');
    await sleep(2_000);
    const lastRow = async (when: string): Promise<string> => {
      const q = await queueDump('row S6 ' + when);
      const s = await page.evaluate(() => { const rows = Array.from(document.querySelectorAll('[data-transcript-kind="user"]')); const last = rows.at(-1) as HTMLElement | undefined; if (last === undefined) return 'no row'; last.scrollIntoView({ block: 'center' }); const r = last.getBoundingClientRect(); return JSON.stringify({ text: last.innerText.replace(/\s+/gu, ' ').slice(0, 90), buttons: Array.from(last.querySelectorAll('button')).map(b => ((b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '').trim()).slice(0, 26)), top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight }); });
      say('NOTE', 'row S6 the LAST row ' + when, s);
      return s + ' || ' + q;
    };
    const t0 = Date.now();
    let menuAt = -1;
    for (let k = 0; k < 24; k += 1) {
      const probe = await page.evaluate(() => { const rows = Array.from(document.querySelectorAll('[data-transcript-kind="user"]')); const last = rows.at(-1) as HTMLElement | undefined; if (last === undefined) return { menu: false, words: 'no row' }; return { menu: last.querySelector('button[aria-label*="actions" i]') !== null, words: last.innerText.replace(/\s+/gu, ' ').slice(14, 90) }; });
      if (k % 3 === 0 || probe.menu) say('NOTE', `row S6 poll ${((Date.now() - t0) / 1000).toFixed(0)} s`, JSON.stringify(probe));
      if (probe.menu) { menuAt = (Date.now() - t0) / 1000; break; }
      await sleep(2_000);
    }
    say('NOTE', 'row S6 the Message actions menu button stood on the last row after (s from 2 s after the send)', String(menuAt));
    const l35 = await lastRow('when the menu stands');
    await shot('rowS6-chat-38s');
    say('NOTE', 'row S6 the buttons of the last user row', JSON.stringify(await page.evaluate(() => { const rows = Array.from(document.querySelectorAll('[data-transcript-kind="user"]')); const last = rows.at(-1) as HTMLElement | undefined; return last === undefined ? [] : Array.from(last.querySelectorAll('button, [role=button]')).map(b => ((b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '').trim()).slice(0, 40)); })));
    const all = await page.evaluate(() => Array.from(document.querySelectorAll('[data-transcript-kind="user"]')).map((r, i) => ({ i, text: (r as HTMLElement).innerText.replace(/\s+/gu, ' ').slice(0, 50), buttons: Array.from(r.querySelectorAll('button')).map(b => ((b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '').trim()).slice(0, 30)) })));
    say('NOTE', 'row S6 every user row and its buttons', JSON.stringify(all));
    const menu = page.locator('[data-transcript-kind="user"] button[aria-label*="more" i], [data-transcript-kind="user"] button[aria-label*="actions" i], [data-transcript-kind="user"] button[aria-label*="menu" i], [data-transcript-kind="user"] button[aria-haspopup]').last();
    const hasMenu = (await menu.count()) > 0;
    if (hasMenu) await menu.click({ timeout: 4_000 }).catch(() => undefined);
    await sleep(1_000);
    const cancel = page.getByRole('menuitem', { name: /cancel/iu }).or(page.getByRole('button', { name: /cancel/iu })).first();
    const pos = await cancel.evaluate(b => { const r = b.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, window.innerHeight - 1)); return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight, free: e === b || b.contains(e) }; }).catch(() => null);
    await shot('rowS6-menu');
    let pressed = 'not pressed';
    if (pos !== null && pos.free) { await cancel.click({ timeout: 4_000 }).catch(() => undefined); await sleep(2_500); pressed = (await chatUserRows()).slice(0, 260); }
    row('S6', hasMenu && pos !== null && pos.free ? 'SEEN' : 'NOT SEEN', 'menu of the last waiting message at 390: Cancel can be pressed', `menuControl=${hasMenu}; cancel=${JSON.stringify(pos)}; after the press: ${pressed}`);
  });

  // ROW S7 (sky): the Board has no door in the menu; it opens from a project page and beside the ferret, 1280 and 390
  if (only.includes('S7')) await rowRun('S7', async () => {
    await skipSetup();
    const out: string[] = [];
    for (const [wd, ht] of [[1280, 800], [390, 844]] as const) {
      await page.setViewportSize({ width: wd, height: ht });
      await gotoPage(`${base()}/projects`, 3_500);
      const t = await bodyText();
      say('NOTE', `row S7 Projects at ${wd}`, t.slice(0, 500));
      const link = page.locator('a[href*="/projects/"], [data-project-row], [data-project]').first();
      const hasProject = (await link.count()) > 0;
      if (hasProject) { await link.click({ timeout: 5_000 }).catch(() => undefined); await sleep(2_500); }
      const pt = await bodyText();
      say('NOTE', `row S7 a project page at ${wd}`, pt.slice(0, 700));
      const boardBtn = page.getByRole('tab', { name: /^board/iu }).or(page.getByRole('link', { name: /^board/iu })).or(page.getByRole('button', { name: /^board/iu })).first();
      const there = (await boardBtn.count()) > 0;
      let opened = 'no Board control on the project page';
      if (there) { await boardBtn.click({ timeout: 5_000 }).catch(() => undefined); await sleep(2_500); opened = (await bodyText()).slice(0, 300); }
      await shot(`rowS7-project-${wd}`);
      await gotoPage(`${base()}/board`, 3_500);
      const direct = (await bodyText()).slice(0, 300);
      await shot(`rowS7-board-address-${wd}`);
      out.push(`@${wd}: projects=${hasProject}; boardControlOnProject=${there}; opened: ${opened.replace(/\s+/gu, ' ').slice(0, 160)}; /board address: ${direct.replace(/\s+/gu, ' ').slice(0, 160)}`);
    }
    row('S7', 'NOT SEEN', 'Board from a project page and by its address, 1280 and 390 (read the lines)', out.join(' || '));
  });

  // ROW S3b (nella/sky): the Topic tab for a ferret that has a topic; Board beside the ferret; half-typed words stay
  if (only.includes('S3b')) await rowRun('S3b', async () => {
    await skipSetup();
    const made = await asTalk('POST', '/v1/topics', { topic: { title: 'Garden tidy-up plan', premise: 'The garden needs a tidy-up before the picnic.', context: 'Made-up words for a walk.', tabs: [{ id: 'plan', title: 'Plan', type: 'status', body: 'Rake the leaves. Sweep the path.' }], pinned: [] }, urgency: 1 });
    say('NOTE', 'row S3b the ferret makes a topic', `${made.status} ${made.text.replace(/\s+/gu, ' ').slice(0, 300)}`);
    await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'add', title: 'An item on the garden topic', subject: 'An item on the garden topic', why: 'Made-up words.', premise: 'A topic exists.', context: 'Nothing else.', howToResolve: 'Pick.', ask: { kind: 'multiple-choice', options: [{ label: 'Rake first' }, { label: 'Sweep first' }] } });
    const tabNames = () => page.evaluate(() => Array.from(document.querySelectorAll('[role=tab], [role=tablist] button, [data-panel-tab]')).map(el => (el.getAttribute('aria-label') ?? '') + '|' + ((el as HTMLElement).innerText ?? '').trim().replace(/\s+/gu, ' ').slice(0, 24)).slice(0, 24).join(' ; '));
    for (const [wd, ht] of [[1280, 800], [390, 844]] as const) {
      await page.setViewportSize({ width: wd, height: ht });
      await gotoPage(chatUrl(), 4_000);
      say('NOTE', `row S3b @${wd} tabs at first`, await tabNames());
      if (wd > 600) { await page.locator('button[aria-label*="side panels" i]').first().click({ timeout: 4_000 }).catch(() => undefined); await sleep(1_500); say('NOTE', 'row S3b @1280 after Show side panels', await tabNames()); await shot('rowS3b-sidepanels-1280'); }
      say('NOTE', `row S3b @${wd} every button in the tab strip area`, JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('button')).filter(b => { const r = b.getBoundingClientRect(); return r.top > 60 && r.top < 200; }).map(b => ((b.getAttribute('aria-label') ?? '') + '|' + (b.getAttribute('title') ?? '') + '|' + (b.textContent ?? '').trim()).slice(0, 40)))));
      // half-typed words stay across the Topic tab
      const box = composer();
      await box.click({ timeout: 4_000 }).catch(() => undefined);
      await page.keyboard.type('half typed words');
      const topicTab = page.getByRole('tab', { name: /topic/iu }).first();
      const hasTopic = (await topicTab.count()) > 0;
      if (hasTopic) { await topicTab.click({ timeout: 4_000 }).catch(() => undefined); await sleep(1_500); say('NOTE', `row S3b @${wd} the Topic tab open`, (await bodyText()).slice(-400)); await shot(`rowS3b-topic-${wd}`); await page.getByRole('tab', { name: /^chat/iu }).first().click({ timeout: 4_000 }).catch(() => undefined); await sleep(1_000); }
      const kept = await page.evaluate(() => { const b = document.querySelector('.fy-composer textarea, .fy-composer-input-layer textarea, [role=textbox]') as (HTMLTextAreaElement & HTMLElement) | null; return b === null ? 'NO BOX' : (b.value ?? b.innerText ?? ''); });
      let menu = '';
      if (wd < 600) {
        // the + menu
        const plus = page.locator('button[aria-label*="panel" i], button[aria-label*="tab" i], button[title*="open" i]').first();
        say('NOTE', `row S3b @${wd} the + control`, String(await plus.count()));
        await plus.click({ timeout: 4_000 }).catch(() => undefined);
        await sleep(1_000);
                say('NOTE', `row S3b @${wd} the + menu`, menu);
        await shot(`rowS3b-plus-${wd}`);
        await page.keyboard.press('Escape'); await sleep(500);
          menu = await page.evaluate(() => Array.from(document.querySelectorAll('[role=menuitem], [role=option], [role=menu] button, [role=dialog] button')).map(e => ((e as HTMLElement).innerText ?? '').trim().replace(/\s+/gu, ' ').slice(0, 30)).filter(Boolean).slice(0, 30).join(' ; '));
      }
      const board = (await tabNames()).includes('Board') || menu.includes('Board');
      row('S3b', hasTopic ? (kept.includes('half typed') ? 'SEEN' : 'WRONG') : 'NOT SEEN', `@${wd}: Topic tab ${hasTopic ? 'there' : 'NOT there'}; half-typed words after switching: "${kept.slice(0, 40)}"; Board among tabs/+menu: ${board}; tabs: ${(await tabNames()).slice(0, 200)}; + menu: ${menu.slice(0, 200)}`);
    }
  });

  // ROW 1: a ferret writes two messages: no bubble round them; only the person's own message has one
  if (want('1')) await rowRun('1', async () => {
    await gotoPage(chatUrl());
    await typeAndSend('A first word from me');
    await sleep(2_000);
    world.talk!.transcript.append(['The first message of the ferret.', 'The second message, right after.']);
    await page.waitForFunction(() => document.body.innerText.includes('The second message, right after.'), null, { timeout: 30_000 });
    await sleep(1_000);
    const styles = await page.evaluate(() => {
      const pick = (needle: string) => {
        const el = Array.from(document.querySelectorAll('[data-transcript-kind]')).filter(e => (e as HTMLElement).innerText.includes(needle)).pop() as HTMLElement | undefined;
        if (el === undefined) return null;
        const walkUp = (node: Element | null): Element[] => { const out: Element[] = []; for (let k = 0; k < 3 && node; k += 1, node = node.parentElement) out.push(node); return out; };
        const probe = [el, ...Array.from(el.querySelectorAll('[class*="body"], [data-body], p'))].slice(0, 4);
        return probe.map(p => { const s = getComputedStyle(p as Element); return { tag: (p as Element).tagName, cls: String((p as Element).className).slice(0, 60), bg: s.backgroundColor, border: s.borderTopWidth + ' ' + s.borderTopStyle, radius: s.borderTopLeftRadius, shadow: s.boxShadow === 'none' ? 'none' : 'shadow' }; });
      };
      return { own: pick('A first word from me'), first: pick('The first message of the ferret.'), second: pick('The second message, right after.') };
    });
    say('NOTE', 'row 1 computed styles', JSON.stringify(styles));
    const bubbled = (list: { bg: string; border: string; radius: string }[] | null) => list?.some(s => (s.bg !== 'rgba(0, 0, 0, 0)' && s.bg !== 'transparent') || (!s.border.startsWith('0px') && !s.border.includes('none'))) === true;
    const ownB = bubbled(styles.own); const aB = bubbled(styles.first) || bubbled(styles.second);
    await shot('row1-chat');
    row('1', ownB && !aB ? 'SEEN' : 'WRONG', 'bubbles: own message ' + (ownB ? 'has one' : 'has none') + ', ferret messages ' + (aB ? 'HAVE one' : 'have none'), JSON.stringify(styles).slice(0, 500));
  });

  // ROW 2: an own message with a small picture: the picture itself, not a path; again after loading the page anew
  if (want('2')) await rowRun('2', async () => {
    await gotoPage(chatUrl());
    await typeAndSend('Here is a small picture', true);
    await sleep(6_000);
    const look = async (when: string) => {
      const info = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('[data-transcript-kind="user"], [data-transcript-kind="ledger"], [data-send-row]')).filter(e => (e as HTMLElement).innerText.includes('small picture'));
        const r = rows.at(-1) as HTMLElement | undefined;
        if (r === undefined) return { found: false } as const;
        const imgs = Array.from(r.querySelectorAll('img')).map(i => ({ w: (i as HTMLImageElement).naturalWidth, src: (i.getAttribute('src') ?? '').slice(0, 24) }));
        return { found: true, imgs, text: r.innerText.replace(/\s+/gu, ' ').slice(0, 240), pathy: /\.(png|jpe?g)\b|\/state\/|\/tmp\/|attachments\//iu.test(r.innerText) } as const;
      });
      say('NOTE', 'row 2 ' + when, JSON.stringify(info));
      return info;
    };
    const first = await look('just sent');
    await shot('row2-sent');
    await gotoPage(chatUrl());
    const again = await look('after loading the page anew');
    await shot('row2-anew');
    const ok = (i: typeof first) => i.found && i.imgs.length > 0 && !i.pathy;
    row('2', ok(first) && ok(again) ? 'SEEN' : 'WRONG', 'the small picture in the message', 'just sent: ' + JSON.stringify(first).slice(0, 260) + ' | anew: ' + JSON.stringify(again).slice(0, 260));
  });

  // ROW 2b: a BUSY ferret: the picture on the queue page, also after an edit of the words, then it lands once with the picture
  if (want('2b')) await rowRun('2b', async () => {
    await gotoPage(chatUrl());
    await typeAndSend('HOLD-BUSY please keep working');
    await sleep(2_000); await queueDump('2 s after HOLD-BUSY');
    await sleep(5_000); await queueDump('7 s after HOLD-BUSY');
    await typeAndSend('Queued with a picture', true);
    await sleep(3_000); await queueDump('3 s after the picture message');
    say('NOTE', 'row 2b the chat rows now', await chatUserRows());
    await shot('row2b-chat-after-send');
    const qa = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/queue`);
    say('NOTE', 'row 2b the queue API right after the second send', qa.text.slice(0, 900));
    say('NOTE', 'row 2b the ferret state', (await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`)).text.match(/"state":"[a-z_]+"/u)?.[0] ?? '?');
    await gotoPage(queueUrl(), 4_000);
    const queued = async (when: string) => {
      const info = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('[data-queue-row]')).filter(e => /Queued with a picture|Edited words/u.test((e as HTMLElement).innerText));
        const r = rows.at(-1) as HTMLElement | undefined;
        if (r === undefined) return { found: false, page: document.body.innerText.replace(/\s+/gu, ' ').slice(0, 300) } as const;
        return { found: true, imgs: Array.from(r.querySelectorAll('img')).map(i => (i as HTMLImageElement).naturalWidth), text: r.innerText.replace(/\s+/gu, ' ').slice(0, 220), pathy: /\.(png|jpe?g)\b|\/state\/|\/tmp\/|attachments\//iu.test(r.innerText) } as const;
      });
      say('NOTE', 'row 2b ' + when, JSON.stringify(info));
      return info;
    };
    const before = await queued('queue page, before the edit');
    await shot('row2b-queue-before');
    say('NOTE', 'row 2b queue page rows', await page.evaluate(() => Array.from(document.querySelectorAll('[data-queue-row]')).map(e => `{state=${e.getAttribute('data-queue-state')} imgs=${e.querySelectorAll('img').length} ${(e as HTMLElement).innerText.replace(/\s+/gu, ' ').slice(0, 160)}}`).join(' ')));
    const qrow = page.locator('[data-queue-row]').filter({ hasText: /Queued with a picture/u }).first();
    await qrow.getByRole('button', { name: /^edit/iu }).click({ timeout: 8_000 });
    await sleep(800);
    const field = page.locator('textarea[aria-label="Message text"]').first();
    await field.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Edited words with the picture');
    await page.getByRole('button', { name: /^save/iu }).first().click({ timeout: 8_000 });
    await sleep(2_500);
    const after = await queued('queue page, after the edit');
    await shot('row2b-queue-after');
    await sleep(60_000);
    const rows = await ferretRows();
    const landed = rows.filter(r => /Edited words/u.test(r));
    await gotoPage(chatUrl());
    const chat = await page.evaluate(() => { const r = Array.from(document.querySelectorAll('[data-transcript-kind="user"]')).filter(e => /Edited words/u.test((e as HTMLElement).innerText)).at(-1) as HTMLElement | undefined; return r === undefined ? { found: false } : { found: true, imgs: r.querySelectorAll('img').length, text: r.innerText.replace(/\s+/gu, ' ').slice(0, 200) }; });
    say('NOTE', 'row 2b the landed message', JSON.stringify({ rows: landed.map(x => x.slice(0, 160)), chat }));
    await shot('row2b-landed');
    const good = before.found && before.imgs.length > 0 && !before.pathy && after.found && after.imgs.length > 0 && !after.pathy && landed.length === 1;
    row('2b', good ? 'SEEN' : 'WRONG', 'busy ferret: picture on the queue page, after the edit, landed once', `before ${JSON.stringify(before).slice(0, 180)} | after ${JSON.stringify(after).slice(0, 180)} | landed rows ${landed.length} | chat ${JSON.stringify(chat).slice(0, 200)} | NOTE the stand-in writes text only, so the picture inside the landed transcript row cannot be seen in this rig`);
  });

  // ROW 3: the agenda from the chat: it lies OVER the chat; Escape and Back close one thing at a time
  if (want('3')) await rowRun('3', async () => {
    await gotoPage(chatUrl());
    const state = async (what: string) => {
      const s = await page.evaluate(() => ({ url: location.pathname, dialogs: document.querySelectorAll('[role="dialog"], [data-overlay]').length, composer: !!document.querySelector('.fy-composer'), text: document.body.innerText.replace(/\s+/gu, ' ').slice(0, 160) }));
      say('NOTE', 'row 3 ' + what, JSON.stringify(s));
      return s;
    };
    const s0 = await state('chat before');
    await page.getByText(/^Agenda/u).first().click({ timeout: 8_000 });
    await sleep(2_000);
    const s1 = await state('agenda opened from the chat');
    await shot('row3-agenda-over-chat');
    await page.locator('[data-agenda-row], [role="listitem"], li').filter({ hasText: /blanket|music|gnome/iu }).first().click({ timeout: 8_000 }).catch(async () => { await page.getByText(/blanket|music|gnome/iu).first().click({ timeout: 8_000 }); });
    await sleep(1_500);
    const s2 = await state('an item opened');
    await page.keyboard.press('Escape');
    await sleep(1_200);
    const s3 = await state('after Escape 1');
    await page.keyboard.press('Escape');
    await sleep(1_200);
    const s4 = await state('after Escape 2');
    await page.getByText(/^Agenda/u).first().click({ timeout: 8_000 });
    await sleep(1_500);
    await page.getByText(/blanket|music|gnome/iu).first().click({ timeout: 8_000 });
    await sleep(1_500);
    await page.goBack();
    await sleep(1_200);
    const s5 = await state('after Back 1');
    await page.goBack();
    await sleep(1_200);
    const s6 = await state('after Back 2');
    const over = s1.url.includes('/chat') && s1.composer && s1.dialogs > 0;
    const oneByOne = s3.dialogs === 0 && s3.url.includes('/chat') && s4.url === s3.url && s5.dialogs === 0 && s5.url.includes('/chat');
    row('3', over && oneByOne ? 'SEEN' : 'WRONG', 'the agenda lies OVER the chat (url stays the chat, a dialog is open); opening an item stays in the same overlay (url /agenda/<ferret>/A..); ONE Escape closes it, a second Escape does nothing more; Back closes it once and stays on the chat', JSON.stringify({ s0, s1, s2, s3, s4, s5, s6 }).slice(0, 640));
  });

  // ROW 4: answer an item (a choice, then one with own text): the answer goes at once, the next item opens; in the chat a reply CARD
  if (want('4')) await rowRun('4', async () => {
    await gotoPage(agendaUrl());
    await openItem('picnic blanket');
    const t0 = Date.now();
    await page.getByRole('button', { name: 'Green' }).first().click({ timeout: 8_000 });
    await sleep(1_500);
    const next = await bodyText();
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    await shot('row4-after-choice');
    say('NOTE', 'row 4 page 1.5 s after the choice', next.slice(0, 300));
    await openAgenda();
    await openItem('Name the garden gnome');
    const box = page.locator('[data-ask-reply] textarea, [data-ask-reply] [contenteditable="true"], [data-ask-reply] [role="textbox"]').first();
    await box.click();
    await page.keyboard.type('Gnome Gnorbert the Brave');
    await page.getByRole('button', { name: /^send|^reply|^answer/iu }).first().click({ timeout: 8_000 });
    await sleep(2_500);
    await gotoPage(chatUrl(), 6_000);
    const chatRows = await page.evaluate(() => Array.from(document.querySelectorAll('[data-transcript-kind="user"]')).filter(e => /blanket|gnome|Gnorbert|Green/iu.test((e as HTMLElement).innerText)).map(e => ({ board: e.hasAttribute('data-board-press'), text: (e as HTMLElement).innerText.replace(/\s+/gu, ' ').slice(0, 200) })));
    await shot('row4-chat');
    const plainCaret = chatRows.filter(r => /\^A\d+/u.test(r.text) && !/^You said: (Reply|Answered)/u.test(r.text));
    row('4', plainCaret.length === 0 && chatRows.length > 0 ? 'SEEN' : 'WRONG', 'answers in the chat as cards, never "^A.." as plain text; the choice took ' + secs + ' s to move on', JSON.stringify(chatRows).slice(0, 600) + ' | NOTE a choice answer is two lines; my stand-in claude writes two transcript rows for it, which can show plain text in THIS rig');
  });

  // ROW 4b: an answer with own text AND a small picture: the card with title, answer and the picture itself
  if (want('4b')) await rowRun('4b', async () => {
    await raise('c4', 'Draw the garden gate', { why: 'The gate needs a picture.', premise: 'A sign is being made.', context: 'A sketch is enough.', howToResolve: 'Describe it and send a sketch.', ask: { kind: 'open-question' } });
    await gotoPage(agendaUrl());
    await openItem('Draw the garden gate');
    const box = page.locator('[data-ask-reply] textarea, [data-ask-reply] [contenteditable="true"], [data-ask-reply] [role="textbox"]').first();
    await box.click();
    await page.keyboard.type('A wooden gate with a round top');
    const controls = await page.evaluate(() => ({ files: document.querySelectorAll('input[type="file"]').length, inReply: document.querySelectorAll('[data-ask-reply] input[type="file"]').length, buttons: Array.from(document.querySelectorAll('[data-ask-reply] button, [data-ask-reply] [role=button], [aria-label*="photo" i], [aria-label*="Attach" i], [aria-label*="picture" i]')).map(b => ((b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '')).trim().replace(/\s+/gu, ' ').slice(0, 40)).slice(0, 14) }));
    say('NOTE', 'row 4b the controls near the answer box', JSON.stringify(controls));
    if (controls.files === 0) { await shot('row4b-no-control'); row('4b', 'NOT SEEN', 'the answer box offers no picture control the rig could find (no file input on the page)', JSON.stringify(controls)); return; }
    const fileInput = page.locator('[data-ask-reply] input[type="file"], input[type="file"]').first();
    await fileInput.setInputFiles({ name: 'gate.png', mimeType: 'image/png', buffer: TINY_PNG });
    await sleep(1_000);
    await shot('row4b-typed');
    const sends = await page.getByRole('button', { name: /^send/iu }).evaluateAll(bs => bs.map(b => (b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '') + '|disabled=' + String((b as HTMLButtonElement).disabled)));
    say('NOTE', 'row 4b the Send buttons on the page', sends.join(' ; '));
    await page.getByRole('button', { name: /^send/iu }).first().click({ timeout: 8_000 });
    const refusedWords = /An answer is words only[^.]*\.[^.]*\./u.exec(await bodyText())?.[0] ?? '';
    const keep = await page.evaluate(() => { const box = document.querySelector('.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"], .fy-composer-input-layer [role="textbox"], .fy-composer textarea') as (HTMLTextAreaElement & HTMLElement) | null; return { words: box === null ? 'NO BOX' : (box.value ?? box.innerText ?? '').replace(/\s+/gu, ' '), itemOpen: /Draw the garden gate/u.test(document.body.innerText), fileChipStays: /gate\.png/u.test(document.body.innerText), url: location.pathname.slice(-40) }; });
    say('NOTE', 'row 4b after the refusal: words in the box, item open, file chip', JSON.stringify(keep));
    say('NOTE', 'row 4b the words under the box right after Send', refusedWords === '' ? '(none)' : refusedWords);
    for (const s of [5, 20, 35]) { await sleep(s === 5 ? 5_000 : 15_000); await queueDump(`row 4b ${s === 5 ? 5 : s === 20 ? 20 : 55} s after the answer`); say('NOTE', `row 4b the page ${s === 5 ? 5 : s === 20 ? 20 : 55} s after the answer`, (await chatUserRows()) + ' || ' + (await bodyText()).slice(0, 300)); await shot('row4b-after-' + s); }
    say('NOTE', 'row 4b what the ferret got', (await ferretRows()).slice(-4).join(' || ').slice(0, 600));
    // the way the red sentence names: the same picture and words, but as a MESSAGE ("Not about <item>: send a plain message")
    let viaMessage = 'not tried';
    if (refusedWords !== '') {
      const plain = page.locator('[aria-label^="Not about"], [title^="Not about"]').first();
      say('NOTE', 'row 4b the plain-message control', String(await plain.count()) + ' ' + (await plain.evaluate(b => (b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '')).catch(() => '?')));
      say('NOTE', 'row 4b the plain-message control is a', await plain.evaluate(b => `${b.tagName} role=${b.getAttribute('role')} pressed=${b.getAttribute('aria-pressed')} checked=${b.getAttribute('aria-checked')}`).catch(() => 'not found'));
      say('NOTE', 'row 4b the plain-message control box', JSON.stringify(await plain.evaluate(b => { const r = b.getBoundingClientRect(); const s = getComputedStyle(b); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), vis: s.visibility, disp: s.display, op: s.opacity, parent: (b.parentElement?.outerHTML ?? '').slice(0, 260) }; }).catch(() => 'not found')));
      await plain.click({ timeout: 5_000, force: true }).catch(() => undefined);
      await sleep(500);
      say('NOTE', 'row 4b the plain-message control after the press', await plain.evaluate(b => `role=${b.getAttribute('role')} pressed=${b.getAttribute('aria-pressed')} checked=${b.getAttribute('aria-checked')}`).catch(() => 'not found'));
      await sleep(1_000);
      say('NOTE', 'row 4b after the plain-message control', (await bodyText()).slice(-400));
      await shot('row4b-plain-message-mode');
      await page.getByRole('button', { name: /^send/iu }).first().click({ timeout: 6_000 }).catch(() => undefined);
      await sleep(6_000);
      await queueDump('row 4b 6 s after sending it as a message');
      viaMessage = await chatUserRows();
      say('NOTE', 'row 4b the chat after sending it as a message', viaMessage);
      if (!/gate/u.test(viaMessage)) {
        // the person's own way: close the item, the words and the file stay in the chat's box; press Send there
        await page.keyboard.press('Escape'); await sleep(1_500);
        say('NOTE', 'row 4b after closing the item: words in the box and file chip', JSON.stringify(await page.evaluate(() => ({ url: location.pathname.slice(-30), box: ((document.querySelector('.fy-composer textarea, .fy-composer-input-layer textarea, [role=textbox]') as HTMLTextAreaElement | null)?.value ?? '?'), chip: /gate\.png/u.test(document.body.innerText) }))));
        await shot('row4b-item-closed');
        await page.getByRole('button', { name: /^send/iu }).first().click({ timeout: 6_000 }).catch(() => undefined);
        await sleep(7_000);
        await queueDump('row 4b 7 s after Send in the chat, item closed');
        await gotoPage(chatUrl(), 6_000);
        viaMessage = 'closing the item then Send: ' + (await chatUserRows());
        say('NOTE', 'row 4b the chat after closing the item and sending', viaMessage);
        await shot('row4b-as-message');
      }
    }
    const look = async (when: string) => {
      await gotoPage(chatUrl(), 6_000);
      const r = await page.evaluate(() => { const e = Array.from(document.querySelectorAll('[data-transcript-kind="user"]')).filter(x => /garden gate|wooden gate|gate/iu.test((x as HTMLElement).innerText)).at(-1) as HTMLElement | undefined; return e === undefined ? { found: false } : { found: true, imgs: e.querySelectorAll('img').length, text: e.innerText.replace(/\s+/gu, ' ').slice(0, 220), pathy: /\.(png|jpe?g)\b|\/state\/|\/tmp\/|attachments\//iu.test(e.innerText) }; });
      say('NOTE', 'row 4b ' + when, JSON.stringify(r));
      await shot('row4b-' + when.replace(/\W+/gu, '-'));
      return r as { found: boolean; imgs?: number; pathy?: boolean };
    };
    const a = await look('first look'); const b = await look('after loading the page anew');
    const ok = (x: { found: boolean; imgs?: number; pathy?: boolean }) => x.found && (x.imgs ?? 0) > 0 && x.pathy !== true;
    row('4b', refusedWords !== '' ? (keep.words.includes('wooden gate') && keep.itemOpen ? 'SEEN' : 'WRONG') : ok(a) && ok(b) ? 'SEEN' : 'WRONG', refusedWords === '' ? 'reply card with title, answer and the picture' : 'an answer with a picture is refused with a clear sentence, as on LIVE: "' + refusedWords + '"; nothing sent; as a plain message instead: ' + viaMessage.slice(0, 300) + ' | after the refusal: ' + JSON.stringify(keep), JSON.stringify({ a, b }));
  });

  // ROW 5: the ferret updates the same item and ticks something off: it stays asleep; a NEW question comes back
  if (want('5')) await rowRun('5', async () => {
    const q = await world.adminCall('GET', '/v1/questions');
    say('NOTE', 'row 5 open questions now', q.text.slice(0, 300));
    const mine = ids.c3 ?? ids.c1;
    const edit = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'edit', id: mine, why: 'Rewritten words from the ferret, same question.' });
    say('NOTE', 'row 5 the ferret edits the answered item', `${edit.status} ${edit.text.slice(0, 240)}`);
    const tick = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'progress', id: mine, step: 0, done: true });
    say('NOTE', 'row 5 the ferret ticks a step', `${tick.status} ${tick.text.slice(0, 240)}`);
    await sleep(5_000);
    await gotoPage(agendaUrl());
    const asleep = !(await bodyText()).includes('Name the garden gnome');
    await shot('row5-after-edit');
    await raise('c5', 'Pick the lantern colour', { why: 'The boat needs a lantern.', premise: 'Night sailing is planned.', context: 'Only colour is open.', howToResolve: 'Which colour?', ask: { kind: 'multiple-choice', options: [{ label: 'Red' }, { label: 'Teal' }] } });
    await sleep(3_000);
    await gotoPage(agendaUrl());
    const back = (await bodyText()).includes('Pick the lantern colour');
    await shot('row5-new-question');
    row('5', asleep && back ? 'SEEN' : 'WRONG', 'answered item stays asleep after the ferret edits/ticks it; a NEW question comes', `asleep=${asleep} newQuestionShown=${back} edit=${edit.status} tick=${tick.status}`);
  });

  // ROW 6: a topic exists, no item is open: the agenda counts 0
  if (want('6')) await rowRun('6', async () => {
    const t = await world.adminCall('GET', '/v1/topics');
    say('NOTE', 'row 6 topics', `${t.status} ${t.text.slice(0, 300)}`);
    await gotoPage(agendaUrl());
    say('NOTE', 'row 6 agenda page', (await bodyText()).slice(0, 300));
    row('6', 'NOT SEEN', 'needs every item answered first and a topic left standing; read the NOTE lines above (topics list and the agenda head)', `topics HTTP ${t.status}`);
  });

  // ROW 8: runtime with a working login: its real name, never "Claude · Sign in"
  if (want('8')) await rowRun('8', async () => {
    await gotoPage(`${base()}/new`, 4_000);
    const chooser = await bodyText();
    say('NOTE', 'row 8 the New ferret page', chooser.slice(0, 900));
    await shot('row8-new-ferret');
    const chooser2 = await chooserText();
    say('NOTE', 'row 8 after opening the chooser', chooser2.slice(0, 900));
    await shot('row8-chooser-open');
    await gotoPage(`${base()}/settings`, 3_000);
    await page.getByText(/Agents and tools/u).last().click({ timeout: 4_000 }).catch(() => undefined);
    await sleep(2_000);
    const settings = await bodyText();
    say('NOTE', 'row 8 Settings, Agents and tools', settings.slice(0, 900));
    await shot('row8-settings');
    const all = chooser + ' ' + chooser2 + ' ' + settings;
    const bad = /Claude\s*[·•.-]\s*Sign in/iu.test(all);
    const names = /claude-default|Claude Code|claude/iu.test(all);
    row('8', bad ? 'WRONG' : names ? 'SEEN' : 'NOT SEEN', bad ? '"Claude · Sign in" stands somewhere' : names ? 'a runtime name stands with no "Claude · Sign in" on the New ferret page, the chooser or Settings' : 'no runtime name found on the pages I read; see the NOTE lines', all.slice(0, 200));
  });

  // ROW 9: add a login and a runtime in a second window; the first window shows it with no reload
  if (want('9')) await rowRun('9', async () => {
    await gotoPage(`${base()}/new`, 4_000);
    const before = await chooserText();
    say('NOTE', 'row 9 the chooser before', before.slice(-500));
    await page.keyboard.press('Escape');
    const put = async (path: string, text: string) => {
      const cur = await world.adminCall('GET', `/v1/config/file?path=${encodeURIComponent(path)}`);
      let etag: string | undefined; try { etag = (JSON.parse(cur.text) as { etag?: string }).etag; } catch { /* new file */ }
      return await world.adminCall('PUT', '/v1/config/file', { path, text, ...(etag === undefined ? {} : { etag }) });
    };
    const l = await put('logins/walk2.yaml', 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:BN_TALK_TOKEN}\n');
    const r = await put('runtimes/walk2-rt.yaml', 'login: walk2\nprofile: plain\n');
    say('NOTE', 'row 9 the second window adds a login and a runtime', `login ${l.status}, runtime ${r.status}`);
    const st = await world.adminCall('GET', '/v1/config/status');
    try { for (const held of ((JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [])) if (/walk2/u.test(held.path)) await world.adminCall('POST', '/v1/config/confirm', { path: held.path, etag: held.etag }); } catch { /* nothing held */ }
    await sleep(12_000);
    const after = await chooserText();
    say('NOTE', 'row 9 the chooser after, same window, no reload', after.slice(-500));
    await shot('row9-first-window');
    const needs = (t: string) => /(\d+) needs? setup/iu.exec(t)?.[1] ?? '?';
    await gotoPage(`${base()}/new`, 5_000);
    const anew = await bodyText();
    say('NOTE', 'row 9 after loading the page anew', anew.slice(0, 700));
    const liveCount = needs(before) !== needs(after) && needs(after) !== '?';
    const shown = (/walk2/iu.test(after) && !/walk2/iu.test(before)) || liveCount;
    row('9', shown ? 'SEEN' : 'WRONG', 'the new runtime walk2-rt shows in the OPEN first window without loading the page (chooser)', `runtime tile says "${needs(before)} need setup" before, "${needs(after)}" in the SAME open window 12 s after (no reload), "${needs(anew)}" after loading anew; the name walk2 stands there: ${/walk2/iu.test(after)}; login HTTP ${l.status}, runtime HTTP ${r.status}; the rig login uses an environment token, so no runtime can START and the tile only counts it`);
  });

  // ROW 10: the list of tools with Chrome missing: Chrome and Antigravity with what they are for and one press to install (NOT pressed)
  if (want('10')) await rowRun('10', async () => {
    await gotoPage(`${base()}/settings/onboarding/tools`, 5_000);
    const t = await bodyText();
    say('NOTE', 'row 10 Computer tools (Settings, onboarding/tools)', t.slice(0, 2200));
    const btn = await page.evaluate(() => Array.from(document.querySelectorAll('button, a')).map(b => (b.textContent ?? '').trim().replace(/\s+/gu, ' ').slice(0, 40)).filter(x => /install|chrome|antigravity|check/iu.test(x)));
    say('NOTE', 'row 10 the buttons about tools', btn.join(' ; '));
    await shot('row10-tools');
    const installs = await page.getByRole('button', { name: /install/iu }).count();
    row('10', /Chrome/u.test(t) && /Antigravity/u.test(t) && installs > 0 ? 'SEEN' : /Chrome|Antigravity/u.test(t) ? 'WRONG' : 'NOT SEEN', 'Chrome and Antigravity listed with what they are for and an Install button (not pressed)', `install buttons ${installs}; ${t.slice(0, 500)}`);
  });

  // ROW 11: two computers, one switched off: needs a second linked computer
  row('11', 'NOT SEEN', 'needs a second linked computer that is switched off; my rig has one daemon and no linked second machine');

  // ROW 17: open a "Got it" item at 390 and 1280: nothing below the answer, button not too tall, full width, "What changed" moved away
  if (want('17')) await rowRun('17', async () => {
    await raise('gi', 'The kettle is on', { kind: 'info', why: 'Tea is ready.', premise: 'The kettle clicked off.', context: 'Nothing is needed.', howToResolve: 'Nothing to decide.' });
    for (const [w, h] of [[390, 844], [1280, 800]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await gotoPage(agendaUrl());
      await page.getByRole('button', { name: /^Updates/u }).first().click({ timeout: 4_000 }).catch(() => undefined);
      await sleep(800);
      await openItem('The kettle is on');
      await shot(`row17-${w}`);
      say('NOTE', `row 17 the whole item at ${w}`, await bodyText());
      const m = await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button')).find(x => /^got it/iu.test((x.textContent ?? '').trim())) as HTMLElement | undefined; const r = b?.getBoundingClientRect(); return { text: document.body.innerText.replace(/\s+/gu, ' ').slice(0, 600), buttonH: r === undefined ? -1 : Math.round(r.height), buttonW: r === undefined ? -1 : Math.round(r.width), vw: window.innerWidth }; });
      const t = m.text;
      const bad = /After you reply: Nothing more|Or answer in your own words below|What changed/u.test(t);
      row('17', bad || m.buttonH < 0 || m.buttonH > 64 ? 'WRONG' : 'SEEN', `Got it item at ${w} wide`, `buttonH ${m.buttonH}px, buttonW ${m.buttonW}px of ${m.vw}; leftover words: ${bad ? 'YES' : 'none'}; ${t.slice(0, 260)}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
  });

  // ROW 18: "Later" where the ferret refuses it: said ONCE on its row (needs the item to refuse Later)
  if (want('18')) await rowRun('18', async () => {
    await gotoPage(agendaUrl());
    row('18', 'NOT SEEN', 'I found no way to make the daemon refuse Later on an item in this rig (the refusal exists only while a round attempt is out); the plain Later press on a normal item is the agenda walk row put-off', '');
  });

  // ROW 19: "What is left" of a login made in the terminal: a number or "Not known yet", never 0 (first page, 390 and 1280)
  if (want('19')) await rowRun('19', async () => {
    const put = async (path: string, text: string) => {
      const cur = await world.adminCall('GET', `/v1/config/file?path=${encodeURIComponent(path)}`);
      let etag: string | undefined; try { etag = (JSON.parse(cur.text) as { etag?: string }).etag; } catch { /* new file */ }
      return await world.adminCall('PUT', '/v1/config/file', { path, text, ...(etag === undefined ? {} : { etag }) });
    };
    await skipSetup();
    const made = [];
    for (const name of ['termlogin', 'termlogin2']) {
      made.push((await put(`logins/${name}.yaml`, 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:BN_TALK_TOKEN}\n')).status);
      made.push((await put(`runtimes/${name}-rt.yaml`, `login: ${name}\nprofile: plain\n`)).status);
    }
    const st = await world.adminCall('GET', '/v1/config/status');
    try { for (const held of ((JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [])) if (/termlogin/u.test(held.path)) await world.adminCall('POST', '/v1/config/confirm', { path: held.path, etag: held.etag }); } catch { /* nothing held */ }
    await sleep(8_000);
    const lg = await world.adminCall('GET', '/v1/logins');
    say('NOTE', 'row 19 the logins as the daemon reads them', lg.text.replace(/\s+/gu, ' ').slice(0, 900));
    const seen: string[] = [];
    let zero = false; let any = false;
    for (const [w, h] of [[390, 844], [1280, 800]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await gotoPage(base(), 9_000);
      await page.mouse.wheel(0, 900);
      await sleep(1_000);
      const t = await bodyText();
      const at = t.search(/What is left|No usage data|Not known yet/iu);
      const snippet = at < 0 ? '(no "What is left" on the first page)' : t.slice(Math.max(0, at - 60), at + 360);
      if (at >= 0) any = true;
      if (/What is left[^.]{0,80}\b0\b(?!\.)/iu.test(t) || /What is left[\s\S]{0,40}\$0(\.00)?\b/iu.test(t)) zero = true;
      const heads = await page.evaluate(() => Array.from(document.querySelectorAll('h1,h2,h3,[role=heading],summary')).map(h => (h.textContent ?? '').trim().replace(/\s+/gu, ' ').slice(0, 40)).join(' ; '));
      say('NOTE', `row 19 Home headings at ${w}`, heads + ' || ' + t.slice(0, 700));
      seen.push(`${w}: ${snippet}`);
      await shot(`row19-${w}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    say('NOTE', 'row 19 first page text near "What is left"', seen.join(' || '));
    row('19', !any ? 'NOT SEEN' : zero ? 'WRONG' : 'SEEN', 'What is left of terminal logins: a number or "Not known yet", never 0', `config HTTP ${made.join(',')}; ${seen.join(' || ')} | NOTE I cannot give a login a made-up answer of the usage read (no stub of the provider's usage page offline): only the "nothing known" case is shown`);
  });

  console.log(`ROW ALL | console errors: ${[...new Set(consoleErrors)].slice(0, 6).join(' ; ')}`);
  expect(true).toBe(true);
});
