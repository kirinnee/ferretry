/** A throwaway walk (not for git): one ferret's items from the first to the end, real daemon, real Chrome, 390 and 1280, light and dark. Made-up words. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { ANSWER_FERRET } from "./bad-network/seed.ts";
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_END_SHOTS_DIR ?? '/tmp/join-shots';
let world: World;
let page: Page;
let context: BrowserContext;
let bad = 0;
const look = (name: string, ok: boolean, seen: unknown = ''): void => {
  if (!ok) bad += 1;
  console.log(`${ok ? 'OK  ' : 'BAD '} ${name} | ${String(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(0, 300)}`);
};
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const add = async (ferret: string, item: Record<string, unknown>, more: Record<string, unknown> = {}): Promise<string> => {
  const got = await (world.adminCall as unknown as Call)('POST', '/v1/agendas', { item, ...more }, ferret);
  console.log(`ADD ${got.status} ${got.text.slice(0, 260)}`);
  return /"id":"(A\d+)"/u.exec(got.text)?.[1] ?? '';
};
const choice = (title: string, now: string, over: Record<string, unknown> = {}) => ({
  title, type: 'choice', now, tabs: 'not-needed', newTopic: `${title} topic`.slice(0, 60),
  overview: [{ label: 'Context', text: 'The garden party is on Saturday.' }],
  options: [{ label: 'Lanterns', detail: 'Warm light, they need candles.' }, { label: 'Bulbs', detail: 'Bright light, they need a cable.' }],
  recommended: 'Lanterns', why: 'They need no cable.', after: 'I buy them tomorrow.', links: { tasks: [], artifacts: [] }, ...over,
});
const sleep = (ms: number) => page.waitForTimeout(ms);
const shot = async (name: string) => await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 });
/** What of the other ferret's words the owner sees without a press: every piece of text that names it, and how much of it is really on the screen. */
const seen = async (title: string) => await page.evaluate(want => {
  const rootEl = document.querySelector('[data-ask-page]');
  const tabs = [...(rootEl?.querySelectorAll<HTMLElement>('[data-item-tab]') ?? [])].map(tab => {
    const r = tab.getBoundingClientRect(); const strip = tab.parentElement!.getBoundingClientRect();
    const l = Math.max(r.left, strip.left, 0), right = Math.min(r.right, strip.right, innerWidth);
    const hit = right - l > 4 ? document.elementFromPoint((l + right) / 2, r.top + r.height / 2) : null;
    return { id: tab.dataset.itemTab, text: tab.textContent?.trim(), wide: Math.round(r.width), inSight: Math.max(0, Math.round(right - l)), top: Math.round(r.top), mark: 0, hit: hit !== null && tab.contains(hit), cut: [...tab.querySelectorAll('*'), tab].some(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow === 'ellipsis') };
  });
  const named = [...(rootEl?.querySelectorAll<HTMLElement>('*') ?? [])].filter(e => e.children.length === 0 && (e.textContent ?? '').includes(want)).map(e => { const r = e.getBoundingClientRect(); return { tag: e.tagName, cls: e.className.toString().slice(0, 50), top: Math.round(r.top), h: Math.round(r.height), on: r.top >= 0 && r.bottom <= innerHeight && r.width > 0 && e.checkVisibility() }; });
  const also = [...(rootEl?.querySelectorAll<HTMLElement>('[data-also-here]') ?? [])].map(line => { const r = line.getBoundingClientRect(); const at = document.elementFromPoint(r.left + 12, r.top + r.height / 2); return { words: line.textContent, top: Math.round(r.top), h: Math.round(r.height), hit: at !== null && line.contains(at), whole: line.scrollWidth <= line.clientWidth }; });
  const answer = [...(rootEl?.querySelectorAll('[data-answer]') ?? [])].map(e => Math.round(e.getBoundingClientRect().top));
  return { also, answer, page: rootEl?.getAttribute('data-ask'), h1: rootEl?.querySelector('h1')?.textContent, tabs, named, screen: [innerWidth, innerHeight] };
}, title);
beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false });
  const host = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: host.etag });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
});
afterAll(async () => { console.log(`WALKEND bad=${bad}`); await world?.stop(); });

const CASES = [
  { name: 'short', title: 'Which light', theirs: 'Which light for the pond?', tabs: undefined },
  { name: 'long', title: 'Which chairs', theirs: 'Which chairs do we put round the long table under the old apple trees?', tabs: [{ id: 'prices', title: 'Prices', body: 'What each one costs: the first 12 dollars, the second 15 dollars.' }, { id: 'where-they-stand', title: 'Where they stand', body: 'Round the long table, eight on each side.' }] },
] as const;
test('walk', async () => {
  const made: { name: string; id: string; theirs: string }[] = [];
  for (const each of CASES) {
    const id = await add(TALK_FERRET, choice(`${each.title} do we buy?`, `We talked about the ${each.title.slice(6)} for the garden party last week. The old ones broke in the rain, and the shop has two kinds. The party is on Saturday, so they must be ordered by Thursday.\n\nSay which one you like.`, each.tabs === undefined ? {} : { tabs: each.tabs }), { newItem: { reason: 'another part of the party' } });
    await sleep(1_200);
    const other = await add(ANSWER_FERRET, choice(each.theirs, `You asked me last week to make the pond ready for the party. It is dark there in the evening, and the old ${each.title.slice(6)} are gone. The guests walk along it, so something new has to stand there.\n\nSay which one you like.`, {}), { sameAs: { id, why: 'the same question about what to buy' } });
    console.log(`JOINED ${id} with ${other}`);
    made.push({ name: each.name, id, theirs: each.theirs });
    await sleep(1_200);
  }
  for (const [width, height] of [[390, 844], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: width === 390 ? 'light' : 'dark' });
    for (const each of made) {
      await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${each.id}`);
      await page.locator('[data-ask-page] h1').first().waitFor({ timeout: 90_000 });
      await sleep(3_000);
      console.log(`SEEN page ${width} ${each.name} ${JSON.stringify(await seen(each.theirs))}`);
      await shot(`${width}-page-${each.name}`);
    }
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`);
    await page.locator('[data-answer-quickly]:visible').first().click({ timeout: 90_000 });
    await page.locator('[data-deck] [data-ask-page] h1').waitFor({ timeout: 60_000 });
    for (let n = 0; n < 6; n += 1) {
      await sleep(2_000);
      const at = await page.locator('[data-deck] [data-ask-page]').first().getAttribute('data-ask').catch(() => null);
      const each = made.find(one => one.id === at);
      if (each !== undefined) { console.log(`SEEN deck ${width} ${each.name} ${JSON.stringify(await seen(each.theirs))}`); await shot(`${width}-deck-${each.name}`); }
      if (at === null) break;
      await page.locator('[data-ask-page] [data-ask-more]').first().click();
      await sleep(400);
      await page.getByRole('menuitem', { name: /^Skip$/u }).first().click();
    }
  }
  expect(made.every(each => each.id !== '')).toBe(true);
});
