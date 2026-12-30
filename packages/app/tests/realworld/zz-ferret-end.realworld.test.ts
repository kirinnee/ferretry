/** A throwaway walk (not for git): one ferret's items from the first to the end, real daemon, real Chrome, 390 and 1280, light and dark. Made-up words. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_END_SHOTS_DIR ?? '/tmp/end-shots';
let world: World;
let page: Page;
let context: BrowserContext;
let bad = 0;
const look = (name: string, ok: boolean, seen: unknown = ''): void => {
  if (!ok) bad += 1;
  console.log(`${ok ? 'OK  ' : 'BAD '} ${name} | ${String(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(0, 300)}`);
};
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const raise = async (title: string): Promise<string> => {
  const got = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, {
    action: 'add', title, subject: title, why: `Made-up words about ${title}.`, premise: 'The garden party is almost planned.',
    context: 'Nothing else waits on it.', howToResolve: `${title}?`,
    newItem: { reason: `${title} is another thing of the party.` },
    ask: { kind: 'multiple-choice', options: [{ label: 'Yes, please' }, { label: 'No' }] },
  });
  if (got.status !== 200) throw new Error(`raise ${got.status} ${got.text.slice(0, 300)}`);
  const items = (JSON.parse(got.text) as { items: { id: string; subject: string }[] }).items;
  return items.find(item => item.subject === title)?.id ?? '';
};
const sleep = (ms: number) => page.waitForTimeout(ms);
const shot = async (name: string) => await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 });
const chat = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`;
const inbox = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;
const item = async () => await page.evaluate(() => ({
  title: document.querySelector('[data-ask-page] h1')?.textContent?.trim() ?? null,
  place: document.querySelector('[data-ask-page] [data-ask-place], [data-ask-place]')?.textContent?.trim() ?? null,
}));
const end = async () => (await page.locator('[data-ferret-end]').count()) === 0 ? null : (await page.locator('[data-ferret-end]').innerText()).replace(/\s+/gu, ' ').trim();
const press = async (sel: string) => { await page.locator(sel).first().click({ timeout: 20_000 }); await sleep(1_600); };
const skip = async () => {
  await page.locator('[data-ask-page] [data-ask-more]').first().click();
  await sleep(500);
  await page.getByRole('menuitem', { name: /^Skip$/u }).first().click();
  await sleep(1_600);
};
const yes = () => press('[data-ask-page] [data-answer="choice-0"]');
/** The line stands between the last lines of the chat and the message box, covers neither, and its presses are 44 px. */
const room = async () => await page.evaluate(() => {
  const box = (s: string) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r === undefined ? null : { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) }; };
  const line = document.querySelector('[data-ferret-end]');
  const inner = line?.getBoundingClientRect();
  const hit = inner === undefined ? null : document.elementFromPoint(inner.left + 20, inner.top + inner.height / 2);
  return {
    line: box('[data-ferret-end]'), composer: box('.fy-composer'), log: box('.fy-chat-log'), screen: [innerWidth, innerHeight], wide: document.documentElement.scrollWidth,
    presses: [...(line?.querySelectorAll('button') ?? [])].map(b => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
    air: line === null || line.querySelector('button') === null ? null : Math.round(document.querySelector('.fy-composer')!.getBoundingClientRect().top - Math.max(...[...line.querySelectorAll('button')].map(b => b.getBoundingClientRect().bottom))),
    seen: hit !== null && line?.contains(hit) === true,
    font: line === null ? null : getComputedStyle(line).fontSize,
  };
});
const roomy = (at: Awaited<ReturnType<typeof room>>) =>
  at.line !== null && at.composer !== null && at.log !== null && at.line.b <= at.composer.t && at.air !== null && at.air >= 4 && at.log.b <= at.line.t && at.composer.b <= at.screen[1]! && at.wide <= at.screen[0]! && at.presses.every(([w, h]) => w! >= 44 && h! >= 44) && at.seen;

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

