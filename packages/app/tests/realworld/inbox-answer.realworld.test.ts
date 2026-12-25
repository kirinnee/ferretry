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
const settle = async () => { await page.waitForLoadState('load'); await page.waitForTimeout(2000); };
const dd = (s: string) => s.replace(/fy_daemon_[A-Za-z0-9_-]+/gu, '<d>');
const view = async () =>
  page.evaluate(() => {
    const visible = (el: Element) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const main = document.querySelector('main') ?? document.body;
    const buttons = Array.from(main.querySelectorAll('button, [role=button], a')).filter(visible).map(b => (b.textContent ?? '').trim().slice(0, 26)).filter(x => x !== '');
    return { url: location.pathname + location.search, text: (main as HTMLElement).innerText.replace(/\s+/gu, ' ').slice(0, 420), buttons: buttons.slice(0, 24), sideways: document.documentElement.scrollWidth > window.innerWidth + 1 };
  });
const say = (width: number, what: string, verdict: string, detail: unknown) => line(width, what, verdict, typeof detail === 'string' ? dd(detail) : dd(JSON.stringify(detail)));

const topicWith = async (title: string, agendaTitle: string, action: Record<string, unknown>) => {
  const topic = await asTalk('POST', '/v1/topics', { topic: { title, premise: title + ' premise words', context: '', tabs: [] } });
  const topicId = (JSON.parse(topic.text) as { id: string }).id;
  const made = await asTalk('POST', '/v1/agendas', { agenda: { title: agendaTitle, topic: topicId, premise: agendaTitle + ' (made-up ' + String(Math.random()) + ')', context: '', whereWeAre: 'Waiting on you.', rounds: [{ action, after: 'It goes on.' }], links: { tasks: [], artifacts: [] } }, urgency: 1 });
  if (made.status !== 200) throw new Error('agenda ' + String(made.status) + ' ' + made.text.slice(0, 160));
  return { topicId, agendaId: (JSON.parse(made.text) as { id: string }).id };
};
const choice = { type: 'choice', options: [{ id: 'june', label: 'June' }, { id: 'july', label: 'July' }], recommended: 'june', why: 'It is dry.' };

