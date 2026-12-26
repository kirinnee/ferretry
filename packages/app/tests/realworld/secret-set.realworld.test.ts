/**
 * MANY SECRETS ON ONE CARD, in a real phone browser over the real daemon (docs/input-requests.md, "Typed secrets and
 * ordinary rows on one card"). A ferret asks for five secrets and two plain answers in ONE `secret_request`; the card stands
 * where the owner really meets it, the agenda's ask page.
 *
 * - with the phone keyboard open (the window cut to what a keyboard leaves) Send can still be reached and pressed;
 * - a press that leaves a replacing row unticked saves the rest and says why, and the SECOND press saves at once;
 * - the ferret reads only the names and what became of them, and the plain answers;
 * - no typed value stands anywhere in the daemon's home but the Vault (which keeps it encrypted), failing press included.
 *
 * Every name and value is made up. With FY_SECRET_SET_SHOTS_DIR set it saves pictures (390 px, the Paint look).
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
// Every address but loopback goes to a dead local proxy (the bad-network rig's own switch, read by the shared Chromium launch), so
// this browser cannot reach the live relay (*.workers.dev), a tunnel or anything else; and the test counts every request it TRIES.
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
const hostsAsked = new Set<string>();
let requestsAsked = 0;
const isLoopback = (host: string): boolean =>
  host === '' || host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host.endsWith('.localhost');
const shots = process.env.FY_SECRET_SET_SHOTS_DIR;
let world: World;
let page: Page;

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
/** The agenda draws the card in its list AND in the open dialog: the owner works in the dialog, the last copy in the page. */
const card$ = () => page.locator('[data-input-secret-set]').last();
const sleep = (ms: number) => page.waitForTimeout(ms);

const VALUES = {
  a: 'made-up-aaaa-1111',
  b: 'made-up-bbbb-2222',
  d: 'made-up-dddd-4444',
  e: 'made-up-eeee-5555',
} as const;
const NOTE = 'use the small plan';
const ROWS = [
  { id: 'a', kind: 'secret', name: 'DEMO_PHONE_KEY', scope: 'machine', why: 'signs the demo phone page in' },
  { id: 'b', kind: 'secret', name: 'DEMO_SMS_TOKEN', scope: 'machine', why: 'already stored: the new one replaces it' },
  { id: 'c', kind: 'secret', name: 'DEMO_SPARE_KEY', scope: 'machine', why: 'left empty on purpose' },
  { id: 'd', kind: 'secret', name: 'DEMO_SECOND_KEY', scope: 'machine', why: 'a second new one' },
  { id: 'e', kind: 'secret', name: 'DEMO_LAST_KEY', scope: 'machine', why: 'the last one' },
  { id: 'region', kind: 'one', label: 'Which demo region?', options: ['EU', 'US'] },
  { id: 'note', kind: 'text', label: 'Anything the ferret should know?' },
];

