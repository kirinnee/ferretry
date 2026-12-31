/**
 * THE WAY PAST A NO, for real (docs/bypass.md): a ferret types a command its owner alone may run, on the real daemon with the real `fy`. The
 * refusal carries a line; the ferret sends it with one sentence; the owner's phone gets one Request, and Allow runs that command.
 *
 * - Allow: the project is off the list and the ferret is told in its chat;
 * - No: nothing happens and the ferret is told, with the owner's words where there are some;
 * - a card stands whole on a phone: who asks, what it is, the exact call, why, and both buttons in reach.
 *
 * Every word is made up. With FY_BYPASS_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const shots = process.env.FY_BYPASS_SHOTS_DIR;
const FY = new URL('../../../cli/bin/fy.ts', import.meta.url).pathname;
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

let world: World;
let page: Page;
let bearer = '';

const admin = async (method: string, path: string, body?: unknown): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body);
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
  return JSON.parse(answer.text);
};

/** The credential the daemon gave the talking ferret's pane (a made-up token of a throwaway home); it is never printed. */
async function ferretBearer(folder: string): Promise<string> {
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || entry.name !== 'talk-token') continue;
    const found = /fys_[A-Za-z0-9_-]{43}/u.exec(await readFile(join(entry.parentPath, entry.name), 'utf8'));
    if (found !== null) return found[0];
  }
  throw new Error('the pane left no credential file');
}

/** `fy` as the ferret types it in its pane. */
async function fy(words: readonly string[]) {
  const child = Bun.spawn(['bun', '--no-env-file', FY, ...words], {
    env: {
      PATH: process.env.PATH ?? '',
      HOME: world.daemon.home,
      FY_HOME: world.daemon.home,
      FY_URL: world.daemon.url,
      FY_SESSION_ID: TALK_FERRET,
      FY_SESSION_TOKEN: bearer,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, exit };
}

const until = async (what: string, holds: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 80; tries += 1) {
    if (await holds()) return;
    await sleep(500);
  }
  throw new Error(`never came: ${what}`);
};

const listed = async (name: string): Promise<boolean> => {
  const projects = (await admin('GET', '/v1/projects')) as readonly { name: string }[];
  return projects.some(each => each.name === name);
};

/** What was typed into the ferret's pane so far. */
const heard = async (): Promise<string> => await readFile(world.talk?.transcript.file() ?? '', 'utf8');

const shot = async (name: string): Promise<void> => {
  if (shots === undefined) return;
  // The notice after pairing names the machine and goes by itself: no picture holds it.
  await page
    .locator('[data-paired-toast]')
    .waitFor({ state: 'hidden', timeout: 20_000 })
    .catch(() => undefined);
  await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 75 });
};

/** Waits for it on the phone; what the phone shows instead is kept as a picture. */
const shows = async (what: Locator): Promise<void> => {
  try {
    await what.waitFor({ timeout: 90_000 });
  } catch (error) {
    await shot('0-not-there');
    throw error;
  }
};

/** The ferret is refused and asks: what it read on its screen at both steps. */
async function asks(project: string, why: string) {
  const refused = await fy(['project', 'remove', project]);
  expect(refused.exit).toBe(1);
  const code = /fy bypass ([a-z0-9]{6}) --why/u.exec(refused.err)?.[1];
  expect(code, refused.err).toBeDefined();
  const asked = await fy(['bypass', code as string, '--why', why]);
  expect([asked.exit, asked.err]).toEqual([0, '']);
  return { refused, asked };
}

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 41, relay: true, talk: true, board: false });
  bearer = await ferretBearer(join(world.daemon.home));
  for (const name of ['garden', 'orchard']) {
    const folder = join(world.daemon.home, '..', name);
    await mkdir(folder, { recursive: true });
    await admin('POST', '/v1/projects', { kind: 'existing-folder', path: folder });
  }
  const target = await world.pairTarget();
  ({ page } = await world.phone());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page.waitForFunction(
    () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
    null,
    { timeout: 90_000 },
  );
  if (await offer.isVisible())
    await page
      .getByRole('button', { name: 'Not now' })
      .click({ timeout: 10_000 })
      .catch(() => undefined);
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
});
afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

test('Allow: the refused command is asked for with one line, the phone shows it whole, and one press runs it', async () => {
  const { refused, asked } = await asks('garden', 'The garden page is finished, nobody works on it any more.');
  expect(await listed('garden')).toBe(true);
  process.stderr.write(`[bypass] refused: ${refused.err}[bypass] asked: ${asked.out}`);

  const card = page.locator('[data-requests-modal] [data-right-question]');
  await shows(card);
  // The answers stand at the window's foot, beside the card.
  const allow = page.locator('[data-right-question-answer="Allow"]');
  await allow.and(page.locator(':enabled')).waitFor({ timeout: 30_000 });
  await shot('1-card');
  const text = await card.innerText();
  expect(text).toContain('The garden page is finished');
  expect(await page.getByRole('dialog').innerText()).toContain('Tal asks to delete the project garden');
  expect(text).toMatch(/DELETE \/v1\/projects\/[^\s/]+/u);
  // Nothing of the reason or of the call runs out of sight inside the card either.
  const cut = await card
    .locator('pre')
    .evaluateAll(all => all.filter(each => each.scrollWidth > each.clientWidth).length);
  expect(cut, 'no text is cut').toBe(0);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide, 'nothing runs out to the side').toBeLessThanOrEqual(390);
  for (const label of ['Allow', 'No']) {
    const box = await page.locator(`[data-right-question-answer="${label}"]`).boundingBox();
    expect(box?.height ?? 0, `${label} is a finger's height`).toBeGreaterThanOrEqual(43);
    expect((box?.y ?? 9_999) + (box?.height ?? 0), `${label} is on the screen`).toBeLessThanOrEqual(844);
  }
  await sleep(700);
  await allow.click();
  await until('the project is off the list', async () => !(await listed('garden')));
  await shot('2-allowed');
  await until('the ferret is told', async () => (await heard()).includes('The owner allowed'));
  await card.waitFor({ state: 'detached', timeout: 60_000 });
});

