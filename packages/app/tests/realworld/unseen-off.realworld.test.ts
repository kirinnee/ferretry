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

test('needs your look: Leave it open with words, then Accept (agenda off)', async () => {
  const inv = (JSON.parse((await world.adminCall('GET', '/v1/plugins')).text) as { plugins: { id: string; on: boolean }[] }).plugins;
  console.log('PLUGINS ' + combo + ' | ' + inv.filter(p => ['agenda', 'board', 'loops'].includes(p.id)).map(p => p.id + '=' + (p.on ? 'on' : 'OFF')).join(' '));
  const width = 390;
  await page.setViewportSize({ width, height: 844 });
  const stageOf = async (id: string) => (JSON.parse((await asOwner('GET', '/v1/board/tasks/' + id)).text) as { task?: { work?: { stage?: string } } }).task?.work?.stage;
  const made = await asOwner('POST', '/v1/board/tasks', { kind: 'feature', title: 'Change the paint price', assignee: TALK_FERRET, ask: { text: 'Change the paint price to nine.', source: 'owner' } });
  const id = (JSON.parse(made.text) as { task: { id: string } }).task.id;
  const tri = await asOwner('POST', '/v1/board/tasks/' + id + '/triage', { triage: CLEAR });
  const stg = await asOwner('POST', '/v1/board/tasks/' + id + '/stage', { stage: 'spec' });
  const put = await asTalk('PUT', '/v1/board/tasks/' + id + '/spec', { markdown: longPlan() });
  say(width, 'setup: task, triage medium/money, plan', put.status === 200 ? 'ok' : 'FAIL', 'triage ' + String(tri.status) + ' stage ' + String(stg.status) + ' put ' + String(put.status) + ' ' + put.text.slice(0, 200));
  await page.goto(dbase() + '/task/' + encodeURIComponent(id)); await settle();
  const yes = page.getByRole('button', { name: /^approve/iu }).first();
  if ((await yes.count()) > 0) { await yes.click({ timeout: 5000 }); await page.waitForTimeout(3500); }
  say(width, 'plan approved on the task page', (await stageOf(id)) === 'work' ? 'ok at work' : 'BAD stage ' + String(await stageOf(id)), '');
  const built = await asTalk('POST', '/v1/board/tasks/' + id + '/stage', { stage: 'built', reason: 'it is finished' });
  say(width, 'its ferret says built', built.status === 409 ? 'ok refused 409' : 'BAD status ' + String(built.status), built.text.slice(0, 1200));
  const again = await asTalk('POST', '/v1/board/tasks/' + id + '/stage', { stage: 'built', reason: 'it is finished' });
  say(width, 'its ferret says built again', 'NOTE status ' + String(again.status), again.text.slice(0, 1200));
  // (a) the item in the chat and on the task page
  await page.goto(dbase() + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat'); await settle();
  const chat = await view();
  const inChat = /needs your look/iu.test(chat.text) || chat.buttons.some(b => /leave it open/iu.test(b));
  say(width, '(a) the item stands in the chat', inChat ? 'ok' : 'BAD not in the chat', { text: chat.text.slice(0, 500), buttons: chat.buttons });
  await page.screenshot({ path: shots + '/' + combo + '-390-unseen-chat.jpg', type: 'jpeg', quality: 60 });
  await page.goto(dbase() + '/task/' + encodeURIComponent(id)); await settle();
  const tp = await page.evaluate(() => ({ text: document.body.innerText.replace(/\\s+/gu, ' '), buttons: Array.from(document.querySelectorAll('button')).map(b => (b.textContent ?? '').trim()) }));
  say(width, '(a) the item on the task page', /needs your look|nobody else has looked/iu.test(tp.text) || tp.buttons.some(b => /leave it open/iu.test(b)) ? 'ok' : 'NOTE not on the task page', { has: /needs your look/iu.test(tp.text), buttons: tp.buttons.filter(b => /accept|leave/iu.test(b)), tail: tp.text.slice(0, 200) });
  // (b) words + Leave it open, in the chat
  await page.goto(dbase() + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat'); await settle();
  const leave = page.getByRole('button', { name: /leave it open/iu }).first();
  if ((await leave.count()) === 0) say(width, '(b) Leave it open', 'BAD no button', (await view()).buttons);
  else {
    await page.getByPlaceholder(/words with your answer/iu).first().fill('Show me the old price first.');
    await leave.click({ timeout: 5000 }); await page.waitForTimeout(3500);
    const after = await view();
    const read = await asOwner('GET', '/v1/board/tasks/' + id);
    const wordsOnTask = /Show me the old price first/u.test(read.text);
    say(width, '(b) after Leave it open: task stage', (await stageOf(id)) === 'work' ? 'ok stays at work' : 'BAD stage ' + String(await stageOf(id)), '');
    say(width, '(b) the words stand on the task', wordsOnTask ? 'ok' : 'BAD words not on the task', read.text.match(/.{0,80}old price first.{0,60}/u)?.[0] ?? 'no match');
    const stays = /stays open|Accept it/iu.test(after.text) || after.buttons.some(b => /accept it/iu.test(b));
    say(width, '(b) the item stays open', stays ? 'ok' : 'BAD item gone or no Accept', { text: after.text.slice(0, 500), buttons: after.buttons });
    await page.screenshot({ path: shots + '/' + combo + '-390-unseen-left-open.jpg', type: 'jpeg', quality: 60 });
    // the ferret gets them: what the lead ferret can read of the task (its own read), the note in its history
    const asFerret = await asTalk('GET', '/v1/board/tasks/' + id);
    say(width, '(b) the ferret reads the words', /Show me the old price first/u.test(asFerret.text) ? 'ok in its own read of the task' : 'NOTE not in the ferret read (delivery to its pane is not seen by this rig)', asFerret.text.match(/.{0,60}old price first.{0,40}/u)?.[0] ?? '');
  }
  // (c) Accept it afterwards
  await page.goto(dbase() + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat'); await settle();
  const accept = page.getByRole('button', { name: /accept it/iu }).first();
  if ((await accept.count()) === 0) say(width, '(c) Accept it', 'BAD no Accept button', (await view()).buttons);
  else {
    await accept.click({ timeout: 5000 }); await page.waitForTimeout(4000);
    const st = await stageOf(id);
    say(width, '(c) after Accept it: task stage', st === 'built' ? 'ok built' : 'BAD stage ' + String(st), (await view()).text.slice(0, 300));
  }
});