let card = '';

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
const standingIn = async (values: readonly string[]): Promise<string[]> => {
  const hits: string[] = [];
  for (const path of await filesUnder(world.daemon.home)) {
    const bytes = await readFile(path).catch(() => undefined);
    if (bytes === undefined) continue;
    const text = bytes.toString('latin1');
    const base = Buffer.from(bytes).toString('base64');
    for (const value of values)
      if (text.includes(value) || base.includes(Buffer.from(value).toString('base64'))) hits.push(`${path}`);
  }
  return hits;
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
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  const named = await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
  if (named.status !== 200) throw new Error(`naming the machine answered ${named.status}`);
  // DEMO_SMS_TOKEN already holds a value: the card must say it replaces one.
  const old = await world.adminCall('POST', '/v1/secrets', { name: 'DEMO_SMS_TOKEN', value: 'made-up-old-0000' });
  if (old.status !== 200) throw new Error(`storing the old value answered ${old.status}: ${old.text.slice(0, 200)}`);
  const asked = await asFerret('POST', '/v1/agent/tools', {
    tool: 'secret_request',
    input: { prompt: 'I need these to run the demo phone page', rows: ROWS },
  });
  if (asked.status !== 200) throw new Error(`secret_request answered ${asked.status}: ${asked.text.slice(0, 300)}`);
  const view = JSON.parse(asked.text) as { data?: { id?: string }; id?: string };
  card = view.data?.id ?? view.id ?? '';
  if (!/^A\d+$/u.test(card)) throw new Error(`no card id in ${asked.text.slice(0, 300)}`);
  const target = await world.pairTarget();
  const phone = await world.phone();
  ({ page } = phone);
  phone.context.on('request', request => {
    requestsAsked += 1;
    hostsAsked.add(new URL(request.url()).hostname);
  });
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

/** With FY_SECRET_SET_KEEP_HOME set, the home is stopped and copied there at the end, for the older-build run (made-up values only). */
const keep = process.env.FY_SECRET_SET_KEEP_HOME;
afterAll(async () => {
  if (keep !== undefined && world !== undefined) {
    await rm(keep, { recursive: true, force: true });
    // The daemon is still up (its own stop ends the private tmux); a socket is not copied, and the terminals folder holds only that.
    await cp(world.daemon.home, keep, {
      recursive: true,
      filter: source => !source.endsWith('.sock') && !source.includes('/state/terminals'),
    });
  }
  await world?.stop().catch(() => undefined);
});

const cardUrl = () =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda/${encodeURIComponent(TALK_FERRET)}/${card}`;

const shot = async (name: string): Promise<void> => {
  if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 78 });
};

const fillBox = async (id: string, value: string): Promise<void> => {
  const box = card$().locator(`[data-input-field="${id}"]`);
  await box.scrollIntoViewIfNeeded();
  await box.fill(value);
};

test('the card stands in the agenda, and Send can be reached and pressed with the phone keyboard open', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(cardUrl());
  await card$().waitFor({ timeout: 90_000 });
  await sleep(2_000);
  await closeBanners();
  // The look the owner sees: Paint, light.
  await page.evaluate(() => {
    const root = document.documentElement;
    root.setAttribute('data-style', 'paint');
    root.setAttribute('data-palette', 'watercolour');
    root.setAttribute('data-mode', 'light');
  });
  await sleep(500);
  expect(await card$().locator('[data-input-row-kind="secret"]').count()).toBe(5);
  expect(await card$().locator('[data-input-row="b"] [data-input-row-replaces]').count()).toBe(1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(0);
  await shot('card-390-paint-fresh');

  // The keyboard of a phone leaves about 330 px less: the window the card has is what is left of 844.
  await page.setViewportSize({ width: 390, height: 500 });
  await fillBox('a', VALUES.a);
  await fillBox('b', VALUES.b);
  await fillBox('d', VALUES.d);
  await fillBox('e', VALUES.e);
  await card$().locator('[data-input-row="region"] [role="radio"]').first().click();
  await card$().locator('[data-input-row="note"] input').fill(NOTE);
  // THE POINT: with the keyboard still open (the box has focus), scroll to Send and prove it is whole inside the window.
  const send = card$().locator('[data-input-send]');
  await send.scrollIntoViewIfNeeded();
  const box = await send.boundingBox();
  expect(box).not.toBeNull();
  expect(box && box.y >= 0 && box.y + box.height <= 500).toBe(true);
  expect(await send.isEnabled()).toBe(true);
  await shot('card-390-keyboard-send');

  // Press it with the replacing row NOT ticked: the others are saved, DEMO_SMS_TOKEN is refused and says why.
  await send.click();
  await card$().locator('[data-input-row="a"] [data-input-row-status]').waitFor({ timeout: 30_000 });
  expect((await card$().locator('[data-input-row="a"] [data-input-row-status]').textContent())?.trim()).toBe('Saved.');
  expect(await card$().locator('[data-input-row="a"] input[type="password"]').count()).toBe(0);
  expect(await card$().locator('[data-input-row="b"] [data-input-row-status]').textContent()).toContain('Not saved');
  // The boxes are empty and no typed value stands anywhere on the page.
  const html = await page.evaluate(() => document.body.innerHTML);
  for (const value of Object.values(VALUES)) expect(html).not.toContain(value);
  await shot('card-390-half-done');
  // The ferret has been told nothing yet.
  const waited = await asFerret('POST', '/v1/agent/tools', {
    tool: 'input_wait',
    input: { id: card, timeoutMs: 1000 },
  });
  expect(waited.text).toContain('some rows are saved');
}, 600_000);

test('the second press saves at once, the ferret is told, and no typed value stands in the home but the Vault', async () => {
  await page.setViewportSize({ width: 390, height: 500 });
  await fillBox('b', VALUES.b);
  await card$().locator('[data-input-row-tick="b"]').check();
  await card$().locator('[data-input-send]').scrollIntoViewIfNeeded();
  await card$().locator('[data-input-send]').click();
  await page.waitForFunction(() => document.querySelector('[data-input-secret-set]') === null, null, {
    timeout: 30_000,
  });
  const told = await asFerret('POST', '/v1/agent/tools', { tool: 'input_wait', input: { id: card, timeoutMs: 5000 } });
  expect(told.text).toContain('was answered');
  expect(told.text).toContain('DEMO_PHONE_KEY');
  expect(told.text).toContain('Not given: DEMO_SPARE_KEY');
  expect(told.text).toContain('Which demo region?: EU');
  for (const value of Object.values(VALUES)) expect(told.text).not.toContain(value);
  const listed = (await world.adminCall('GET', '/v1/secrets')).text;
  for (const name of ['DEMO_PHONE_KEY', 'DEMO_SMS_TOKEN', 'DEMO_SECOND_KEY', 'DEMO_LAST_KEY'])
    expect(listed).toContain(name);
  expect(listed).not.toContain('DEMO_SPARE_KEY');
  for (const value of Object.values(VALUES)) expect(listed).not.toContain(value);
  // Nothing was even asked of an address outside this machine (the live relay's workers.dev included).
  const outside = [...hostsAsked].filter(host => !isLoopback(host));
  console.log(
    `REQUESTS: ${requestsAsked} asked of ${[...hostsAsked].sort().join(', ')}; outside loopback: ${outside.length}`,
  );
  expect(outside).toEqual([]);
  // THE SEARCH: the whole home, every file, as text and as base64 — a value anywhere but the Vault's own encrypted store is a leak.
  const where = await standingIn(Object.values(VALUES));
  console.log(`HOME SEARCH: ${(await filesUnder(world.daemon.home)).length} files read, ${where.length} hits`);
  expect(where).toEqual([]);
}, 600_000);

test.skipIf(keep === undefined)(
  'an open card is left in the home for the older build (made-up rows, not pressed)',
  async () => {
    const left = await asFerret('POST', '/v1/agent/tools', {
      tool: 'secret_request',
      input: {
        prompt: 'A second card, left open on purpose',
        rows: [
          { id: 'x', kind: 'secret', name: 'DEMO_OPEN_ONE', scope: 'machine', why: 'left open' },
          { id: 'y', kind: 'secret', name: 'DEMO_OPEN_TWO', scope: 'machine', why: 'left open' },
          { id: 'z', kind: 'text', label: 'A plain answer' },
        ],
      },
    });
    expect(left.status).toBe(200);
    const open = (await world.adminCall('GET', '/v1/input-requests')).text;
    console.log(`OPEN CARDS BEFORE STOP: ${open.length} bytes, ${(open.match(/DEMO_OPEN_ONE/gu) ?? []).length} names`);
    expect(open).toContain('DEMO_OPEN_ONE');
  },
  120_000,
);
