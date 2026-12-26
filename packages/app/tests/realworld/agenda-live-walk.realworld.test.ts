/**
 * LIVE WALK, area 1 (Agenda), at phone size: a person's usual things with the agenda, over a real daemon and a real Chrome.
 * Test-only and throwaway: made-up words, no model, no login, nothing leaves loopback. Findings are printed as text lines:
 *   WALK <n> | PASS|FAIL|NOTE | what | detail
 * and pictures go to FY_WALK_SHOTS (JPEG). Every step is wrapped, so one broken step never hides the next.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readFile } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { requiredSections, triageDepth } from '../../../plugins/board/contract/index.ts';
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

const board = async (): Promise<{ items: Record<string, unknown>[]; resolved: Record<string, unknown>[] }> => {
  const got = JSON.parse((await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda`)).text) as {
    items: Record<string, unknown>[];
    resolved?: Record<string, unknown>[];
  };
  return { items: got.items, resolved: got.resolved ?? [] };
};
const isOpen = async (key: string) => (await board()).items.some(item => item.id === ids[key]);
const resolvedJson = async (key: string): Promise<string> => {
  const found = (await board()).resolved.filter(item => item.id === ids[key]);
  return JSON.stringify(found);
};
const timesResolved = async (key: string) => (await board()).resolved.filter(item => item.id === ids[key]).length;

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false, ...(process.env.FY_WALK_FYD ? { daemonBinary: process.env.FY_WALK_FYD } : {}) });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
  const opts = (...labels: string[]) => ({ kind: 'multiple-choice', options: labels.map(label => ({ label })) });
  await raise('choice', 'Which day for the picnic', {
    howToResolve: 'Which day should the picnic be on?',
    ask: opts('Saturday', 'Sunday'),
    recommendation: { decision: 'Saturday', why: 'the forecast is dry.' },
  });
  await raise('choice2', 'Who brings the lemonade', {
    howToResolve: 'Who should bring the lemonade?',
    ask: opts('Mia', 'Ravi', 'Noor'),
  });
  await raise('perm', 'Let the ferret install the photo tool', { ask: { kind: 'permission' }, howToResolve: 'Allow it?' });
  await raise('perm2', 'Let the ferret delete the old backups', { ask: { kind: 'permission' }, howToResolve: 'Allow it?' });
  await raise('reply', 'What should the tent be called', {
    ask: { kind: 'open-question' },
    howToResolve: 'Give the big tent a name, in your own words.',
  });
  await raise('form', 'Plan the picnic basket', {
    kind: 'form',
    ask: { kind: 'open-question' },
    premise: 'The basket is packed on Friday evening.',
    context: 'The shop closes at six.',
    why: 'The basket needs a list before the shop closes.',
    howToResolve: 'Fill in what you want in the basket.',
    fields: [
      { id: 'drink', type: 'one', label: 'Which drink?', options: [{ label: 'Lemonade' }, { label: 'Tea' }, { label: 'Water' }] },
      { id: 'food', type: 'many', label: 'Which food?', options: [{ label: 'Sandwiches' }, { label: 'Fruit' }, { label: 'Cake' }] },
      { id: 'blanket', type: 'yesno', label: 'Bring a blanket?' },
      { id: 'note', type: 'text', label: 'Anything else?' },
    ],
  });
  await raise('todo', 'Pack the picnic car', {
    kind: 'task',
    premise: 'The car is loaded on Saturday morning.',
    context: 'Three small jobs, in order.',
    why: 'Nothing is packed yet.',
    howToResolve: 'Do these in order, then mark it done.',
    steps: ['Put the blanket in the boot', 'Fill the water bottles', 'Check the tyres'],
  });
  await raise('info', 'The picnic place is booked', { kind: 'info', howToResolve: 'Nothing to decide.' });
  await raise('later', 'Colour for the garden door', {
    howToResolve: 'Which colour?',
    ask: opts('Green', 'Blue'),
  });
  await raise('dbl', 'Pick a game for the afternoon', { howToResolve: 'Which game?', ask: opts('Croquet', 'Frisbee') });
  await raise('off', 'Which hat for the sun', { howToResolve: 'Which hat?', ask: opts('Straw', 'Cap') });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200));
  });
  page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.message.slice(0, 200)}`));
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});

afterAll(async () => {
  await world?.stop();
});

const agendaUrl = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;

/** Closes first-run cards ("Name this machine", banners) the way a person taps them away. */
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

const ferretSaw = async (): Promise<string> => await readFile(world.talk!.transcript.file(), 'utf8').catch(() => '(transcript unreadable)');
/** Every message typed into the ferret, as plain text, newest last. */
const toldFerret = async (): Promise<string[]> => {
  const out: string[] = [];
  for (const line of (await ferretSaw()).split('\n')) {
    try {
      const row = JSON.parse(line) as { type?: string; message?: { content?: { text?: string }[] } };
      if (row.type === 'user') out.push((row.message?.content ?? []).map(part => part.text ?? '').join(' '));
    } catch { /* not a row */ }
  }
  return out;
};

const openAgenda = async (): Promise<void> => {
  await page.goto(agendaUrl());
  await page.waitForLoadState('domcontentloaded');
  await sleep(2_500);
  await tidy();
};

