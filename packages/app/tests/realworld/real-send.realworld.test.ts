/** Throwaway (never in the PR): ONE real send of a short message with a picture, real signed app + real sandbox daemon. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { chatUrl, sleep } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_REALSEND_SHOTS_DIR ?? '/tmp/realsend';
mkdirSync(shots, { recursive: true });
let world: World;
let page: Page;
const out: string[] = [];
const say = (line: string) => {
  out.push(line);
  console.log(`REALSEND ${line}`);
};

beforeAll(async () => {
  world = await startWorld({ seed: 11, talk: true, board: false });
  const target = await world.pairTarget();
  const made = await world.phone();
  page = made.page;
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
});
afterAll(async () => {
  writeFileSync(`${shots}/report.txt`, out.join('\n'));
  await world?.stop();
});

const probe = (p: Page) =>
  p.evaluate(() => {
    const bubbles = [...document.querySelectorAll<HTMLElement>('[data-transcript-kind="user"]')].filter(b =>
      (b.textContent ?? '').includes('invented'),
    );
    const b = bubbles[0];
    return {
      bubbles: bubbles.length,
      row: b?.getAttribute('data-send-row') ?? null,
      gallery: b?.querySelector('.fy-handoff-files, [data-tap-to-load]') !== null && b !== undefined,
      img: b?.querySelectorAll('img').length ?? 0,
      chips: b?.querySelectorAll('.fy-handoff-chip').length ?? 0,
      listShown: (b?.textContent ?? '').includes('Attached files'),
      pathShown: (b?.textContent ?? '').includes('/attachments/'),
      via: b?.querySelector('.fy-handoff-via-button') !== null && b !== undefined,
      text: (b?.textContent ?? '').slice(0, 160),
    };
  });

test('a short typed message with a picture, on its way, landed, after a reload', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(chatUrl(world));
  await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 300;
    const g = c.getContext('2d') as CanvasRenderingContext2D;
    g.fillStyle = '#cfe8ff';
    g.fillRect(0, 0, 480, 300);
    g.fillStyle = '#3b82c4';
    g.fillRect(30, 40, 420, 50);
    g.fillRect(30, 120, 240, 30);
    g.fillStyle = '#1d4f86';
    g.fillRect(30, 230, 150, 40);
    return c.toDataURL('image/png').split(',')[1] as string;
  });
  await page.locator('input[type="file"][accept="image/*"]:not([capture])').setInputFiles({
    name: 'invented-screen.png',
    mimeType: 'image/png',
    buffer: Buffer.from(b64, 'base64'),
  });
  await sleep(1500);
  await page.locator('[data-live-editor]').first().fill('The invented Continue button is hidden');
  await page.screenshot({ path: `${shots}/0-composer.png` });
  await page.evaluate(() => {
    const w = window as unknown as { __t: Record<string, number> };
    w.__t = {};
    const mark = () => {
      const bubble = [...document.querySelectorAll('[data-transcript-kind="user"]')].find(b => (b.textContent ?? '').includes('invented'));
      if (bubble && w.__t.bubble === undefined) w.__t.bubble = performance.now();
      if (bubble?.querySelector('img') && w.__t.img === undefined) w.__t.img = performance.now();
    };
    new MutationObserver(mark).observe(document.body, { childList: true, subtree: true, attributes: true });
    w.__t.click = performance.now();
  });
  await page.locator('[data-composer-send]').click();
  const samples: unknown[] = [];
  let shotWay = false;
  let landed = false;
  for (let i = 0; i < 120 && !landed; i += 1) {
    const s = await probe(page);
    samples.push(s);
    if (s.bubbles > 0 && !shotWay) {
      shotWay = true;
      await page.screenshot({ path: `${shots}/1-first-bubble.png` });
      say(`first bubble: ${JSON.stringify(s)}`);
    }
    if (s.row === 'landed') landed = true;
    await sleep(100);
  }
  say(`timing (ms after the click): ${JSON.stringify(await page.evaluate(() => { const t = (window as unknown as { __t: Record<string, number> }).__t; return { bubble: Math.round((t.bubble ?? NaN) - (t.click ?? 0)), img: Math.round((t.img ?? NaN) - (t.click ?? 0)) }; }))}`);
  const seen = new Set(samples.map(s => JSON.stringify({ ...(s as object), text: '' })));
  say(`distinct states during the send: ${seen.size}`);
  for (const state of seen) say(`state ${state}`);
  await sleep(3000);
  const after = await probe(page);
  await page.screenshot({ path: `${shots}/2-landed.png` });
  say(`landed: ${JSON.stringify(after)}`);
  await page.reload();
  await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
  await page.waitForFunction(() => (document.body.innerText ?? '').includes('invented Continue'), null, { timeout: 60_000 });
  await sleep(3000);
  const reloaded = await probe(page);
  await page.screenshot({ path: `${shots}/3-reloaded.png` });
  say(`after reload: ${JSON.stringify(reloaded)}`);
  const rows = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`);
  const mine = rows.text.split('\n').filter(l => l.includes('invented Continue'));
  say(`daemon rows holding the message: ${mine.length}`);
  for (const line of mine) say(`row: ${line.slice(0, 600)}`);
  expect(after.listShown).toBe(false);
  expect(reloaded.listShown).toBe(false);
});