test('inbox answer on an unread topic, five tabs, back from Later', async () => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const dbase = world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId);
    // 1) an unread topic (never opened) with one choice: the Inbox answer
    let a: { topicId: string; agendaId: string };
    try {
      a = await topicWith(width === 390 ? 'Trip month' : 'Winter holiday venue', width === 390 ? 'Pick the trip month' : 'Choose the ski chalet', choice);
    } catch (e) { say(width, 'make unread topic', 'FAIL', String(e)); continue; }
    try {
      await page.goto(dbase + '/agenda'); await settle(); { const inboxTab = page.getByRole('tab', { name: /^Inbox/u }).or(page.getByRole('button', { name: /^Inbox$/u })).first(); if ((await inboxTab.count()) > 0) { await inboxTab.click().catch(() => undefined); await page.waitForTimeout(2500); } }
      const before = await view();
      say(width, 'inbox before the answer', before.sideways ? 'BAD sideways' : 'ok', before);
      await page.screenshot({ path: shots + '/' + combo + '-' + String(width) + '-inbox-before.jpg', type: 'jpeg', quality: 60 });
      const june = page.getByRole('button', { name: /^Use default/u }).first();
      if ((await june.count()) === 0) say(width, 'Inbox answer button', 'BAD no Use default button in the Inbox', before.buttons);
      else {
        await june.click({ timeout: 5000 });
        await page.waitForTimeout(3000);
        const after = await view();
        const read = await asTalk('GET', '/v1/agendas/' + a.agendaId);
        const resolved = !/"state":"open"/iu.test(read.text);
        say(width, 'after pressing Use default in the Inbox', 'ok', { view: after, agendaRead: read.text.slice(0, 260) });
        say(width, 'answer reached the daemon', resolved ? 'ok' : 'BAD still open', read.text.slice(0, 200));
        await page.screenshot({ path: shots + '/' + combo + '-' + String(width) + '-inbox-after.jpg', type: 'jpeg', quality: 60 });
      }
    } catch (e) { say(width, 'inbox answer', 'FAIL', e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)); }
    // 2) all five tabs of that topic
    for (const tab of ['now', 'tasks', 'decisions', 'watches', 'log']) {
      try {
        await page.goto(dbase + '/topic/' + encodeURIComponent(a.topicId) + '?tab=' + tab); await settle();
        const v = await view();
        const selected = await page.evaluate(() => Array.from(document.querySelectorAll('[role=tab]')).filter(x => x.getAttribute('aria-selected') === 'true').map(x => (x.textContent ?? '').trim()).join(','));
        say(width, 'topic tab ' + tab, v.sideways ? 'BAD sideways' : 'ok', { selected, text: v.text.slice(0, 200) });
      } catch (e) { say(width, 'topic tab ' + tab, 'FAIL', e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)); }
    }
    // 3) an item back from Later
    try {
      const b = await topicWith(width === 390 ? 'Sun hat' : 'Garden lanterns', width === 390 ? 'Which hat for the sun' : 'Which lantern colour', { type: 'choice', options: [{ id: 's', label: 'Straw' }, { id: 'c', label: 'Cap' }], recommended: 's', why: 'Shade.' });
      await page.goto(dbase + '/agenda'); await settle(); { const inboxTab = page.getByRole('tab', { name: /^Inbox/u }).or(page.getByRole('button', { name: /^Inbox$/u })).first(); if ((await inboxTab.count()) > 0) { await inboxTab.click().catch(() => undefined); await page.waitForTimeout(2500); } }
      const sort = page.locator('[data-sort-quickly]').first();
      if ((await sort.count()) === 0) say(width, 'Sort quickly', 'NOTE no deck button', (await view()).buttons);
      else {
        await sort.click({ timeout: 5000 }); await page.waitForTimeout(2000);
        const deck = await view();
        say(width, 'deck open', 'ok', deck);
        await page.screenshot({ path: shots + '/' + combo + '-' + String(width) + '-deck.jpg', type: 'jpeg', quality: 60 });
        const later = page.locator('[data-deck]').getByRole('button', { name: /^Later/u }).first();
        if ((await later.count()) === 0) say(width, 'Later in the deck', 'NOTE no Later button in the deck', deck.buttons);
        else {
          const title = deck.text.slice(0, 80);
          await later.click({ timeout: 5000 }); await page.waitForTimeout(2500);
          const snoozed = await view();
          say(width, 'after Later in the deck', 'ok', snoozed);
          await page.screenshot({ path: shots + '/' + combo + '-' + String(width) + '-later-1.jpg', type: 'jpeg', quality: 60 });
          const undo = page.getByRole('button', { name: /undo/iu }).first();
          if ((await undo.count()) > 0) { await undo.click({ timeout: 5000 }); await page.waitForTimeout(2500); say(width, 'Undo pressed', 'ok', await view()); }
          else say(width, 'Undo', 'NOTE no Undo button after Later', snoozed.buttons);
          await page.goto(dbase + '/agenda'); await settle();
          { const inboxTab = page.getByRole('tab', { name: /^Inbox/u }).or(page.getByRole('button', { name: /^Inbox$/u })).first(); if ((await inboxTab.count()) > 0) { await inboxTab.click().catch(() => undefined); await page.waitForTimeout(2000); } }
          const back = await view();
          const useDefault = page.getByRole('button', { name: /^Use default/u });
          say(width, 'row back in the Inbox with its button at once', (await useDefault.count()) > 0 ? 'ok' : 'BAD no Use default button after the way back', { first: title, view: back });
          await page.screenshot({ path: shots + '/' + combo + '-' + String(width) + '-later-2.jpg', type: 'jpeg', quality: 60 });
        }
      }
    } catch (e) { say(width, 'later', 'FAIL', e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)); }
  }
});