/** C3: the owner's side of the ferret's chat after a press: the CARD, no raw "^A…" text, no plain bubble; and again after loading the page anew. */
const rowsDump = async (what: string, filter = /^/u.source): Promise<void> => {
  const rows = await page.evaluate(src => {
    const re = new RegExp(src, 'iu');
    return Array.from(document.querySelectorAll('[data-transcript-kind]')).map(el => ({
      kind: el.getAttribute('data-transcript-kind'), cls: String((el as HTMLElement).className).slice(0, 140), board: el.hasAttribute('data-board-press'),
      ledger: el.className.toString().includes('ledger') || el.querySelector('[class*="ledger"]') !== null,
      bubble: el.className.toString().includes('bubble') || el.querySelector('[class*="bubble"]') !== null,
      card: el.hasAttribute('data-board-press') || el.querySelector('[data-reply-card],[data-answer-card],[data-board-press]') !== null,
      attrs: Array.from(el.attributes).map(a => a.name).filter(n => n.startsWith('data-')).join(','), text: (el as HTMLElement).innerText.replace(/\s+/gu, ' ').slice(0, 260),
    })).filter(r => re.test(r.text));
  }, filter);
  say('NOTE', 'ROWS ' + what + ' (' + rows.length + ' matching)', rows.map(r => JSON.stringify(r)).join(' || ').slice(0, 3000));
  const q = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/queue`);
  let qm: unknown[] = [];
  try { qm = ((JSON.parse(q.text) as { messages?: { text?: string }[] }).messages ?? []).filter(m => new RegExp(filter, 'iu').test(m.text ?? '')); } catch { /* not json */ }
  say('NOTE', 'QUEUE ' + what, qm.map(m => JSON.stringify(m)).join(' || ').slice(0, 3000));
  const rr = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`);
  let cr: unknown[] = [];
  try { cr = ((JSON.parse(rr.text) as { rows?: { text?: string }[] }).rows ?? []).filter(r => new RegExp(filter, 'iu').test(r.text ?? '')); } catch { /* not json */ }
  say('NOTE', 'CONVERSATION-ROWS ' + what, `HTTP ${rr.status}; ${cr.map(r => JSON.stringify(r)).join(' || ').slice(0, 1800)}`);
};
const chatUrlNow = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`;
/** Sky's three states of ONE answer: just pressed, landed, (and "Not sure it arrived" if it shows). Two answers: words only (one line) and a choice with a note (two lines). */
const freshAnswerStates = async (): Promise<void> => {
  const opts = (...labels: string[]) => ({ kind: 'multiple-choice', options: labels.map(label => ({ label })) });
  const states = async (name: string, filter: string): Promise<void> => {
    await page.goto(chatUrlNow());
    await page.waitForLoadState('domcontentloaded');
    await sleep(1_200);
    await rowsDump(name + ' state 1: right after the press (on its way)', filter);
    await sleep(25_000);
    await page.goto(chatUrlNow());
    await page.waitForLoadState('domcontentloaded');
    await sleep(5_000);
    await rowsDump(name + ' state 2: 25 s later', filter);
  };
  await raise('snack', 'Pick a snack for the walk', { howToResolve: 'Which snack?', ask: opts('Apple', 'Pear') });
  await openAgenda();
  await openItem('Pick a snack');
  const box = page.locator('[data-ask-reply] textarea, [data-ask-reply] [contenteditable="true"], [data-ask-reply] [role="textbox"]').first();
  await box.click();
  await page.keyboard.type('Pear please, the green one');
  await page.getByRole('button', { name: /^send|^reply|^answer/iu }).first().click({ timeout: 8_000 });
  await states('ANSWER A (own words only, one line)', 'snack|Pear please');
  await raise('lantern', 'Choose the lantern colour', { howToResolve: 'Which colour?', why: 'The boat needs a lantern before dark.', premise: 'Night sailing is planned for Friday.', context: 'Only the colour is open.', ask: opts('Crimson', 'Teal') });
  await sleep(5_000);
  await openAgenda();
  await sleep(3_000);
  await openItem('lantern');
  await page.getByRole('button', { name: 'Teal' }).first().click({ timeout: 8_000 });
  await states('ANSWER B (a choice only)', 'lantern|Teal');
  await raise('kite', 'Decide the kite shape', { howToResolve: 'Which shape?', why: 'The kite is for the hill on Sunday.', premise: 'Wind is expected in the afternoon.', context: 'Only the shape is open.', ask: opts('Diamond', 'Box') });
  await sleep(5_000);
  await openAgenda();
  await sleep(3_000);
  await openItem('kite');
  const box2 = page.locator('[data-ask-reply] textarea, [data-ask-reply] [contenteditable="true"], [data-ask-reply] [role="textbox"]').first();
  await box2.click();
  await page.keyboard.type('With a long red tail, please');
  await page.getByRole('button', { name: 'Diamond' }).first().click({ timeout: 8_000 });
  await states('ANSWER C (a choice and a note, two lines)', 'kite|long red tail|Diamond');
};
const chatLook = async (label: string): Promise<void> => {
  if (process.env.WALK_C === '1' && label === 'alive') await freshAnswerStates().catch(async error => { say('FAIL', 'the fresh answers (rig step)', String(error).slice(0, 300)); say('NOTE', 'page at that moment', (await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 900)); await shot('fresh-fail'); });
  const chatUrl = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`;
  // The stand-in writes the ferret's own rows into the transcript the chat reads; one assistant line ('Ready.') is added so the reader has a reply to follow (a rig step, said in the report).
  try { world.talk!.transcript.append(['Ready.']); } catch (e) { say('NOTE', 'C3 rig: could not append the ferret line', String(e).slice(0, 160)); }
  for (let i = 0; i < 12; i += 1) {
    const rows = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`);
    const hasReady = rows.text.includes('Ready.');
    if (i === 0 || hasReady || i === 11) say('NOTE', `C3 the daemon's own reading of the conversation (${label}, try ${i})`, `HTTP ${rows.status}, ${rows.text.length} bytes, has the appended line: ${hasReady}, has the press: ${rows.text.includes('Commit what you changed')}; ${rows.text.slice(0, 500).replace(/\s+/gu, ' ')}`);
    if (hasReady) break;
    await sleep(2_000);
  }
  for (const pass of ['first look', 'after loading the page anew']) {
    await page.goto(chatUrl);
    await page.waitForLoadState('domcontentloaded');
    await sleep(5_000);
    await tidy();
    const body = await page.locator('body').innerText();
    say('NOTE', `C3 rows drawn in the chat (${label}, ${pass})`, `${await page.locator('[data-transcript-kind]').count()} messages drawn`);
    const cards = page.locator('[data-board-press]');
    const n = await cards.count();
    const cardText = n > 0 ? (await cards.last().innerText()).replace(/\s+/gu, ' ').slice(0, 400) : '';
    const raw = /\^A\d+|\[answer to|\[done |\[dismissed|Commit what you changed/u.exec(body)?.[0];
    say(n > 0 && raw === undefined ? 'PASS' : 'FAIL', `C3 ${label}, ${pass}: the chat shows the CARD (${n} card(s)), no raw text`, `card="${cardText}" raw=${raw ?? 'none'}`);
    await rowsDump(`${label} ${pass}`, 'Commit it|picnic|pressed');
    say('NOTE', `C3 ${label}, ${pass}: the chat text`, body.replace(/\s+/gu, ' ').slice(0, 900));
    await shot(`chat-${label}-${pass.startsWith('first') ? 'first' : 'anew'}`);
  }
};

/** The open row/card of one item by its words, wherever it is drawn: the list, or the deck's current card. */
const openItem = async (words: string): Promise<void> => {
  const row = page.getByText(words, { exact: false }).first();
  await row.waitFor({ timeout: 15_000 });
  await row.click();
  await sleep(1_500);
};

test('the agenda at 390 wide', async () => {
  await page.setViewportSize({ width: 390, height: 844 });

  await step('open the agenda and read the list', async () => {
    await openAgenda();
    const text = (await page.locator('body').innerText()).slice(0, 1400);
    say('NOTE', 'what the agenda page says at first look', text);
    const links = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a')).slice(0, 14).map(a => `${a.textContent?.trim().slice(0, 30)} -> ${a.getAttribute('href')}`),
    );
    say('NOTE', 'links on the agenda page', links.join(' ; '));
    const buttons = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button')).slice(0, 24).map(b => (b.textContent ?? b.getAttribute('aria-label') ?? '').trim().slice(0, 28)),
    );
    say('NOTE', 'buttons on the agenda page', buttons.join(' ; '));
    await shot('list');
    const problems = await pageProblems();
    say(problems.length === 0 ? 'PASS' : 'FAIL', 'the list reads cleanly at 390', problems.join(' ; '));
    const open = (await board()).items.length;
    say(open >= 8 ? 'PASS' : 'FAIL', 'the machine holds the raised items', `${open} open`);
  });

  await step('read one item: the words, the recommendation, no raw ids', async () => {
    await openItem('Which day for the picnic');
    await shot('item-choice');
    const text = await page.locator('body').innerText();
    say('NOTE', 'item page words', text.slice(0, 1200));
    for (const need of ['Which day for the picnic', 'Saturday', 'Sunday'])
      if (!text.includes(need)) say('FAIL', 'item page misses words', need);
    const problems = await pageProblems();
    say(problems.length === 0 ? 'PASS' : 'FAIL', 'the item page reads cleanly at 390', problems.join(' ; '));
  });

  await step('answer a choice with one tap', async () => {
    const button = page.locator('[data-answer]').filter({ hasText: 'Sunday' }).first().or(page.getByRole('button', { name: 'Sunday' }).first());
    await button.click({ timeout: 8_000 });
    await sleep(2_500);
    await shot('after-choice');
    say(await isOpen('choice') ? 'FAIL' : 'PASS', 'a pressed choice leaves the open list', `resolved ${await timesResolved('choice')} time(s): ${(await resolvedJson('choice')).slice(0, 220)}`);
    say((await timesResolved('choice')) === 1 ? 'PASS' : 'FAIL', 'the answer was applied exactly once');
    const text = await page.locator('body').innerText();
    say('NOTE', 'what the owner sees after the tap', text.slice(0, 500));
    say('NOTE', 'controls right after the tap', (await page.evaluate(() => Array.from(document.querySelectorAll('button, a')).slice(0, 40).map(b => (b.textContent ?? b.getAttribute('aria-label') ?? '').trim().slice(0, 26))).then(x => x.join(' ; '))));
    await sleep(4_000);
    say((await toldFerret()).some(t => t.includes('Sunday')) ? 'PASS' : 'NOTE', 'the ferret got the answer Sunday', (await toldFerret()).map(t => t.slice(0, 160)).join(' || '));
  });

  await step('allow one permission, refuse another', async () => {
    await openAgenda();
    await openItem('install the photo tool');
    await shot('item-permission');
    await page.getByRole('button', { name: /^(allow|approve|yes)/iu }).first().click({ timeout: 8_000 });
    await sleep(2_000);
    say((await timesResolved('perm')) === 1 && !(await isOpen('perm')) ? 'PASS' : 'FAIL', 'approve answered once', (await resolvedJson('perm')).slice(0, 240));
    await openAgenda();
    await openItem('delete the old backups');
    await page.getByRole('button', { name: /^(deny|reject|no|refuse)/iu }).first().click({ timeout: 8_000 });
    await sleep(2_000);
    say((await timesResolved('perm2')) === 1 && !(await isOpen('perm2')) ? 'PASS' : 'FAIL', 'reject answered once', (await resolvedJson('perm2')).slice(0, 240));
  });

  await step('answer in words', async () => {
    await openAgenda();
    await openItem('What should the tent be called');
    const box = page.locator('[data-ask-reply] textarea, [data-ask-reply] [contenteditable="true"], [data-ask-reply] [role="textbox"]').first();
    await box.click();
    const words = 'The Big Red Tent, with two doors and a flag';
    await page.keyboard.type(words);
    await shot('typed-reply');
    await page.getByRole('button', { name: /^send|^reply|^answer/iu }).first().click({ timeout: 8_000 });
    await sleep(2_500);
    const mine = await resolvedJson('reply');
    say(mine.includes('Big Red Tent') ? 'PASS' : 'FAIL', 'the typed words reached the machine whole', mine.slice(0, 300));
    say((await timesResolved('reply')) === 1 ? 'PASS' : 'FAIL', 'answered once');
    await sleep(3_000);
    say((await toldFerret()).some(t => t.includes('Big Red Tent')) ? 'PASS' : 'NOTE', 'the ferret got the typed words', (await toldFerret()).slice(-2).map(t => t.slice(0, 200)).join(' || '));
  });

  await step('fill in a form and send once', async () => {
    await openAgenda();
    await openItem('Plan the picnic basket');
    await shot('form-empty');
    await page.getByRole('radio', { name: 'Tea' }).first().click({ timeout: 6_000 }).catch(async () => page.getByText('Tea', { exact: true }).first().click());
    await page.getByRole('checkbox', { name: 'Fruit' }).first().click({ timeout: 6_000 }).catch(async () => page.getByText('Fruit', { exact: true }).first().click());
    await page.getByRole('checkbox', { name: 'Cake' }).first().click({ timeout: 6_000 }).catch(async () => page.getByText('Cake', { exact: true }).first().click());
    await page.getByRole('radio', { name: 'Yes' }).first().click({ timeout: 6_000 }).catch(async () => page.getByText('Yes', { exact: true }).first().click());
    const box = page.locator('[data-ask-reply] textarea, [data-form-field] textarea, [data-ask-reply] [role="textbox"]').first();
    await box.click().catch(() => undefined);
    await page.keyboard.type('Napkins please').catch(() => undefined);
    await shot('form-filled');
    const probe = await page.evaluate(() => {
      const send = document.querySelector('[data-form-send]') as HTMLElement | null;
      if (send === null) return undefined;
      const r = send.getBoundingClientRect();
      const vh = window.innerHeight; const vw = window.innerWidth;
      const top = Math.max(r.top, 0); const bottom = Math.min(r.bottom, vh);
      const cx = Math.round((Math.max(r.left, 0) + Math.min(r.right, vw)) / 2); const cy = Math.round((top + bottom) / 2);
      const hit = (x: number, y: number) => { const e = document.elementFromPoint(x, y); return e === null ? 'nothing' : send.contains(e) || e.contains(send) && e === send ? 'SEND' : (e.tagName + (e.getAttribute('aria-label') ? '[' + e.getAttribute('aria-label') + ']' : '') + '.' + String(e.className).slice(0, 40)); };
      const box = document.querySelector('textarea[placeholder], [data-composer], form textarea:last-of-type') as HTMLElement | null;
      const br = box?.getBoundingClientRect();
      return { rect: [r.left, r.top, r.right, r.bottom].map(Math.round), viewport: [vw, vh], visibleHeight: Math.round(Math.max(0, bottom - top)), fullHeight: Math.round(r.height), centre: [cx, cy], hitCentre: hit(cx, cy), hitTopEdge: hit(cx, Math.round(top + 2)), hitBottomEdge: hit(cx, Math.round(bottom - 2)), composer: br === undefined ? null : [br.left, br.top, br.right, br.bottom].map(Math.round) };
    });
    say('NOTE', 'the Send button, measured on the phone, unscrolled', JSON.stringify(probe));
    if (probe !== undefined) {
      await page.touchscreen.tap(probe.centre[0], probe.centre[1]);
      await sleep(2_500);
      const pressed = (await timesResolved('form')) === 1;
      say(pressed ? 'PASS' : 'FAIL', 'Send pressed by a thumb tap where it shows, without scrolling', JSON.stringify({ hit: probe.hitCentre, shownPart: probe.visibleHeight + '/' + probe.fullHeight + ' px' }));
      if (!pressed) await page.locator('[data-form-send]').first().click({ timeout: 8_000 });
    } else await page.locator('[data-form-send]').first().click({ timeout: 8_000 });
    await sleep(1_500);
    const mine = await resolvedJson('form');
    say(/Tea/u.test(mine) && /Fruit/u.test(mine) && /Cake/u.test(mine) ? 'PASS' : 'FAIL', 'every field of the form arrived', mine.slice(0, 500));
    say((await timesResolved('form')) === 1 ? 'PASS' : 'FAIL', 'the form was applied once');
  });

  await step('"Got it" on a notice', async () => {
    await openAgenda();
    await page.getByRole('button', { name: /^Updates/u }).first().click({ timeout: 6_000 }).catch(() => undefined);
    await sleep(1_000);
    await openItem('The picnic place is booked');
    await shot('item-info');
    await page.getByRole('button', { name: 'Got it' }).first().click({ timeout: 8_000 });
    await sleep(2_000);
    say(!(await isOpen('info')) ? 'PASS' : 'FAIL', 'Got it closes the notice', (await resolvedJson('info')).slice(0, 200));
  });

  await step('put an item off until later, take it back, change the hour', async () => {
    await openAgenda();
    await openItem('Colour for the garden door');
    const later = page.getByRole('button', { name: /later|snooze|remind/iu }).first();
    say('NOTE', 'later/snooze control found', String(await later.count()));
    await later.click({ timeout: 8_000 });
    await sleep(1_500);
    await shot('snooze-menu');
    say('NOTE', 'after pressing Later', (await page.locator('body').innerText()).slice(0, 500));
    const hour = page.getByRole('button', { name: /1 hour|in an hour|hour/iu }).first();
    if ((await hour.count()) > 0) await hour.click().catch(() => undefined);
    await sleep(1_500);
    const text = JSON.stringify((await board()).items.filter(item => item.id === ids.later));
    say(/snooz/iu.test(text) ? 'PASS' : 'FAIL', 'the machine holds it as put off', text.slice(0, 260));
  });

  await step('words typed and not sent survive a reload', async () => {
    await openAgenda();
    await openItem('Pick a game for the afternoon');
    const box = page.locator('[data-ask-reply] textarea, [data-ask-reply] [contenteditable="true"], [data-ask-reply] [role="textbox"]').first();
    await box.click({ timeout: 8_000 });
    await page.keyboard.type('Maybe croquet if it is dry');
    await sleep(800);
    await page.reload();
    await sleep(3_000);
    const text = await page.locator('body').innerText();
    await shot('after-reload');
    say(text.includes('Maybe croquet') ? 'PASS' : 'FAIL', 'unsent words are still there after a reload');
  });

  await step('a double tap answers once', async () => {
    const button = page.getByRole('button', { name: 'Frisbee' }).first();
    await button.dblclick({ timeout: 8_000 });
    await sleep(3_000);
    say((await timesResolved('dbl')) === 1 ? 'PASS' : 'FAIL', 'two quick taps = one answer', `${await timesResolved('dbl')} resolved`);
  });

  await step('answer while the computer is off, then it comes back', async () => {
    await openAgenda();
    await openItem('Which hat for the sun');
    world.blackout();
    await sleep(1_000);
    await page.getByRole('button', { name: 'Cap' }).first().click({ timeout: 8_000 });
    await sleep(3_000);
    await shot('answer-offline');
    say('NOTE', 'what the owner sees when the answer cannot go', (await page.locator('body').innerText()).slice(0, 600));
    say(!(await isOpen('off')) ? 'FAIL' : 'PASS', 'the machine has NOT got it yet (it is off)', '');
    world.endBlackout();
    await sleep(15_000);
    await shot('after-back-online');
    say((await timesResolved('off')) === 1 ? 'PASS' : 'FAIL', 'after it is back the answer arrived exactly once', `${await timesResolved('off')} resolved; ${(await resolvedJson('off')).slice(0, 200)}`);
  });

  await step('open the agenda while the computer is off', async () => {
    world.blackout();
    await page.reload().catch(() => undefined);
    await sleep(6_000);
    await shot('open-offline');
    say('NOTE', 'what the owner sees opening the agenda with the computer off', (await page.locator('body').innerText()).slice(0, 600));
    const problems = await pageProblems();
    say(problems.length === 0 ? 'PASS' : 'NOTE', 'offline page', problems.join(' ; '));
    world.endBlackout();
    await sleep(10_000);
  });

  await step('answered items show what was answered', async () => {
    await openAgenda();
    const text = await page.locator('body').innerText();
    await shot('list-after');
    say('NOTE', 'agenda page after the walk', text.slice(0, 900));
    say(text.includes('Saturday') || text.includes('Sunday') ? 'PASS' : 'NOTE', 'the answered choice is shown somewhere on the page');
  });

  await step('a to-do with steps: tick them, mark it done', async () => {
    await openAgenda();
    await openItem('Pack the picnic car');
    await shot('todo-open');
    say('NOTE', 'the to-do page', (await page.locator('body').innerText()).slice(0, 700));
    const boxes = page.getByRole('checkbox');
    say('NOTE', 'checkboxes on the to-do', String(await boxes.count()));
    for (let i = 0; i < (await boxes.count()); i += 1) await boxes.nth(i).click({ timeout: 4_000 }).catch(() => undefined);
    await sleep(800);
    await shot('todo-ticked');
    await page.getByRole('button', { name: /mark as done|^done$/iu }).first().click({ timeout: 8_000 });
    await sleep(2_500);
    say((await timesResolved('todo')) === 1 && !(await isOpen('todo')) ? 'PASS' : 'FAIL', 'Mark as done closes the to-do once', (await resolvedJson('todo')).slice(0, 300));
  });

  await step('change an answer that was already given', async () => {
    await openAgenda();
    await page.getByRole('button', { name: /^Done/u }).first().click({ timeout: 6_000 }).catch(() => undefined);
    await sleep(1_000);
    await shot('done-tab');
    say('NOTE', 'the Done tab', (await page.locator('body').innerText()).slice(0, 600));
    await openItem('Which day for the picnic');
    await shot('done-item');
    say('NOTE', 'the answered item', (await page.locator('body').innerText()).slice(0, 1800));
    say('NOTE', 'buttons on the answered item', (await page.evaluate(() => Array.from(document.querySelectorAll('button')).slice(0, 20).map(b => (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '?').trim().slice(0, 30)))).join(' ; '));
    const change = page.getByRole('button', { name: /change|answer again|undo|reopen/iu }).first();
    say('NOTE', 'a change control found', String(await change.count()));
    await change.click({ timeout: 3_000 }).catch(e => say('FAIL', 'the change control could not be pressed', String(e).split('\n')[0].slice(0, 200)));
    await sleep(1_500);
    await shot('change-open');
    await page.getByRole('button', { name: 'Saturday' }).first().click({ timeout: 8_000 });
    await sleep(3_000);
    const mine = await resolvedJson('choice');
    say(mine.includes('Saturday') ? 'PASS' : 'FAIL', 'the changed answer Saturday is what the machine holds', mine.slice(-300));
    await sleep(3_000);
    say((await ferretSaw()).includes('Saturday') ? 'PASS' : 'NOTE', 'the ferret got the changed answer (its transcript)', (await ferretSaw()).slice(-300));
  });

  await step('a plan item: Approve it on the phone', async () => {
    if (process.env.WALK_PATHFIX === '3') say('NOTE', 'the daemon PATH is set to the harness folder early, minutes before any press', await useHarnessPath());
    const CLEAR = { kind: 'make', size: 'small', clarity: { answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true }, goalUnclear: false }, assumptions: [], discovery: null, risk: { level: 'low', tags: [] }, emergency: false };
    {
      // The daemon of this rig sees ONLY the harness folder on its PATH, which has no git: the Board could not read a change. Give it git (a link inside this walk's own temp folder).
      const fsx = await import('node:fs');
      const tmp = process.env.TMPDIR ?? '/tmp';
      const dirs = fsx.readdirSync(tmp).filter(d => d.startsWith('fy-bn-harness-')).map(d => `${tmp}/${d}`);
      const git0 = Bun.which('git');
      for (const dir of dirs) if (git0 !== null && !fsx.existsSync(`${dir}/git`)) fsx.symlinkSync(git0, `${dir}/git`);
      say('NOTE', 'git linked into the daemon harness folder', `${dirs.length} folder(s)`);
    }
    const found0 = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`);
    const folder0 = /"([^"]*work-talk)"/u.exec(found0.text)?.[1];
    if (folder0 !== undefined) {
      const git = Bun.which('git') ?? 'git';
      const run = (...args: string[]) => Bun.spawnSync([git, '-c', 'user.name=Made Up', '-c', 'user.email=made@up.invalid', '-C', folder0, ...args]);
      run('init', '-q'); await Bun.write(`${folder0}/readme.txt`, 'a made-up folder\n'); run('add', '.'); run('commit', '-qm', 'start');
      say('NOTE', 'the ferret folder is a git folder with one commit', new TextDecoder().decode(run('log', '--oneline').stdout).trim());
    }
    await sleep(2_000);
    const made = await world.adminCall('POST', '/v1/board/tasks', { kind: 'feature', assignee: TALK_FERRET, title: 'Wash the picnic car', ask: { text: 'Wash the picnic car, please.', source: 'owner' } });
    say('NOTE', 'make a task', `${made.status} ${made.text.slice(0, 200)}`);
    const id = (JSON.parse(made.text) as { task: { id: string } }).task.id;
    ids.task = id;
    const tri = await world.adminCall('POST', `/v1/board/tasks/${id}/triage`, { triage: CLEAR });
    say('NOTE', 'triage', `${tri.status} ${tri.text.slice(0, 260)}`);
    if (tri.status !== 200) {
      const tri2 = await world.adminCall('POST', `/v1/board/tasks/${id}/triage`, { triage: CLEAR, loop: { answer: 'no', why: 'a small job, the owner said no loop' } });
      say('NOTE', 'triage again with loop no', `${tri2.status} ${tri2.text.slice(0, 260)}`);
    }
    const st = await world.adminCall('POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec', reason: 'walk' });
    say('NOTE', 'stage spec', `${st.status} ${st.text.slice(0, 160)}`);
    const sections = requiredSections('make', triageDepth(CLEAR as never)) as string[];
    const markdown = ['# Wash the picnic car', ...sections.flatMap(name => ['## ' + name, name === 'Decisions' ? '- as it was [rule]' : name === 'Fits with the open work' ? '- nothing fits: it is the only task here' : 'Made-up words for this small job.'])].join('\n\n');
    const put = await asTalk('PUT', `/v1/board/tasks/${id}/spec`, { markdown });
    say('NOTE', 'the ferret writes the plan', `${put.status} ${put.text.slice(0, 260)}`);
    await openAgenda();
    const text = await page.locator('body').innerText();
    say('NOTE', 'the agenda with a plan waiting', text.slice(0, 700));
    await shot('plan-list');
    await openItem('picnic car');
    await shot('plan-item');
    say('NOTE', 'the plan item', (await page.locator('body').innerText()).slice(0, 1500));
    const problems = await pageProblems();
    say(problems.length === 0 ? 'PASS' : 'FAIL', 'the plan item reads cleanly at 390', problems.join(' ; '));
    say('NOTE', 'plan item: every button', JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('button, [role=button], a')).map(b => ({ t: ((b.textContent ?? '') || (b.getAttribute('aria-label') ?? '')).trim().replace(/\s+/gu, ' ').slice(0, 40), d: (b as HTMLButtonElement).disabled === true, box: (() => { const r = b.getBoundingClientRect(); return r.width > 0 ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null; })() })).filter(x => x.box !== null).slice(0, 40))));
    const appr = page.getByRole('button', { name: /^approve(?! the plan)/iu });
    say('NOTE', 'plan item: how many Approve buttons', String(await appr.count()));
    await appr.first().click({ timeout: 8_000 });
    await sleep(3_000);
    say('NOTE', 'plan item right after the Approve press', (await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 700));
    await shot('plan-after-approve-press');
    const after = await world.adminCall('GET', `/v1/board/tasks/${id}`);
    say('NOTE', 'the task right after the press', after.text.replace(/\s+/gu, ' ').match(/"laneId":"[a-z-]+"/u)?.[0] ?? after.text.slice(0, 200));
    say(/"stage":"(work|doing|done)"/u.test(after.text) ? 'PASS' : 'FAIL', 'Approve moved the task on', after.text.slice(0, 300));
    await shot('plan-approved');
  });

  await step('the job ends with a change not committed: Commit it', async () => {
    const found = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`);
    const folder = /"([^"]*work-talk)"/u.exec(found.text)?.[1];
    say('NOTE', 'the ferret folder', String(folder));
    if (folder === undefined) throw new Error('no folder known');
    await Bun.write(`${folder}/labels.txt`, 'Labels tidied for the walk.\n');
    await raise('result', 'Labels tidied', { kind: 'info', howToResolve: 'Nothing to decide.', why: 'The labels are in one order now.', premise: 'The labels were in three orders.', context: 'Done by the ferret.' });
    const built = await asTalk('POST', `/v1/board/tasks/${ids.task}/stage`, { stage: 'built', reason: 'checked by hand: the labels file is written' });
    say('NOTE', 'the ferret moves its task to built', `${built.status} ${built.text.slice(0, 160)}`);
    const done = process.env.WALK_NO_DONE === '1' ? { status: 0, text: 'NOT SENT: the ferret stays alive' } : await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/signal`, { kind: 'done' });
    say('NOTE', 'the ferret says done', `${done.status} ${done.text.slice(0, 120)}`);
    const t0 = Date.now();
    let seen = false;
    for (let i = 0; i < 24 && !seen; i += 1) {
      await openAgenda();
      for (const tab of [/^Updates/u, /^Needs an answer/u]) {
        await page.getByRole('button', { name: tab }).first().click({ timeout: 2_000 }).catch(() => undefined);
        await sleep(600);
        if (/Commit it|not committed/u.test(await page.locator('body').innerText())) { seen = true; break; }
      }
      if (!seen) await sleep(6_000);
    }
    say(seen ? 'PASS' : 'FAIL', 'an item offers Commit it after the job ended with a change not committed', `${Math.round((Date.now() - t0) / 1000)} s after the done`);
    await shot('result-list');
    if (!seen) say('NOTE', 'the page at the end of the wait', (await page.locator('body').innerText()).slice(0, 700));
    say('NOTE', 'the task and the folder', `${((await world.adminCall('GET', `/v1/board/tasks/${ids.task}`)).text.match(/"laneId":"[a-z]+"/u)?.[0]) ?? '?'} ${new TextDecoder().decode(Bun.spawnSync([Bun.which('git') ?? 'git', '-C', folder, 'status', '--short']).stdout).trim()}`);
    if (seen) {
      say('NOTE', 'the page where Commit it was found', (await page.locator('body').innerText()).slice(0, 900));
      await openItem('Labels tidied').catch(async () => openItem('Done: Wash')).catch(async () => openItem('picnic car')).catch(async () => openItem('Commit it'));
      await shot('result-item');
      const text = await page.locator('body').innerText();
      say('NOTE', 'the result item', text.slice(0, 1200));
      say(/not committed/u.test(text) ? 'PASS' : 'NOTE', 'the item says the change lies in the folder, not committed');
      const problems = await pageProblems();
      say(problems.length === 0 ? 'PASS' : 'FAIL', 'the result item reads cleanly at 390', problems.join(' ; '));
      if (process.env.WALK_PATHFIX === '1') say('NOTE', 'the daemon PATH is set to the harness folder before the first press', await useHarnessPath());
      if (process.env.WALK_OWNERSTOP === '1') {
        // Kirin stops the (alive, idle) ferret BY HAND, then presses Commit it.
        const buttons = async () => (await page.evaluate(() => Array.from(document.querySelectorAll('button, a')).map(b => (b.textContent || b.getAttribute('aria-label') || '?').trim().slice(0, 40)).filter(Boolean))).join(' ; ');
        const stopped = await world.adminCall('POST', `/v1/ferrets/${TALK_FERRET}/stop?how=polite`, { reason: 'the owner stopped it' });
        say('NOTE', 'the owner stops the ferret by hand', `${stopped.status} ${stopped.text.slice(0, 120)}`);
        await sleep(4_000);
        say('NOTE', 'the item page right after the stop', (await page.locator('body').innerText()).slice(0, 1300));
        say('NOTE', 'buttons on the item page (stopped)', await buttons());
        const b0 = (await toldFerret()).length;
        await page.getByRole('button', { name: 'Commit it' }).first().click({ timeout: 8_000 }).catch(e => say('FAIL', 'Commit it could not be pressed', String(e).split('\n')[0].slice(0, 160)));
        await sleep(6_000);
        const afterPress = await page.locator('body').innerText();
        say('NOTE', 'the page after the press on a ferret the owner stopped', afterPress.slice(0, 1500));
        say('NOTE', 'buttons after that press', await buttons());
        await shot('owner-stopped-press');
        say('NOTE', 'agenda list text after that press', await (async () => { await openAgenda(); return (await page.locator('body').innerText()).slice(0, 900); })());
        say((await toldFerret()).slice(b0).filter(t => /Commit what you changed|Commit it/iu.test(t)).length === 0 ? 'PASS' : 'FAIL', 'no order reached the stopped ferret', '');
        // Resume (the owner presses Resume on the ferret's page), then the same press.
        await openItem('Wash the picnic car').catch(() => undefined);
        const rs = await world.adminCall('POST', `/v1/ferrets/${TALK_FERRET}/resume`, {});
        say('NOTE', 'the owner presses Resume', `${rs.status} ${rs.text.slice(0, 160)}`);
        await sleep(8_000);
        await openAgenda();
        await page.getByRole('button', { name: /^Needs an answer/u }).first().click({ timeout: 2_000 }).catch(() => undefined);
        await openItem('Wash the picnic car').catch(async () => openItem('Done:'));
        const b1 = (await toldFerret()).length;
        await page.getByRole('button', { name: 'Commit it' }).first().click({ timeout: 8_000 }).catch(e => say('FAIL', 'second Commit it could not be pressed', String(e).split('\n')[0].slice(0, 160)));
        await sleep(25_000);
        const orders = (await toldFerret()).slice(b1).filter(t => /Commit what you changed|Commit it/iu.test(t));
        say(orders.length === 1 ? 'PASS' : 'FAIL', 'after Resume the same press: orders that reached the ferret', `${orders.length}: ${orders.map(t => t.slice(0, 200)).join(' || ')}`);
        const git = Bun.which('git') ?? 'git';
        const g = (...args: string[]) => new TextDecoder().decode(Bun.spawnSync([git, '-c', 'user.name=Made Up', '-c', 'user.email=made@up.invalid', '-C', folder, ...args]).stdout).trim();
        if (orders.length > 0) { g('add', '-A'); g('commit', '-qm', 'labels tidied'); }
        say('NOTE', 'commits in the folder (the walk played the ferret once because an order came)', g('log', '--oneline').replace(/\n/gu, ' | ') + ' ; status=[' + g('status', '--short') + ']');
        say('NOTE', 'the page at the end', (await (async () => { await openAgenda(); return (await page.locator('body').innerText()).slice(0, 600); })()));
        return;
      }
      const before = (await toldFerret()).length;
      await page.getByRole('button', { name: process.env.WALK_LEAVE === '1' ? 'Leave it' : 'Commit it' }).first().click({ timeout: 8_000 });
      await sleep(5_000);
      const heard = (await toldFerret()).slice(before);
      say(heard.filter(t => /commit/iu.test(t)).length === 1 ? 'PASS' : 'FAIL', 'Commit it pressed once: the ferret was told once', heard.map(t => t.slice(0, 300)).join(' || '));
      for (let k = 0; k < (process.env.WALK_C === '1' ? 6 : process.env.WALK_NO_DONE === "1" ? 2 : 4); k += 1) {
        await sleep(10_000);
        const st = (await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`)).text.match(/"state":"[a-z_]+"/u)?.[0];
        const rows = (await toldFerret()).slice(before).filter(t => /commit/iu.test(t));
        say('NOTE', `+${(k + 1) * 10} s after the press: the ferret is ${st}; commit lines it was told: ${rows.length}`, rows.map(t => t.slice(0, 300)).join(' || '));
      }
      {
        const fsx = await import('node:fs');
        const hist = `${world.daemon.home}/state/ferrets/${TALK_FERRET}/history.jsonl`;
        const lines = fsx.existsSync(hist) ? fsx.readFileSync(hist, 'utf8').split('\n').filter(l => /commit/iu.test(l)).slice(-4) : ['(no history file at ' + hist + ')'];
        {
          const rs = (await board()).resolved.filter(item => /Wash the picnic car/u.test(JSON.stringify(item)));
          say('NOTE', 'the Board result item as the machine holds it', JSON.stringify(rs).slice(0, 560));
          const h = fsx.existsSync(hist) ? fsx.readFileSync(hist, 'utf8').split('\n').filter(Boolean).slice(-8).map(l => l.slice(0, 110)) : [];
          say('NOTE', 'the last lines of the ferret history', h.join(' || '));
        }
        {
          const t = await world.adminCall('GET', `/v1/board/tasks/${ids.task}`);
          const notes = JSON.stringify(JSON.parse(t.text), (k, v) => (typeof v === 'string' && v.length > 300 ? v.slice(0, 300) : v));
          console.log('WALK DUMP task | ' + notes.slice(0, 5000));
          const hs = await world.adminCall('GET', `/v1/board/tasks/${ids.task}/history`);
          console.log('WALK DUMP task history | ' + hs.status + ' ' + hs.text.slice(0, 3000));
          const dir = `${world.daemon.home}/state/ferrets/${TALK_FERRET}`;
          for (const f of ['ferret.json', 'causes.jsonl']) console.log('WALK DUMP ' + f + ' | ' + (fsx.existsSync(`${dir}/${f}`) ? fsx.readFileSync(`${dir}/${f}`, 'utf8').slice(0, 3500).replace(/\n/gu, ' // ') : '(none)'));
          const { execSync } = await import('node:child_process');
          let logs = '';
          try { logs = execSync(`grep -rhaI -i "a board message for\\|not delivered\\|board message" ${world.daemon.home}/logs ${world.daemon.home}/state/logs 2>/dev/null | head -12`, { encoding: 'utf8' }); } catch { logs = '(no matching lines)'; }
          console.log('WALK DUMP daemon log lines | ' + logs.replace(/\n/gu, ' // ').slice(0, 3000));
        }
        say('NOTE', 'the ferret history lines about commit', lines.map(l => l.slice(0, 300)).join(' || '));
        const q = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/queue`);
        const msgs = ((JSON.parse(q.text) as { messages?: { text: string; state: string; stateAt?: string; enqueuedAt: string }[] }).messages ?? []);
        say('NOTE', 'the ferret queue: messages about commit', JSON.stringify(msgs.filter(m => /commit/iu.test(m.text)).map(m => ({ text: m.text.slice(0, 160), state: m.state, at: m.enqueuedAt }))));
        say('NOTE', 'the ferret queue: states of all', JSON.stringify(msgs.map(m => m.state)));
      }
      await shot('result-pressed');
      if (process.env.WALK_C === '1' && process.env.WALK_NO_DONE === '1') {
        // C2: the stand-in program makes no commit by itself: the walk plays the ferret once, only if exactly one order came.
        const git = Bun.which('git') ?? 'git';
        const g = (...args: string[]) => new TextDecoder().decode(Bun.spawnSync([git, '-c', 'user.name=Made Up', '-c', 'user.email=made@up.invalid', '-C', folder, ...args]).stdout).trim();
        const logBefore = g('log', '--oneline').replace(/\n/gu, ' | ');
        const statusBefore = g('status', '--short');
        const orders = (await toldFerret()).slice(before).filter(t => /Commit what you changed|Commit it/iu.test(t));
        if (orders.length === 1) { g('add', '-A'); g('commit', '-qm', 'labels tidied'); }
        say('NOTE', 'C2 git before the commit', 'log=[' + logBefore + '] status=[' + statusBefore + ']');
        say(g('show', '--stat', '--format=%h %s', 'HEAD').includes('labels.txt') ? 'PASS' : 'FAIL', 'C2 the commit is there and the file is in it (made by the walk playing the ferret, the stand-in cannot commit itself)', 'log=[' + g('log', '--oneline').replace(/\n/gu, ' | ') + '] status=[' + g('status', '--short') + ']');
        await chatLook('alive');
      }
      if (process.env.WALK_NO_DONE !== '1') {
        // Samantha's sha: the press on a STOPPED ferret. What does the owner see? Does an item "Not heard" come back?
        const textNow = async (tab?: RegExp) => { await openAgenda(); if (tab) { await page.getByRole('button', { name: tab }).first().click({ timeout: 2_000 }).catch(() => undefined); await sleep(600); } return await page.locator('body').innerText(); };
        say('NOTE', 'after the press, Needs an answer', (await textNow(/^Needs an answer/u)).slice(0, 700));
        say('NOTE', 'after the press, Updates', (await textNow(/^Updates/u)).slice(0, 700));
        let heardAgain = false;
        for (let i = 0; i < 12 && !heardAgain; i += 1) { for (const tab of [/^Needs an answer/u, /^Updates/u]) { if (/Not heard/iu.test(await textNow(tab))) { heardAgain = true; break; } } if (!heardAgain) await sleep(5_000); }
        say(heardAgain ? 'PASS' : 'NOTE', 'an item "Not heard" came back with Commit it and Leave it', heardAgain ? '' : 'not within about 60 s');
        await shot('not-heard-list');
        if (heardAgain) {
          await openItem('Not heard');
          await shot('not-heard-item');
          say('NOTE', 'the item Not heard', (await page.locator('body').innerText()).slice(0, 1400));
          if (process.env.WALK_PATHFIX === '2') say('NOTE', 'the daemon PATH is set to the harness folder before the resume', await useHarnessPath());
          const rs2 = await world.adminCall('POST', `/v1/ferrets/${TALK_FERRET}/resume`, {});
          say('NOTE', 'the owner resumes the ferret', `${rs2.status} ${rs2.text.slice(0, 120)}`);
          await sleep(6_000);
          const before2 = (await toldFerret()).length;
          await page.getByRole('button', { name: 'Commit it' }).first().click({ timeout: 8_000 }).catch(e => say('FAIL', 'Commit it on the Not heard item could not be pressed', String(e).split('\n')[0].slice(0, 160)));
          await sleep(25_000);
          const orders = (await toldFerret()).slice(before2).filter(t => /Commit what you changed|Commit it/iu.test(t));
          say(orders.length === 1 ? 'PASS' : 'FAIL', 'orders that reached the ferret after the second press', `${orders.length}: ${orders.map(t => t.slice(0, 200)).join(' || ')}`);
          // The stand-in program makes no commit by itself: the walk plays the ferret ONCE, only if an order came.
          const git = Bun.which('git') ?? 'git';
          const g = (...args: string[]) => new TextDecoder().decode(Bun.spawnSync([git, '-c', 'user.name=Made Up', '-c', 'user.email=made@up.invalid', '-C', folder, ...args]).stdout).trim();
          if (orders.length > 0) { g('add', '-A'); g('commit', '-qm', 'labels tidied'); }
          say('NOTE', 'commits in the folder (the walk played the ferret once because an order came)', g('log', '--oneline').replace(/\n/gu, ' | ') + ' ; status=[' + g('status', '--short') + ']');
        }
        if (process.env.WALK_C === '1') await chatLook('stopped');
      }
      say('NOTE', 'the item after the press', (await page.locator('body').innerText()).slice(0, 500));
      await sleep(45_000);
      await openAgenda();
      const again = /Commit it/u.test(await page.locator('body').innerText());
      say(again ? 'FAIL' : 'PASS', 'nothing asks for the commit again 45 s later');
    }
  });

  await step('the same at 1280', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAgenda();
    await shot('list-1280');
    const problems = await pageProblems();
    say(problems.length === 0 ? 'PASS' : 'NOTE', 'the page at 1280', problems.join(' ; '));
  });

  {
    const rows = await toldFerret();
    console.log(`WALK ALL | NOTE | everything typed into the ferret: ${rows.length} row(s)`);
    rows.forEach((row, i) => console.log(`WALK ROW ${i} | ${row.replace(/\s+/gu, ' ').slice(0, 260)}`));
  }
  say(consoleErrors.length === 0 ? 'PASS' : 'NOTE', 'console errors during the walk', [...new Set(consoleErrors)].slice(0, 6).join(' ; '));
  expect(true).toBe(true);
});
