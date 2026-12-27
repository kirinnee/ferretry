import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { fakeHarness } from './bad-network/talk.ts';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
setDefaultTimeout(900_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
let world: World; let page: Page; let folder: string; let harness: Awaited<ReturnType<typeof fakeHarness>>; let realPath = '';
beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  folder = await mkdtemp(tmpdir() + '/garden-');
  world = await startWorld({ seed: 11, talk: true, board: false });
  // Every start of this walk is the stand-in's: the computer's PATH is the stand-in folder alone, until the world is stopped.
  harness = await fakeHarness(); realPath = process.env.PATH ?? ''; process.env.PATH = harness.dir;
  console.log('PRESS RUNTIMES ' + ((await world.adminCall('GET', '/v1/runtimes')).text.match(/"launch":.{0,160}/gu) ?? ['none']).join());
  page = await paired();
});
const paired = async (): Promise<Page> => {
  const target = await world.pairTarget();
  const { page } = await world.phone();
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  // Whatever is offered on the first page is put away, the one on top first.
  for (let at = 0; at < 6; at += 1) {
    await page.waitForTimeout(1_500);
    const all = page.getByRole('button', { name: 'Not now' }); const n = await all.count(); if (n === 0) break;
    console.log('PRESS OFFERS ' + n + ' ' + JSON.stringify((await page.locator('[role="dialog"], [data-first-passkey-offer]').allInnerTexts()).map(x => x.slice(0, 160))));
    for (let i = n - 1; i >= 0; i -= 1) await all.nth(i).click({ timeout: 2_500 }).catch(() => undefined);
  }
  return page;
};
afterAll(async () => { process.env.PATH = realPath; await world?.stop(); await harness?.remove(); });
const shot = async (name: string) => { if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 55 }); };
const box = () => page.locator('#fy-new-ferret-prompt');
const drawn = async () => { await page.locator('[data-new-ferret-form="drawn"]').waitFor({ timeout: 60_000 }); await page.waitForTimeout(1_200); };
const reload = async () => { await page.reload(); await drawn(); };
const kept = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('fy:ferrets:new-ferret')).map(([, v]) => v).join());
const wide = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const on = () => page.evaluate(() => document.querySelector('[data-runtime-tile][aria-checked="true"]')?.getAttribute('data-runtime-tile') ?? 'none');
const sizes = [{ name: '390', width: 390, height: 844 }, { name: '1280', width: 1280, height: 900 }];
for (const size of sizes)
  test(`New ferret: only the runtime changed stands over a reload, at ${size.name}`, async () => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const url = world.siteOrigin + '/d/' + encodeURIComponent(world.daemonId) + '/new';
    await page.goto(url); await drawn(); await box().fill('Sow the beans.');
    console.log('PRESS TILES ' + (await page.locator('[data-runtime-tile]').evaluateAll(all => all.map(x => x.getAttribute('data-runtime-tile')).join())) + ' ON ' + (await on()));
    // Another page of the same words, opened by a Launch button's link; only the runtime is changed there.
    await page.goto(url + '?agent=claude-default'); await drawn();
    console.log('PRESS LAUNCH ' + JSON.stringify(await box().inputValue()) + ' ON ' + (await on()));
    expect(await on()).toBe('claude-default');
    await page.locator('[data-runtime-tile="claude-second"]').click(); await page.waitForTimeout(400); expect(await on()).toBe('claude-second');
    await reload();
    console.log('PRESS RELOAD ' + JSON.stringify(await box().inputValue()) + ' ON ' + (await on())); await shot('sun-runtime-' + size.name);
    expect(await on()).toBe('claude-second'); expect(await box().inputValue()).toBe('Sow the beans.');
    await page.goto(url + '?agent=claude-default&again=1'); await drawn(); console.log('PRESS ANEW ON ' + (await on())); expect(await on()).toBe('claude-default');
    await box().fill('');
  });
