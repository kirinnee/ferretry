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

const CLEAR = { kind: 'make', size: 'small', clarity: { answers: { doneCheckable: true, placeKnown: true, approachKnown: true, inputsReachable: true, noBlockingUnknowns: true, easyToUndo: true }, goalUnclear: false }, assumptions: [], discovery: null, risk: { level: 'low', tags: [] }, emergency: false } as TriageRecord;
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

test('plugins off: plan answer, buttons, topic page, agenda words', async () => {
  const inv = (JSON.parse((await world.adminCall('GET', '/v1/plugins')).text) as { plugins: { id: string; on: boolean }[] }).plugins;
  console.log('PLUGINS ' + combo + ' | ' + inv.filter(p => ['agenda', 'board', 'loops'].includes(p.id)).map(p => p.id + '=' + (p.on ? 'on' : 'OFF')).join(' '));
  const agendaOn = inv.find(p => p.id === 'agenda')?.on === true;
  const boardOn = inv.find(p => p.id === 'board')?.on === true;
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    if (boardOn && width === 390) {
      // a long plan waiting for the owner, answered where it stands
      try {
        const made = await asOwner('POST', '/v1/board/tasks', { kind: 'feature', title: 'Garden badge', assignee: TALK_FERRET, ask: { text: 'Make the garden badge green.', source: 'owner' } });
        const id = (JSON.parse(made.text) as { task: { id: string } }).task.id;
        say(width, 'task made', made.status === 200 ? 'ok' : 'FAIL', made.text.slice(0, 200));
        const tri = await asOwner('POST', '/v1/board/tasks/' + id + '/triage', { triage: CLEAR });
        const stg = await asOwner('POST', '/v1/board/tasks/' + id + '/stage', { stage: 'spec' });
        const put = await asTalk('PUT', '/v1/board/tasks/' + id + '/spec', { markdown: longPlan() });
        say(width, 'plan written', put.status === 200 ? 'ok' : 'FAIL', 'triage ' + String(tri.status) + ' stage ' + String(stg.status) + ' put ' + String(put.status) + ' ' + put.text.slice(0, 300));
        await page.goto(dbase() + '/task/' + encodeURIComponent(id)); await settle();
        const tp = await view();
        say(width, 'task page with the waiting plan', tp.sideways ? 'BAD sideways' : 'ok', tp);
        say(width, 'word agenda on the task page', tp.agendaWords === '' ? 'ok none' : 'BAD found: ' + tp.agendaWords, '');

        {
          const full = await page.evaluate(() => document.body.innerText.replace(/\\s+/gu, ' '));
          const hits = ['Made-up paragraph 1 ', 'Made-up paragraph 6 ', 'garden badge, with enough words'].map(w => w + '=' + String(full.includes(w)));
          const heads = ['Done when', 'Built check', 'Fits with the open work'].map(w => w + '=' + String(full.includes(w)));
          const drawn = full.includes('Made-up paragraph 1 ');
          say(width, 'the brief\'s words on the task page (' + combo + ')', drawn ? 'ok YES drawn' : 'BAD NO the written brief is not drawn', 'words: ' + hits.join(' ') + ' | headings: ' + heads.join(' ') + ' | page chars=' + String(full.length));
          await page.screenshot({ path: shots + '/' + combo + '-390-brief.jpg', type: 'jpeg', quality: 60, fullPage: true });
        }        await page.screenshot({ path: shots + '/' + combo + '-390-taskpage.jpg', type: 'jpeg', quality: 60 });
        // are the buttons at the bottom while the plan scrolls?
        const pos = await page.evaluate(() => {
          const btn = Array.from(document.querySelectorAll('button')).find(b => /^(approve|yes|build it|go ahead|make it)/iu.test((b.textContent ?? '').trim()));
          if (!btn) return 'no approve-like button found';
          const r = btn.getBoundingClientRect();
          const before = Math.round(r.bottom);
          window.scrollTo(0, 0);
          return 'button bottom=' + String(before) + ' of viewport ' + String(window.innerHeight) + '; after scroll to top it is at ' + String(Math.round(btn.getBoundingClientRect().bottom));
        });
        say(width, 'buttons stay at the bottom while the plan scrolls', /no approve/u.test(pos) ? 'NOTE' : 'ok', pos);
        await page.goto(dbase() + '/ferrets/' + encodeURIComponent(TALK_FERRET) + '/chat'); await settle();
        const ch = await view();
        say(width, 'chat with the waiting plan', 'ok', ch);
        say(width, 'word agenda in the chat', ch.agendaWords === '' ? 'ok none' : 'BAD found: ' + ch.agendaWords, '');

        {
          const box = page.getByPlaceholder(/words with your answer/iu).first();
          const leave = page.getByRole('button', { name: /leave it open|not now/iu }).first();
          if ((await leave.count()) === 0) say(width, 'Leave it open with words', 'NOTE no "Leave it open" button in the chat', (await view()).buttons);
          else {
            await box.fill('Please keep the old colour for now.');
            await leave.click({ timeout: 5000 }); await page.waitForTimeout(3500);
            const read = await asOwner('GET', '/v1/board/tasks/' + id);
            const kept = /keep the old colour/u.test(read.text);
            const stage = (JSON.parse(read.text) as { task?: { work?: { stage?: string } } }).task?.work?.stage;
            say(width, 'Leave it open with words', kept && stage === 'spec' ? 'ok words kept, task still at spec' : 'BAD words kept=' + String(kept) + ' stage=' + String(stage), (await view()).text.slice(0, 300));
            await page.screenshot({ path: shots + '/' + combo + '-390-leave-open.jpg', type: 'jpeg', quality: 60 });
          }
        }        await page.screenshot({ path: shots + '/' + combo + '-390-chat.jpg', type: 'jpeg', quality: 60 });
        await page.goto(dbase() + '/task/' + encodeURIComponent(id)); await settle();
        const yes = page.getByRole('button', { name: /^(approve|yes|build it|go ahead|make it)/iu }).first();
        if ((await yes.count()) === 0) say(width, 'press the yes on the task page', 'NOTE no yes button', (await view()).buttons);
        else {
          const label = (await yes.textContent())?.trim();
          await yes.click({ timeout: 5000 }); await page.waitForTimeout(3500);
          const st = JSON.parse((await asOwner('GET', '/v1/board/tasks/' + id)).text) as { task?: { work?: { stage?: string } } };
          say(width, 'yes "' + String(label) + '" on the task page', st.task?.work?.stage === 'work' ? 'ok task is at work' : 'BAD task stage is ' + String(st.task?.work?.stage), await view());
        }
      } catch (e) { say(width, 'plan flow', 'FAIL', e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)); }
    }
    if (!boardOn && agendaOn && width === 390) {
      // tasks off: an item on the agenda speaks of no task and no board
      try {
        const topic = await asTalk('POST', '/v1/topics', { topic: { title: 'Picnic day', premise: 'Pick the picnic day.', context: '', tabs: [] } });
        const topicId = (JSON.parse(topic.text) as { id: string }).id;
        const made = await asTalk('POST', '/v1/agendas', { agenda: { title: 'Which picnic day', topic: topicId, premise: 'Pick Saturday or Sunday.', context: '', whereWeAre: 'Waiting on you.', rounds: [{ action: { type: 'choice', options: [{ id: 's', label: 'Saturday' }, { id: 'u', label: 'Sunday' }], recommended: 's', why: 'Dry.' }, after: 'Done.' }], links: { tasks: [], artifacts: [] } }, urgency: 1 });
        say(width, 'agenda item with tasks off', made.status === 200 ? 'ok' : 'FAIL', made.text.slice(0, 200));
        for (const p of ['/agenda', '/topic/' + topicId, '/topic/' + topicId + '?tab=decisions', '/topic/' + topicId + '?tab=tasks']) {
          await page.goto(dbase() + p); await settle();
          const v = await view();
          const words = (v.text.match(/\b(tasks?|boards?|project board)\b/giu) ?? []);
          say(width, 'words on ' + p, words.length === 0 ? 'ok no task/board word' : 'NOTE words: ' + [...new Set(words.map(w => w.toLowerCase()))].join(','), v.text.slice(0, 300));
        }
      } catch (e) { say(width, 'agenda words', 'FAIL', e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)); }
    }
    if (!agendaOn && width === 390) {
      // a topic page with the agenda off
      try {
        const topic = await asTalk('POST', '/v1/topics', { topic: { title: 'Picnic day', premise: 'Pick the picnic day.', context: '', tabs: [] } });
        const topicId = (JSON.parse(topic.text) as { id?: string }).id;
        say(width, 'topic made with agenda off', topicId === undefined ? 'NOTE ' + topic.text.slice(0, 200) : 'ok', topic.text.slice(0, 200));
        if (topicId !== undefined) for (const tab of ['', 'now', 'tasks', 'decisions', 'watches', 'log']) {
          await page.goto(dbase() + '/topic/' + encodeURIComponent(topicId) + (tab === '' ? '' : '?tab=' + tab)); await settle();
          const v = await view();
          say(width, 'topic page tab ' + (tab === '' ? '(none)' : tab) + ' agenda off', v.sideways ? 'BAD sideways' : v.text.length < 40 ? 'BAD empty' : 'ok', v.text.slice(0, 300));
        }
      } catch (e) { say(width, 'topic page', 'FAIL', e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)); }
    }
    for (const [n, p] of [['Inbox', '/inbox'], ['Topics', '/topics'], ['Board', '/board'], ['Agenda', '/agenda'], ['Chat', '/ferrets/' + TALK_FERRET + '/chat'], ['Settings', '/settings']] as const) await audit(width, n, p);
  }
});