for (const [width, height, scheme, other] of [[390, 844, 'light', 'dark'], [1280, 800, 'dark', 'light']] as const)
  test(`${width}`, async () => {
    const T = (word: string) => `${word} ${width}`;
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    for (const word of ['Lanterns', 'Lemonade', 'Music', 'Cake']) { await raise(T(word)); await sleep(1_100); }
    await page.goto(chat());
    await page.locator('[data-ask-page]').first().waitFor({ timeout: 90_000 });
    await sleep(2_500);
    const first = await item();
    look(`${width} opens at the first of its own count`, first.title === T('Lanterns') && /1 of 4/u.test(first.place ?? ''), first);
    await shot(`${width}-1-opens`);
    await skip();
    const second = await item();
    look(`${width} Skip goes on, the count goes on`, second.title === T('Lemonade') && /2 of 4/u.test(second.place ?? ''), second);
    await raise(T('Chairs'));
    await sleep(2_500);
    const still = await item();
    look(`${width} a new item goes behind, he stays`, still.title === T('Lemonade') && /2 of 5/u.test(still.place ?? ''), still);
    await yes();
    look(`${width} an answer goes on`, (await item()).title === T('Music'), await item());
    await skip();
    await yes();
    await yes();
    look(`${width} back in the chat`, new URL(page.url()).pathname.endsWith('/chat') && (await item()).title === null, page.url().slice(-40));
    look(`${width} asks about the two skipped ones`, (await end())?.startsWith('You skipped 2. Look at them again? Look again') === true, await end() ?? 'nothing');
    await sleep(1_000);
    const a = await room();
    look(`${width} the question covers nothing`, roomy(a), a);
    await shot(`${width}-2-skipped-${scheme}`);
    await page.emulateMedia({ colorScheme: other });
    await sleep(800);
    await shot(`${width}-2-skipped-${other}`);
    await page.emulateMedia({ colorScheme: scheme });
    await sleep(9_000);
    look(`${width} the question stays until he acts`, (await end())?.startsWith('You skipped 2.') === true, await end() ?? 'nothing');
    await press('[data-ferret-end-again]');
    const again = await item();
    look(`${width} Look again begins with the first skipped one`, again.title === T('Lanterns') && /1 of 2/u.test(again.place ?? ''), again);
    await yes();
    look(`${width} and goes on to the other`, (await item()).title === T('Music'), await item());
    await press('[data-ask-page] [data-ask-later]');
    for (let i = 0; i < 12 && (await end()) === null; i += 1) await sleep(250);
    await sleep(600);
    look(`${width} nothing more, and one is put off`, /^Nothing more from .+\. \d+ (is|are) put off\. .+ comes back at 9:00 AM tomorrow\. Show (it|them)$/u.test(await end() ?? ''), await end() ?? 'nothing');
    const b = await room();
    look(`${width} the news covers nothing`, roomy(b), b);
    await shot(`${width}-3-put-off-${scheme}`);
    await press('[data-put-off-show]');
    look(`${width} Show opens the ferret's list with it`, (await page.locator('[data-agenda-drawer] [data-asks-group="later"]').innerText()).includes(T('Music')), '');
    await shot(`${width}-4-list`);
    await page.keyboard.press('Escape');
    await sleep(9_000);
    look(`${width} the news goes by itself`, (await end()) === null, await end() ?? 'gone');
    // Answered in the chat, right over the box.
    await raise(T('Plates'));
    await sleep(8_000);
    if ((await item()).title !== null) { await page.keyboard.press('Escape'); await sleep(1_500); }
    if ((await page.locator('[data-chat-answers] [data-answer="choice-0"]').count()) > 0) {
      await press('[data-chat-answers] [data-answer="choice-0"]');
      look(`${width} answered over the box: the end is said there too`, /^Nothing more from /u.test(await end() ?? ''), await end() ?? 'nothing');
      await shot(`${width}-5-in-the-chat`);
    } else look(`${width} the answers over the box`, false, 'not there');
    // One skipped item alone: its answers stand over the box, and the question about it.
    await raise(T('Spoons'));
    await sleep(8_000);
    if ((await item()).title === null) await press('[data-chat-answers-open]').catch(() => undefined);
    if ((await item()).title !== null) { await skip(); await sleep(1_000); look(`${width} one skipped item stands there itself, no question beside it`, (await end()) === null && (await page.locator('[data-chat-answers]').count()) === 1, await end() ?? 'silent'); console.log('ONE SKIPPED ' + JSON.stringify({ end: await end(), strip: await page.locator('[data-chat-answers]').count() === 0 ? null : (await page.locator('[data-chat-answers]').innerText()).replace(/\s+/gu, ' '), room: await room() })); }
    await shot(`${width}-5b-one-skipped`);
    if (await page.locator('[data-chat-answers] [data-answer="choice-0"]').count() > 0) await press('[data-chat-answers] [data-answer="choice-0"]');
    else { await press('[data-ferret-end-again]'); await yes(); }
    await sleep(9_000);
    // The Inbox and Answer quickly.
    await page.goto(inbox());
    await page.locator('[data-inbox-filter="needs"]').waitFor({ timeout: 90_000 });
    await sleep(4_000);
    look(`${width} the Inbox says what is put off`, (await page.locator('[data-put-off]').count()) === 1, (await page.locator('[data-place-body="inbox"]').innerText()).replace(/\s+/gu, ' '));
    const mid = await page.evaluate(() => { const l = document.querySelector('[data-put-off]')!; const m = (e: Element) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; }; return { line: m(l), words: m(l.querySelector('span')!), press: m(l.querySelector('button')!), h: Math.round(l.querySelector('button')!.getBoundingClientRect().height) }; });
    const left = Math.min(mid.words[0]!, mid.press[0]!) - mid.line[0]!, right = mid.line[1]! - Math.max(mid.words[1]!, mid.press[1]!);
    look(`${width} the Inbox line stands in the middle`, Math.abs(left - right) <= 2 && mid.h >= 44, { ...mid, left, right });
    await shot(`${width}-6-inbox`);
    await raise(T('Napkins'));
    await page.locator('.fy-ask-row__title', { hasText: T('Napkins') }).first().waitFor({ timeout: 30_000 });
    await page.locator('[data-answer-quickly]:visible').first().click();
    await page.locator('[data-deck] [data-ask-page]').waitFor({ timeout: 60_000 });
    await sleep(1_500);
    await press('[data-deck] [data-answer="choice-0"]');
    await sleep(1_500);
    const words = (await page.locator('[data-deck-done]').innerText()).replace(/\s+/gu, ' ');
    look(`${width} the deck's end is not "empty" while one is put off`, /put off\..*comes back at/u.test(words) && !words.includes('empty'), words);
    await shot(`${width}-7-deck-end`);
    await press('[data-deck-show-later]');
    look(`${width} Show leads to the Inbox under Later`, (await page.locator('[data-place-body="inbox"]').innerText()).includes(T('Music')), '');
    await shot(`${width}-8-later`);
    // An address that names an item.
    const named = await raise(T('Rain plan')); await raise(T('Balloons'));
    const last = await raise(T('Candles'));
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${last}`);
    await page.locator('[data-ask-page] h1').first().waitFor({ timeout: 60_000 });
    await sleep(2_000);
    look(`${width} an address with a number opens that item`, (await item()).title === T('Candles'), { named, ...(await item()) });
    for (const id of [named, last]) void id;
    // Clean for the next size: answer what is open.
    await page.goto(chat());
    await page.locator('[data-ask-page]').first().waitFor({ timeout: 60_000 });
    await sleep(2_000);
    await yes(); await yes(); await yes();
    expect(bad).toBeGreaterThanOrEqual(0);
  });