test('No: nothing happens, and the ferret is told', async () => {
  await asks('orchard', 'It looks empty.');
  const no = page.locator('[data-right-question-answer="No"]');
  await shows(no);
  await page.emulateMedia({ colorScheme: 'dark' });
  await sleep(700);
  await shot('3-dark');
  await no.click();
  await until('the ferret is told', async () => (await heard()).includes('The owner said no'));
  expect(await listed('orchard')).toBe(true);
});
test('the chat after Allow: the row says it is done, the answer stands behind Show', async () => {
  await page.emulateMedia({ colorScheme: 'light' });
  await writeFile(join(world.daemon.home, '..', 'orchard', 'trees.md'), '# Trees\n\nThree apple trees and one pear tree. The pear tree bears every second year.\n');
  const projects = (await admin('GET', '/v1/projects')) as readonly { id: string; name: string }[];
  const orchard = projects.find(each => each.name === 'orchard');
  const read = await fetch(new URL(`/v1/projects/${orchard?.id}/files/content?path=trees.md`, world.daemon.url), { headers: { authorization: `Bearer ${bearer}` } });
  const said = await read.text();
  const code = /fy bypass ([a-z0-9]{6}) --why/u.exec(said)?.[1];
  expect(code, said).toBeDefined();
  expect((await fy(['bypass', code as string, '--why', 'To see which trees stand in the orchard.'])).exit).toBe(0);
  const allow = page.locator('[data-right-question-answer="Allow"]').and(page.locator(':enabled'));
  // The card just answered stands there until the next one is asked for.
  await sleep(3_000);
  const next = page.locator('[data-requests-next]');
  if (await next.isVisible()) await next.click();
  await shows(allow);
  await sleep(700);
  await allow.click();
  // The letter as the daemon typed it, from its own queue: this stand-in takes every line break for Enter, a real Claude takes the letter whole.
  let letter = '';
  await until('the letter with the answer', async () => {
    for (const entry of await readdir(world.daemon.home, { recursive: true, withFileTypes: true })) {
      if (entry.name !== 'queue.jsonl') continue;
      for (const line of (await readFile(join(entry.parentPath, entry.name), 'utf8')).split('\n')) {
        if (!line.includes('read files content')) continue;
        JSON.stringify(JSON.parse(line), (_, value: unknown) => {
          if (typeof value === 'string' && value.includes('[ferretry] The owner allowed') && value.length > letter.length) letter = value;
          return value;
        });
      }
    }
    return letter !== '';
  });
  process.stderr.write(`[row] letter: ${JSON.stringify(letter)}\n`);
  await sleep(3_000);
  process.stderr.write(`[row] heard whole: ${String((await heard()).includes('The answer:'))}\n`);
  for (const line of (await heard()).trim().split('\n')) {
    const each = JSON.parse(line) as { type: string; timestamp?: string; message?: unknown };
    process.stderr.write(`[file] ${each.type} ${each.timestamp ?? ''} ${JSON.stringify(each.message ?? '').slice(0, 150)}\n`);
  }
  const order = async (when: string) => {
    const rows = await page.locator('.fy-message-system').allInnerTexts();
    process.stderr.write(`[order ${when}] ${JSON.stringify(rows.map(each => each.replaceAll(/\s+/gu, ' ').slice(0, 90)))}\n`);
  };
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`);
  const row = page.locator('.fy-message-system').filter({ hasText: 'read files content' }).last();
  await shows(row);
  await order('at once');
  await row.scrollIntoViewIfNeeded();
  await sleep(1_000);
  await order('after 1 s');
  await shot('4-chat');
  process.stderr.write(`[row] ${JSON.stringify(await row.innerText())}\n`);
  await row.getByRole('button', { name: 'Show' }).click();
  await sleep(500);
  await row.scrollIntoViewIfNeeded();
  await shot('5-chat-open');
  process.stderr.write(`[open] ${JSON.stringify(await row.innerText())}\n`);
  const box = await row.evaluate(each => [each.scrollWidth, each.clientWidth, document.documentElement.scrollWidth]);
  process.stderr.write(`[wide] ${JSON.stringify(box)}\n`);
  await page.emulateMedia({ colorScheme: 'dark' });
  await sleep(500);
  await shot('6-chat-dark');
  await sleep(5_000);
  await order('after 8 s');
  await page.reload();
  await shows(row);
  await sleep(4_000);
  await order('loaded again');
  await shot('7-loaded-again');
});