for (const size of sizes)
  test(`The chat's box keeps a long text over a reload, at ${size.name}`, async () => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const editor = () => page.locator('[data-live-editor]').first();
    const open = async () => { await editor().waitFor({ timeout: 90_000 }); await page.waitForTimeout(5_000); };
    const length = async () => ((await editor().textContent()) ?? '').length;
    const line = () => page.locator('[data-composer-unkept]').count();
    await page.goto(chatUrl(world)); await open();
    const long = 'Water the beans in the north bed. '.repeat(600).trim();
    await editor().fill(long); await page.waitForTimeout(1_500);
    let sockets = 0; const count = () => { sockets += 1; }; page.on('websocket', count);
    await page.waitForTimeout(12_000); page.off('websocket', count);
    console.log('PRESS LONG ' + (await length()) + ' OF ' + long.length + ' SOCKETS IN 12 S ' + sockets + ' LINE ' + (await line())); await shot('sun-chat-' + size.name);
    await page.reload(); await open();
    console.log('PRESS CHAT RELOAD ' + (await length()) + ' SAME ' + ((await editor().textContent()) === long));
    expect(await length()).toBe(long.length);
    // Another chat view of the same words on the computer: a short text after it goes there again.
    await editor().fill('Short again.'); await page.waitForTimeout(2_500); await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.includes('draft')) localStorage.removeItem(k); });
    await page.reload(); await open(); console.log('PRESS SHORT FROM THE COMPUTER ' + JSON.stringify(await editor().textContent()));
    expect(await length()).toBeGreaterThan(0);
    await editor().fill('y'.repeat(200_001)); await page.waitForTimeout(3_000);
    console.log('PRESS TOO LONG LINE ' + (await page.locator('[data-composer-unkept]').allInnerTexts()).join('|') + ' WIDE ' + (await wide())); await shot('sun-line-' + size.name);
    expect(await line()).toBe(1);
    await editor().fill(''); await page.waitForTimeout(2_000); expect(await line()).toBe(0);
  });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
test('A picture beside a long text: both there after a reload, both sent, both boxes empty', async () => {
  const other = await paired(); await other.goto(chatUrl(world));
  const editor = (at: Page) => at.locator('[data-live-editor]').first();
  const length = async (at: Page) => ((await editor(at).textContent()) ?? '').length;
  const pictures = (at: Page) => at.evaluate(() => (document.body.innerHTML.match(/north-bed/gu) ?? []).length);
  await editor(other).waitFor({ timeout: 90_000 });
  await page.goto(chatUrl(world)); await editor(page).waitFor({ timeout: 90_000 }); await page.waitForTimeout(5_000);
  const long = 'Water the beans in the north bed. '.repeat(600).trim();
  await editor(page).fill(long); await page.waitForTimeout(1_500);
  await page.locator('input[type="file"]').last().setInputFiles({ name: 'north-bed.png', mimeType: 'image/png', buffer: PNG }); await page.waitForTimeout(4_000);
  console.log('PRESS PICTURE ' + (await length(page)) + ' NAMES ' + (await pictures(page)) + ' OTHER ' + (await length(other)) + ' NAMES ' + (await pictures(other))); await shot('sun-picture');
  await page.reload(); await editor(page).waitFor({ timeout: 90_000 }); await page.waitForTimeout(6_000);
  console.log('PRESS PICTURE RELOAD ' + (await length(page)) + ' NAMES ' + (await pictures(page))); await shot('sun-picture-reload');
  expect(await length(page)).toBe(long.length); expect(await pictures(page)).toBeGreaterThan(0);
  const sends = async () => (await world.adminCall('GET', chatUrl(world).replace(/^.*\/ferrets\//u, '/v1/ferrets/').replace(/\/chat$/u, '/sends'))).text;
  const was = (await sends()).length;
  await page.locator('[data-composer-send]').click(); await page.waitForTimeout(8_000);
  const now = await sends();
  console.log('PRESS SEND ' + (await length(page)) + ' OTHER ' + (await length(other)) + ' SENDS GREW ' + (now.length - was) + ' TAIL ' + now.slice(-500) + ' ALERT ' + (await page.locator('[role="alert"]').allInnerTexts()).join('|')); await shot('sun-picture-sent');
  expect(await length(page)).toBe(0); expect(await length(other)).toBe(0);
});
