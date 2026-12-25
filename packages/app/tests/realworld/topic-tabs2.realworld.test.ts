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


type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) => (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);

const facts = async () =>
  page.evaluate(() => {
    const root = document.documentElement;
    const text = document.body.innerText.trim();
    const visible = (el: Element) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const buttons = Array.from(document.querySelectorAll('button, [role=button], a')).filter(visible);
    const fields = Array.from(document.querySelectorAll('textarea, input:not([type=hidden])')).filter(visible);
    return {
      url: location.pathname + location.search,
      chars: text.length,
      head: text.replace(/\s+/gu, ' ').slice(0, 260),
      sideways: root.scrollWidth > window.innerWidth + 1,
      tabs: Array.from(document.querySelectorAll('[role=tab]')).map(x => (x.textContent ?? '').trim() + (x.getAttribute('aria-selected') === 'true' ? '*' : '')),
      buttons: buttons.slice(0, 12).map(b => (b.textContent ?? '').trim().slice(0, 22)).filter(x => x !== ''),
      fields: fields.map(f => f.tagName.toLowerCase() + ':' + ((f as HTMLInputElement).type ?? '') + ':' + ((f as HTMLInputElement).value ?? '').slice(0, 30)),
    };
  });

test('the tabs of a topic page', async () => {
  const topic = await asTalk('POST', '/v1/topics', { topic: { title: 'The family trip', premise: 'Plan a trip for six people.', context: 'Made-up words only.', tabs: [] } });
  line(0, 'topic made', topic.status === 200 ? 'ok' : 'FAIL', topic.text.slice(0, 200));
  const topicId = (JSON.parse(topic.text) as { id: string }).id;
  const raise = async (title: string, action: Record<string, unknown>) => {
    const made = await asTalk('POST', '/v1/agendas', { agenda: { title, topic: topicId, premise: title + ' (made-up detail ' + String(Math.random()) + ')', context: '', whereWeAre: 'Waiting on you.', rounds: [{ action, after: 'It goes on.' }], links: { tasks: [], artifacts: [] } }, urgency: 1 });
    line(0, 'agenda ' + title, made.status === 200 ? 'ok' : 'FAIL', made.status === 200 ? '' : made.text.slice(0, 200));
  };
  await raise('Pick the month', { type: 'choice', options: [{ id: 'june', label: 'June' }, { id: 'july', label: 'July' }], recommended: 'june', why: 'It is dry.' });
  await raise('Which tent colour', { type: 'form', fields: [{ id: 'name', type: 'text', label: 'What is the tent called?' }] });
  const base = world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/topic/' + encodeURIComponent(topicId);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const tab of ['', 'now', 'tasks', 'decisions', 'watches', 'log']) {
      const url = base + (tab === '' ? '' : '?tab=' + tab);
      try {
        await page.goto(url);
        await page.waitForLoadState('load'); await page.waitForTimeout(1500);
        await page.waitForTimeout(1500);
        const later = page.getByRole('button', { name: 'Not now' }).first();
        if ((await later.count()) > 0) await later.click({ timeout: 3_000 }).catch(() => undefined);
        const f = await facts();
        line(width, 'tab=' + (tab === '' ? '(none)' : tab), f.sideways ? 'BAD sideways' : 'ok', JSON.stringify(f));
        await page.screenshot({ path: shots + '/' + combo + '-' + String(width) + '-' + (tab === '' ? 'none' : tab) + '.jpg', type: 'jpeg', quality: 60 });
      } catch (error) {
        line(width, 'tab=' + tab, 'FAIL', error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error));
      }
    }
    // clicking the tabs, the badge, the address after a reload
    try {
      await page.goto(base);
      await page.waitForLoadState('load'); await page.waitForTimeout(1500);
      for (const name of ['Now', 'Tasks', 'Decisions', 'Watches', 'Log']) {
        await page.getByRole('tab', { name: new RegExp('^' + name) }).first().click({ timeout: 5000 });
        await page.waitForTimeout(700);
        const f = await facts();
        const selected = f.tabs.filter(x => x.endsWith('*')).join(',');
        await page.reload();
        await page.waitForLoadState('load'); await page.waitForTimeout(1500);
        const g = await facts();
        const same = g.tabs.filter(x => x.endsWith('*')).join(',') === selected;
        line(width, 'click ' + name + ' then reload', same ? 'ok' : 'BAD tab not kept', 'clicked: url=' + f.url.replace(/fy_daemon_[A-Za-z0-9_-]+/u, '<d>') + ' selected=' + selected + ' | after reload: url=' + g.url.replace(/fy_daemon_[A-Za-z0-9_-]+/u, '<d>') + ' selected=' + g.tabs.filter(x => x.endsWith('*')).join(','));
      }
    } catch (error) {
      line(width, 'click tabs', 'FAIL', error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error));
    }
    // typing in Decisions on a topic whose open agenda is a form with a text field; the page reads again (focus) and 35 s pass
    try {
      const t2 = await asTalk('POST', '/v1/topics', { topic: { title: 'The tent', premise: 'Pick a name for the tent.', context: '', tabs: [] } });
      const id2 = (JSON.parse(t2.text) as { id: string }).id;
      const made = await asTalk('POST', '/v1/agendas', { agenda: { title: 'Name for the big tent ' + String(width), topic: id2, premise: 'Say what the tent is called.', context: '', whereWeAre: 'Waiting on you.', rounds: [{ action: { type: 'form', fields: [{ id: 'name', type: 'text', label: 'What is the tent called?' }] }, after: 'Done.' }], links: { tasks: [], artifacts: [] } }, urgency: 1 });
      line(width, 'form agenda', made.status === 200 ? 'ok' : 'FAIL', made.status === 200 ? '' : made.text.slice(0, 160));
      await page.goto(world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/topic/' + encodeURIComponent(id2) + '?tab=decisions');
      await page.waitForLoadState('load'); await page.waitForTimeout(2000);
      const f0 = await facts();
      const field = page.locator('textarea, input[type=text], input:not([type]):not([type=hidden])').first();
      if ((await field.count()) === 0) {
        line(width, 'typing in Decisions', 'NOTE', 'no text field drawn: ' + JSON.stringify(f0).slice(0, 400));
      } else {
        await field.fill('my own words, not sent yet ' + String(width));
        await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
        await page.waitForTimeout(35000);
        const after = (await field.count()) === 0 ? '(field gone)' : await field.inputValue().catch(() => '(unreadable)');
        line(width, 'typing kept after the page read again', after.includes('my own words') ? 'ok' : 'BAD LOST', 'value now: "' + after + '"');
      }
    } catch (error) {
      line(width, 'typing in Decisions', 'FAIL', error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error));
    }
  }
});
