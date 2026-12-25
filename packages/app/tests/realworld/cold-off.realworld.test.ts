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

test('cold open of the chat address with ?ask=, agenda off, 390', async () => {
  const width = 390;
  await page.setViewportSize({ width, height: 844 });
  { const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string }; await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag }); }
  const taskOf = async (id: string) => JSON.parse((await asOwner('GET', '/v1/board/tasks/' + id)).text) as { task?: { work?: { stage?: string; topic?: { id?: string } } } };
  const openItems = async (topicId: string) => (JSON.parse((await asOwner('GET', '/v1/agendas?topic=' + topicId)).text) as { agendas: { id: string; title: string; state: string }[] }).agendas.filter(a => a.state === 'open');
  const newPlan = async (title: string, ask: string) => {
    const made = await asOwner('POST', '/v1/board/tasks', { kind: 'feature', title, assignee: TALK_FERRET, ask: { text: ask, source: 'owner' } });
    const id = (JSON.parse(made.text) as { task: { id: string } }).task.id;
    await asOwner('POST', '/v1/board/tasks/' + id + '/triage', { triage: CLEAR });
    await asOwner('POST', '/v1/board/tasks/' + id + '/stage', { stage: 'spec' });
    const put = await asTalk('PUT', '/v1/board/tasks/' + id + '/spec', { markdown: longPlan() });
    const topic = (await taskOf(id)).task?.work?.topic?.id ?? '';
    const items = topic === '' ? [] : await openItems(topic);
    return { id, topic, put: put.status, item: items[0] };
  };
  // what a person sees at the cold address, and whether a button works
  const probe = async (p: typeof page, label: string, press: RegExp) => {
    await p.waitForTimeout(3500);
    const facts = await p.evaluate(() => {
      const visible = (el: Element) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
      const btns = Array.from(document.querySelectorAll('button')).filter(visible);
      const find = (re: RegExp) => btns.find(b => re.test((b.textContent ?? '').trim()));
      const act = find(/^(approve|accept it)/iu);
      const r = act?.getBoundingClientRect();
      const cx = r ? r.left + r.width / 2 : 0, cy = r ? r.top + r.height / 2 : 0;
      const top = r ? document.elementFromPoint(cx, cy) : null;
      const text = document.body.innerText.replace(/\\s+/gu, ' ');
      return { url: location.pathname + location.search, chars: text.length, head: text.slice(0, 200), question: /question for you|needs your look|approve the plan/iu.test(text), buttons: btns.map(b => (b.textContent ?? '').trim()).filter(x => x !== '').slice(0, 12), actionTop: r ? Math.round(r.top) : -1, actionBottom: r ? Math.round(r.bottom) : -1, viewport: window.innerHeight, scrollY: Math.round(window.scrollY), coveredBy: top ? (act!.contains(top) || top.contains(act!) ? 'nothing over it' : (top.tagName + '.' + String(top.className).slice(0, 40))) : 'n/a', emptyBoxes: Array.from(document.querySelectorAll('[role=dialog],[class*=overlay],[class*=modal]')).filter(visible).length };
    });
    say(width, label + ': (a) chat opens / (b) question + buttons / (c) cover', facts.chars > 300 && facts.question ? 'ok' : 'BAD chars=' + String(facts.chars) + ' question=' + String(facts.question), facts);
    await p.screenshot({ path: shots + '/' + combo + '-390-' + label.replace(/[^a-z0-9]+/giu, '_') + '.jpg', type: 'jpeg', quality: 60 });
    const btn = p.getByRole('button', { name: press }).first();
    if ((await btn.count()) === 0) say(width, label + ': (d) a button works', 'BAD no button ' + String(press), facts.buttons);
    else { await btn.click({ timeout: 5000 }); await p.waitForTimeout(3500); }
  };
  // 1) an OPEN PLAN, opened cold in a new tab (as a tap on the phone message does)
  const a = await newPlan('Garden badge', 'Make the garden badge green.');
  say(width, 'open plan made', a.item ? 'ok item ' + a.item.id + ' ' + a.item.title : 'BAD no item', 'put ' + String(a.put) + ' topic ' + a.topic);
  if (a.item) {
    const cold = await context.newPage();
    await cold.setViewportSize({ width, height: 844 });
    await cold.goto(dbase() + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat?ask=' + a.item.id);
    await probe(cold, 'COLD tab, open plan', /^approve/iu);
    const st = (await taskOf(a.id)).task?.work?.stage;
    say(width, 'COLD tab, open plan: (d) the Approve press worked', st === 'work' ? 'ok task at work' : 'BAD stage ' + String(st), '');
    await cold.close();
  }
  // 2) a second open plan, the SAME address with the app already open (client-side navigation)
  const b = await newPlan('Lantern colour', 'Make the lanterns warm white.');
  say(width, 'second open plan made', b.item ? 'ok item ' + b.item.id : 'BAD no item', 'put ' + String(b.put));
  if (b.item) {
    await page.goto(dbase() + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat'); await settle();
    await page.evaluate((url: string) => { history.pushState({}, '', url); window.dispatchEvent(new PopStateEvent('popstate')); }, '/d/' + encodeURIComponent(world.daemonId) + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat?ask=' + b.item.id);
    await probe(page, 'APP OPEN, open plan', /^approve/iu);
    const st = (await taskOf(b.id)).task?.work?.stage;
    say(width, 'APP OPEN, open plan: (d) the Approve press worked', st === 'work' ? 'ok task at work' : 'BAD stage ' + String(st), '');
  }
  // 3) a Needs your look item (medium risk + money), opened cold
  CLEAR.risk = { level: 'medium', tags: ['money'] } as never;
  const c = await newPlan('Change the paint price', 'Change the paint price to nine.');
  await page.goto(dbase() + '/task/' + encodeURIComponent(c.id)); await settle();
  const yes = page.getByRole('button', { name: /^approve/iu }).first();
  if ((await yes.count()) > 0) { await yes.click({ timeout: 5000 }); await page.waitForTimeout(3500); }
  await asTalk('POST', '/v1/board/tasks/' + c.id + '/stage', { stage: 'built', reason: 'it is finished' });
  const second = await asTalk('POST', '/v1/board/tasks/' + c.id + '/stage', { stage: 'built', reason: 'it is finished' });
  const items = c.topic === '' ? [] : await openItems(c.topic);
  const look = items.find(x => /needs your look/iu.test(x.title));
  say(width, 'needs-your-look made', look ? 'ok item ' + look.id : 'BAD no item (second built status ' + String(second.status) + ')', JSON.stringify(items));
  if (look) {
    const cold = await context.newPage();
    await cold.setViewportSize({ width, height: 844 });
    await cold.goto(dbase() + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat?ask=' + look.id);
    await probe(cold, 'COLD tab, needs your look', /^accept it/iu);
    const st = (await taskOf(c.id)).task?.work?.stage;
    say(width, 'COLD tab, needs your look: (d) the Accept press worked', st === 'built' ? 'ok task built' : 'BAD stage ' + String(st), '');
    await cold.close();
  }
});
