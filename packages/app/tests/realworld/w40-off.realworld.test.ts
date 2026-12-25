/**
 * PAGES WITH PLUGINS OFF (hand E): real daemon + real Chrome, one start per combination, throwaway and made-up.
 * FY_PAGES_COMBO = name of the start, FY_PAGES_PLUGINS = text of config/plugins.yaml (written before the first real start).
 * Prints  PAGE <combo> <width> | <path> | <verdict> | <detail>  and saves a JPEG per page in FY_WALK_SHOTS.
 */
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const combo = process.env.FY_PAGES_COMBO ?? 'x';
const shots = process.env.FY_WALK_SHOTS ?? '/tmp/fy-pages-shots';
let world: World;
let page: Page;
let context: BrowserContext;
const errors: string[] = [];
const line = (width: number, path: string, verdict: string, detail = ''): void =>
  console.log(`PAGE ${combo} ${String(width)} | ${path} | ${verdict} | ${detail.replace(/\s+/gu, ' ').slice(0, 500)}`);

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 160));
  });
  page.on('pageerror', e => errors.push(`pageerror: ${e.message.slice(0, 160)}`));
  await page.goto(target.url);
  await page.evaluate(f => {
    window.location.hash = f;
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
  await context?.close().catch(() => undefined);
  await world?.stop().catch(() => undefined);
});



import { requiredSections, triageDepth, type TriageRecord } from '../../../plugins/board/contract/index.ts';
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) => (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const asOwner = (method: string, path: string, body?: unknown) => (world.adminCall as unknown as Call)(method, path, body, '');
const settle = async () => { await page.waitForLoadState('load'); await page.waitForTimeout(2200); };
const dd = (s: string) => s.replace(/fy_daemon_[A-Za-z0-9_-]+/gu, '<d>');
const say = (width: number, what: string, verdict: string, detail: unknown) => line(width, what, verdict, dd(typeof detail === 'string' ? detail : JSON.stringify(detail)));
const dbase = () => world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId);
const view = async () =>
  page.evaluate(() => {
    const visible = (el: Element) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const main = document.querySelector('main') ?? document.body;
    return { url: location.pathname + location.search, text: (main as HTMLElement).innerText.replace(/\s+/gu, ' ').slice(0, 700), buttons: Array.from(main.querySelectorAll('button, [role=button]')).filter(visible).map(b => (b.textContent ?? '').trim().slice(0, 24)).filter(x => x !== '').slice(0, 24), sideways: document.documentElement.scrollWidth > window.innerWidth + 1, agendaWords: (document.body.innerText.replace(/\\s+/gu, ' ').match(/.{0,40}agenda.{0,40}/giu) ?? []).slice(0, 5).join(' ## ') };
  });

const CLEAR = { kind: 'make', size: 'small', clarity: { answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true }, goalUnclear: false }, assumptions: [], discovery: null, risk: { level: 'medium', tags: ['money'] }, emergency: false } as TriageRecord;
const longPlan = (): string =>
  ['# Make spec', ...requiredSections('make', triageDepth(CLEAR)).flatMap(name => ['## ' + name, name === 'Decisions' ? '- as it was [rule]' : Array.from({ length: 6 }, (_, i) => 'Made-up paragraph ' + String(i + 1) + ' of a long plan about the garden badge, with enough words to make the phone scroll and to show whether the buttons stay at the bottom.').join('\n\n'), '']), '## Fits with the open work', '', 'nothing fits: this plan is about a badge of its own', ''].join('\n');

