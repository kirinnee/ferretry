/**
 * A SIGN-IN ITEM IS ONE CARD, in a real browser over the real daemon: a ferret asks for a secret, the ask's page draws the Vault card
 * with the card's own words as the page title, and that title stands ONCE in the whole page (never again as "What I need from you"),
 * at 390 and 1280. Every name and value is made up. With FY_SIGN_IN_SHOTS_DIR set it saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
// Every address but loopback goes to a dead local proxy, so this browser cannot reach the live relay or anything else.
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
const shots = process.env.FY_SIGN_IN_SHOTS_DIR;
const PROMPT = 'I need the demo phone key to sign the page in';
const ROWS = [
  { id: 'a', kind: 'secret', name: 'DEMO_PHONE_KEY', scope: 'machine', why: 'signs the demo phone page in' },
];
let world: World;
let page: Page;
let card = '';
const sleep = (ms: number) => page.waitForTimeout(ms);

/**
 * The talking ferret's own bearer, which its stand-in pane left in the sandbox home (the daemon issued it at the start; it is a
 * made-up token of a throwaway home). It is the one credential the agent tools accept for a ferret, and it
 * is never printed.
 */
const ferretBearer = async (): Promise<string> => {
  for (const path of await filesUnder(world.daemon.home)) {
    if (!path.endsWith('talk-token')) continue;
    const found = /fys_[A-Za-z0-9_-]{43}/u.exec(await readFile(path, 'utf8').catch(() => ''));
    if (found !== null) return found[0];
  }
  const state = (await asAdmin('GET', `/v1/ferrets/${TALK_FERRET}`)).text.slice(0, 160);
  throw new Error(`the talking ferret's pane left no credential file; its record says: ${state}`);
};
/** A call AS the talking ferret, with its own bearer. */
const asFerret = async (method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> => {
  const response = await fetch(`${world.daemon.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await ferretBearer()}`,
      'content-type': 'application/json',
      'x-ferretry-client': 'cli',
      'x-fy-request-id': crypto.randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
};
const asAdmin = (method: string, path: string) => world.adminCall(method, path);

/** The files of the home, walked, each read whole: where a typed value could be, besides the Vault's encrypted one. */
const filesUnder = async (dir: string): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else if (entry.isFile()) found.push(path);
  }
  return found;
};

/** A notice may stand over the page (the passkey offer); it is waved off by its quiet button, never by a close button that could be the card's own. */
const closeBanners = async (): Promise<void> => {
  const quiet = page.locator('[data-first-passkey-offer] [data-step-quiet]').first();
  if ((await quiet.count()) > 0) await quiet.evaluate(button => (button as HTMLElement).click()).catch(() => undefined);
  await sleep(300);
};

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 12, talk: true, board: false });
  const asked = await asFerret('POST', '/v1/agent/tools', {
    tool: 'secret_request',
    input: { prompt: PROMPT, rows: ROWS },
  });
  if (asked.status !== 200) throw new Error(`secret_request answered ${asked.status}: ${asked.text.slice(0, 300)}`);
  const view = JSON.parse(asked.text) as { data?: { id?: string }; id?: string };
  card = view.data?.id ?? view.id ?? '';
  if (!/^A\d+$/u.test(card)) throw new Error(`no card id in ${asked.text.slice(0, 300)}`);
  const target = await world.pairTarget();
  const phone = await world.phone();
  ({ page } = phone);
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible())
    await page
      .locator('[data-step-quiet]')
      .first()
      .evaluate(button => (button as HTMLElement).click());
  await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});

afterAll(async () => {
  await world?.stop().catch(() => undefined);
});

const cardUrl = () =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${encodeURIComponent(TALK_FERRET)}/${card}`;

const shot = async (name: string): Promise<void> => {
  if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 78 });
};

for (const mode of ['light', 'dark'] as const)
  for (const [name, width, height] of [
    ['390', 390, 844],
    ['1280', 1280, 900],
  ] as const)
    test(`a sign-in item draws its sentence once, in one card, at ${name}, ${mode}`, async () => {
      await page.setViewportSize({ width, height });
      await page.goto(cardUrl());
      await page.locator('[data-input-field="a"]').last().waitFor({ timeout: 90_000 });
      await sleep(2_000);
      await closeBanners();
      await page.evaluate(mode => {
        const root = document.documentElement;
        root.setAttribute('data-style', 'paint');
        root.setAttribute('data-palette', 'watercolour');
        root.setAttribute('data-mode', mode);
      }, mode);
      await sleep(500);
      // The sentence that stood twice is the page's TITLE (the card's own words): it stands once in the whole ask page, never again under it.
      const title = (await page.locator('[data-ask-page] h1').first().innerText()).trim();
      const words = await page.locator('[data-ask-page]').first().innerText();
      expect(title).not.toBe('');
      expect(words.split(title).length - 1, `the title "${title}" stands once on the page`).toBe(1);
      expect(words).not.toContain('Answer it in its input form');
      // The ferret's own sentence about the whole ask stands once, as plain text marked as its words.
      expect(await page.locator('[data-input-agent-says]').last().innerText()).toMatch(
        new RegExp(` says: “${PROMPT}”$`, 'u'),
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);
      await shot(`sign-in-${name}-${mode}`);
    });
