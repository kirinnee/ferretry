/**
 * THE REAL START WITH A PHOTO (the shared message box on New ferret). The real signed app, a real sandbox daemon with a stand-in agent
 * program (no account, no network), a real Chromium on a phone. Two things are proved end to end, not against a stand-in daemon:
 *
 *   1. a file added in the box and Start: the daemon starts ONE ferret and the file is in that ferret's own attachments folder,
 *      named in its first turn;
 *   2. a start whose answer is LOST (the daemon got it, the page never heard), then a reload, the same file added again and Start:
 *      still ONE ferret for those words, never two.
 *
 * Made-up words only. Loopback only; every port the sandbox's own.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);

let world: World;
let page: Page;
let context: BrowserContext;

const sum = (bytes: Uint8Array | string): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const WORDS_ONE = 'Please read the notes file and say what is in it';
const WORDS_TWO = 'Please read the second notes file and list its lines';

interface Summary {
  readonly id: string;
  readonly folder?: string;
}
const ferrets = async (): Promise<readonly Summary[]> => {
  const answer = await world.adminCall('GET', '/v1/ferrets');
  expect(answer.status).toBe(200);
  const parsed = JSON.parse(answer.text) as { ferrets?: Summary[] } | Summary[];
  return (Array.isArray(parsed) ? parsed : (parsed.ferrets ?? [])).filter(each => each.id !== TALK_FERRET);
};
const newPage = `/d/`;

const fillAndAttach = async (words: string, name: string, content: string): Promise<void> => {
  // The machine's one runtime is read when the page opens: a page that read it too early says "No runtime" and is opened again.
  for (let turn = 0; turn < 8; turn += 1) {
    await sleep(2_500);
    const said = await page.evaluate(() => document.body.innerText);
    if (!said.includes('No runtime') && !said.includes('Choose a runtime first')) break;
    await page.reload();
  }
  const box = page.locator('[data-new-ferret-composer] textarea');
  await box.waitFor({ timeout: 40_000 }).catch(async (error: unknown) => {
    const text = await page.evaluate(() => document.body.innerText.replace(/\s+/gu, ' ').slice(0, 400));
    throw new Error(`the box did not come at ${page.url().split('#')[0]}: ${text} (${String(error).slice(0, 80)})`);
  });
  const talk = (await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}`)).text;
  const folder = (JSON.parse(talk) as { folder?: string }).folder ?? '';
  const folderField = page.locator('#fy-new-ferret-folder');
  await folderField.fill(folder);
  await box.fill(words);
  await page
    .locator('input[type="file"]:not([accept])')
    .last()
    .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });
  await page.waitForSelector(`text=${name}`, { timeout: 30_000 });
};

const startPressed = async (): Promise<void> => {
  const start = page.getByRole('button', { name: 'Start ferret' });
  await page.waitForFunction(
    () => [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Start ferret' && !b.disabled),
    null,
    { timeout: 60_000 },
  );
  await start.click();
};

beforeAll(async () => {
  world = await startWorld({ seed: 17, talk: true, board: false });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  // The code goes in AFTER, in the page: no tool echoes it, and it is never logged or screenshotted.
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
}, 900_000);

afterAll(async () => {
  await world?.stop();
});

describe('New ferret with a photo, against a real daemon', () => {
  test('a file in the box and Start: one ferret, and the file is in its attachments folder, named in its first turn', async () => {
    const before = (await ferrets()).length;
    await page.goto(`${world.siteOrigin}${newPage}${encodeURIComponent(world.daemonId)}/new`);
    await fillAndAttach(WORDS_ONE, 'notes.txt', 'line one\nline two');
    await startPressed();
    await page.waitForFunction(() => /\/ferrets\/[^/]+\/chat/u.test(window.location.pathname), null, {
      timeout: 120_000,
    });
    const after = await ferrets();
    expect(after.length, 'exactly one new ferret').toBe(before + 1);
    const id = /\/ferrets\/([^/]+)\/chat/u.exec(new URL(page.url()).pathname)?.[1] ?? '';
    const folder = join(world.daemon.home, 'state', 'sessions', id);
    // The stand-in agent's file is the photo whole: the same checksum as what was added.
    expect(sum(await readFile(join(folder, 'attachments', 'notes.txt')))).toBe(sum('line one\nline two'));
    expect(await readFile(join(folder, 'turns', 'turn-001.md'), 'utf8')).toContain('notes.txt');
    expect(await readdir(join(folder, 'attachments'))).toEqual(['notes.txt']);
  });

  test('a start whose answer is lost, a reload and the same file again: still ONE ferret for those words', async () => {
    const before = (await ferrets()).length;
    await page.goto(`${world.siteOrigin}${newPage}${encodeURIComponent(world.daemonId)}/new`);
    await fillAndAttach(WORDS_TWO, 'second.txt', 'alpha\nbeta');
    world.blackoutReplies();
    await startPressed();
    // The daemon gets the request; the page never hears: it keeps its words and says so (it asks again by itself once or twice).
    await sleep(15_000);
    world.endBlackout();
    await sleep(3_000);
    await page.reload();
    // The words are back from the kept form; the file is not (it was never kept), and the page says so before Start can be pressed.
    const box = page.locator('[data-new-ferret-composer] textarea');
    await box.waitFor({ timeout: 90_000 });
    const known = await ferrets();
    if (known.length === before + 1) {
      // The daemon had already made it and the page learned of it by its question: it leads there, and no second one is made.
      await page.waitForFunction(() => /\/ferrets\/[^/]+\/chat/u.test(window.location.pathname) || true, null, {
        timeout: 5_000,
      });
    }
    if (!/\/ferrets\/[^/]+\/chat/u.test(new URL(page.url()).pathname)) {
      await page
        .locator('input[type="file"]:not([accept])')
        .last()
        .setInputFiles({ name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('alpha\nbeta') });
      await page.waitForSelector('text=second.txt', { timeout: 30_000 });
      await startPressed();
      await page.waitForFunction(() => /\/ferrets\/[^/]+\/chat/u.test(window.location.pathname), null, {
        timeout: 120_000,
      });
    }
    const after = await ferrets();
    expect(after.length, 'one ferret, never two').toBe(before + 1);
    const id = /\/ferrets\/([^/]+)\/chat/u.exec(new URL(page.url()).pathname)?.[1] ?? '';
    expect(sum(await readFile(join(world.daemon.home, 'state', 'sessions', id, 'attachments', 'second.txt')))).toBe(
      sum('alpha\nbeta'),
    );
    void context;
  });
});