// every visible button of a page, pressed one at a time on a fresh load; "nothing" = no new request, same url, same text
const SKIP = /delete|remove|clear all|stop|end |sign out|log out|revoke|wipe|reset|turn off|disconnect|forget|unpair/iu;
const audit = async (width: number, name: string, path: string) => {
  const requests: string[] = [];
  const onReq = (r: { method: () => string; url: () => string }) => { if (r.method() !== 'GET' || /\/v1\//u.test(r.url())) requests.push(r.method() + ' ' + r.url().replace(/^https?:\/\/[^/]+/u, '').slice(0, 60)); };
  page.on('request', onReq as never);
  try {
    await page.goto(dbase() + path); await settle();
    const labels = (await view()).buttons.filter(l => !SKIP.test(l));
    const quiet: string[] = [];
    const worked: string[] = [];
    for (const label of [...new Set(labels)].slice(0, 14)) {
      await page.goto(dbase() + path); await settle();
      const before = await view();
      requests.length = 0;
      const target = page.getByRole('button', { name: label, exact: false }).first();
      if ((await target.count()) === 0) continue;
      await target.click({ timeout: 4000, trial: false }).catch(() => undefined);
      await page.waitForTimeout(1400);
      const after = await view();
      const changed = after.url !== before.url || after.text !== before.text || requests.length > 0;
      (changed ? worked : quiet).push(label);
    }
    say(width, 'buttons ' + name, quiet.length === 0 ? 'ok' : 'NOTE does nothing: ' + quiet.join(' | '), { pressed: labels.length, worked: worked.join(' | '), quiet: quiet.join(' | ') });
  } catch (e) { say(width, 'buttons ' + name, 'FAIL', e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)); }
  page.off('request', onReq as never);
};

test('waiting on you: plan above the box, the task page, and 40 questions, agenda off, 390', async () => {
  const width = 390;
  await page.setViewportSize({ width, height: 844 });
  { const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string }; await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag }); }
  const taskOf = async (id: string) => JSON.parse((await asOwner('GET', '/v1/board/tasks/' + id)).text) as { task?: { work?: { stage?: string; topic?: { id?: string } } } };
  const openItems = async (topicId: string) => (JSON.parse((await asOwner('GET', '/v1/agendas?topic=' + topicId)).text) as { agendas: { id: string; title: string; state: string }[] }).agendas.filter(a => a.state === 'open');
  // 1) a plan that waits
  const made = await asOwner('POST', '/v1/board/tasks', { kind: 'feature', title: 'Garden badge', assignee: TALK_FERRET, ask: { text: 'Make the garden badge green.', source: 'owner' } });
  const id = (JSON.parse(made.text) as { task: { id: string } }).task.id;
  await asOwner('POST', '/v1/board/tasks/' + id + '/triage', { triage: CLEAR });
  await asOwner('POST', '/v1/board/tasks/' + id + '/stage', { stage: 'spec' });
  const put = await asTalk('PUT', '/v1/board/tasks/' + id + '/spec', { markdown: longPlan() });
  say(width, 'plan written', put.status === 200 ? 'ok' : 'BAD ' + String(put.status), '');
  await page.goto(dbase() + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat'); await settle();
  const chat = await page.evaluate(() => {
    const vis = (el: Element) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const btn = Array.from(document.querySelectorAll('button')).filter(vis).find(b => /^approve/iu.test((b.textContent ?? '').trim()));
    const box = Array.from(document.querySelectorAll('textarea,[contenteditable=true],input[type=text]')).filter(vis).find(e => /message this ferret/iu.test((e.getAttribute('placeholder') ?? '') + (e.getAttribute('aria-label') ?? '') + (e.getAttribute('data-placeholder') ?? '')));
    const bb = btn?.getBoundingClientRect(); const xb = box?.getBoundingClientRect();
    return { approveTop: bb ? Math.round(bb.top) : -1, boxTop: xb ? Math.round(xb.top) : -1, viewport: window.innerHeight, sideways: document.documentElement.scrollWidth > window.innerWidth };
  });
  say(width, 'plan above the message box in the chat', chat.approveTop >= 0 && chat.boxTop > 0 && chat.approveTop < chat.boxTop && !chat.sideways ? 'ok' : 'BAD', chat);
  await page.screenshot({ path: shots + '/' + combo + '-390-plan-chat.jpg', type: 'jpeg', quality: 60 });
  await page.goto(dbase() + '/task/' + encodeURIComponent(id)); await settle();
  const onTask = await page.getByRole('button', { name: /^approve/iu }).count();
  say(width, 'plan on the task page', onTask > 0 ? 'ok has Approve' : 'BAD no Approve', '');
  await page.getByRole('button', { name: /^approve/iu }).first().click({ timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(3500);
  const st = (await taskOf(id)).task?.work?.stage;
  say(width, 'the press starts the work', st === 'work' ? 'ok task at work' : 'BAD stage ' + String(st), '');
  // 2) 40 open questions of several ferrets
  const words = ['amber','birch','cedar','dune','ember','fjord','glade','harbor','iris','juniper','kelp','lagoon','meadow','nectar','orchid','pebble','quartz','reed','spruce','thistle','umber','violet','willow','yarrow','zephyr','alder','bramble','clover','dahlia','elder','fern','gorse','heron','ivy','jasmine','kestrel','lilac','moss','nettle','otter'];
  const actors = [TALK_FERRET, 'ferret-ash', 'ferret-oak', 'ferret-elm', ''];
  const syl = ['ba','ko','mi','ru','te','la','no','si','fe','du','ga','po','vi','ze','chu','bre','sto','kli'];
  const nonsense = (): string => Array.from({ length: 3 }, () => syl[Math.floor(Math.random() * syl.length)]).join('');
  const wrote: { index: number; id: string; who: string }[] = [];
  let refused = 0;
  const topicsOf: Record<string, string[]> = {};
  for (let a = 0; a < actors.length; a++) {
    const who = actors[a]!;
    topicsOf[who] = [];
    for (let k = 0; k < 2; k++) {
      const tp = await (world.adminCall as unknown as Call)('POST', '/v1/topics', { topic: { title: 'Garden ' + words[a * 8 + k] + ' ' + String(a) + String(k), premise: 'About the ' + words[a * 8 + k + 2] + ' beds, ' + String(a) + String(k), context: 'Made up for a walk ' + words[a * 8 + k + 4], tabs: [] } }, who);
      if (tp.status >= 300 && k === 0) say(width, 'topic as ' + (who || 'owner'), 'NOTE status ' + String(tp.status), tp.text.slice(0, 200));
      const tid = (JSON.parse(tp.text) as { id?: string }).id;
      if (tid !== undefined) topicsOf[who]!.push(tid);
    }
  }
  for (let n = 0; n < 40; n++) {
    const who = actors[n % actors.length]!;
    const w1 = words[n]!, w2 = words[(n * 7 + 3) % 40]!, w3 = words[(n * 11 + 5) % 40]!;
    const res = await (world.adminCall as unknown as Call)('POST', '/v1/agendas', { agenda: { title: 'Pick the ' + w1 + ' ' + String(n) + ' ' + nonsense(), topic: (topicsOf[who] ?? [])[n % 2], premise: nonsense() + ' ' + nonsense() + ' ' + w2 + ' ' + nonsense() + ' ' + nonsense() + ' ' + w3 + ' ' + nonsense() + ' ' + nonsense() + ' ' + String(n) + '?', context: nonsense() + ' ' + nonsense() + ' ' + nonsense(), whereWeAre: 'Waiting on the owner ' + nonsense(), rounds: [{ action: { type: 'choice', options: [{ id: 'a', label: 'Use the first one' }, { id: 'b', label: 'Use the second one' }], recommended: 'a', why: 'It is the usual one.' }, after: 'It goes on.' }], links: { tasks: [], artifacts: [] } }, urgency: 1 }, who === '' ? '' : who);
    if (res.status >= 300) { refused += 1; if (refused <= 2) say(width, 'create ' + String(n) + ' as ' + (who || 'owner'), 'NOTE status ' + String(res.status), res.text.slice(0, 200)); continue; }
    const aid = (JSON.parse(res.text) as { id?: string }).id ?? '?';
    wrote.push({ index: n, id: aid, who: who || 'owner' });
  }
  say(width, 'questions made', wrote.length >= 30 ? 'ok ' + String(wrote.length) + ' made, ' + String(refused) + ' refused' : 'BAD only ' + String(wrote.length), JSON.stringify(wrote.reduce((m: Record<string, number>, w) => ({ ...m, [w.who]: (m[w.who] ?? 0) + 1 }), {})));
  // the read itself: all of them, in order, and its time
  const times: number[] = [];
  let last: { questions: { read: { id: string; agenda: { title: string } }; at: string }[]; more: boolean } | undefined;
  for (let r = 0; r < 5; r++) {
    const t0 = Date.now();
    const res = await asOwner('GET', '/v1/questions');
    times.push(Date.now() - t0);
    last = JSON.parse(res.text);
  }
  const got = last?.questions.map(q => q.read.id) ?? [];
  const missing = wrote.filter(w => !got.includes(w.id)).map(w => w.index);
  const order = last?.questions.map(q => (/Pick the \w+ (\d+)/u.exec(q.read.agenda.title)?.[1] ?? 'plan')) ?? [];
  const ats = last?.questions.map(q => q.at) ?? [];
  const sortedDesc = ats.every((a, k) => k === 0 || (ats[k - 1] ?? '') >= a), sortedAsc = ats.every((a, k) => k === 0 || (ats[k - 1] ?? '') <= a);
  say(width, 'GET /v1/questions: all come', missing.length === 0 && got.length >= wrote.length ? 'ok ' + String(got.length) + ' rows, none missing' : 'BAD missing ' + JSON.stringify(missing), 'more=' + String(last?.more));
  say(width, 'GET /v1/questions: order', 'NOTE ' + (sortedDesc ? 'newest first' : sortedAsc ? 'oldest first' : 'unsorted'), 'ORDER ' + order.join(','));
  say(width, 'GET /v1/questions: time ms of 5 reads', 'NOTE', times.join(','));
  // the page
  const t1 = Date.now();
  await page.goto(dbase() + '/asks'); await page.waitForLoadState('load');
  await page.waitForFunction(() => document.querySelectorAll('[data-questions] > *').length >= 30, null, { timeout: 25000 }).catch(() => undefined);
  const shown = await page.evaluate(() => ({ cards: document.querySelectorAll('[data-questions] > *').length, sideways: document.documentElement.scrollWidth > window.innerWidth, h1: document.querySelector('h1')?.textContent ?? '', titles: Array.from(document.querySelectorAll('[data-questions] > *')).slice(0, 4).map(e => (e.textContent ?? '').slice(0, 40)) }));
  say(width, 'the Waiting on you page: cards (' + String(Date.now() - t1) + ' ms to show)', shown.cards >= wrote.length ? 'ok ' + String(shown.cards) : 'BAD ' + String(shown.cards) + ' of ' + String(wrote.length), shown);
  await page.screenshot({ path: shots + '/' + combo + '-390-waiting40.jpg', type: 'jpeg', quality: 60 });
});
