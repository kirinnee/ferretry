/**
 * THROWAWAY (never merged): the real press of a limited device (`pair --limited`), in a real Chrome at 390 wide, over the
 * real daemon of the branch it runs in. Steps: 1 answer a choice, 2 "Got it", 3 type an answer and send, 5 chat; 4 (Approve in
 * a Spec tab) is probed through the board route when the world has a board task. Nothing is asserted until the end: every
 * step prints one line "LIMITED step N: PASS|FAIL ..." with what the page said, and a picture, so one run tells everything.
 * Words are made up.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const dir = process.env.FY_LIMITED_DIR ?? '/tmp/limited-shots';
const FULL = process.env.FY_LIMITED_FULL === '1';
let world: World;
let page: Page;
let context: BrowserContext;
const ids: Record<string, string> = {};
const results: string[] = [];

type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;
const asTalk = (method: string, path: string, body?: unknown) =>
  (world.adminCall as unknown as Call)(method, path, body, TALK_FERRET);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const raise = async (key: string, subject: string, extra: Record<string, unknown>) => {
  const answered = await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, {
    action: 'add',
    title: subject,
    subject,
    why: 'Made-up words for a limited-device check.',
    premise: 'The garden party is almost planned.',
    context: 'Nothing else waits on it.',
    howToResolve: 'Pick one.',
    ...extra,
  });
  if (answered.status !== 200) throw new Error(`raising ${key} answered ${answered.status}: ${answered.text.slice(0, 300)}`);
  const items = (JSON.parse(answered.text) as { items: { id: string; subject: string }[] }).items;
  const fresh = items.find(item => item.subject === subject);
  if (fresh === undefined) throw new Error(`raising ${key} made no item`);
  ids[key] = fresh.id;
};

const stateOf = async (key: string): Promise<string> => {
  const board = JSON.parse((await asTalk('GET', `/v1/ferrets/${TALK_FERRET}/agenda`)).text) as {
    items: { id: string }[];
    resolved?: { id: string }[];
  };
  const open = board.items.some(each => each.id === ids[key]);
  const done = (board.resolved ?? []).some(each => each.id === ids[key]);
  return `open=${open} resolved=${done}`;
};

beforeAll(async () => {
  await mkdir(dir, { recursive: true });
  world = await startWorld({ seed: 31, talk: true, board: false });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as { etag: string };
  await world.adminCall('PUT', '/v1/config/file', { path: 'host.yaml', text: 'name: Garden computer\n', etag: hostFile.etag });
  // The mint: the same body the CLI sends for `fy pair --limited`.
  const minted = await world.adminCall('POST', '/v1/pair/code', FULL ? {} : { grants: 'limited' });
  if (minted.status !== 200 && minted.status !== 201) throw new Error(`mint answered ${minted.status}: ${minted.text.slice(0, 200)}`);
  const body = JSON.parse(minted.text) as { code: string; pairUrl?: string; grants?: string };
  console.log(`LIMITED mint: status ${minted.status} grants=${body.grants ?? '(not named)'} full=${FULL}`);
  const fragment = new URL(body.pairUrl ?? '').hash.slice(1);
  const fields = new Map(
    fragment
      .split(';')
      .slice(1)
      .map(part => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]),
  );
  ({ context, page } = await world.phone());
  await page.goto(`${world.siteOrigin}/pair`);
  await page.evaluate(
    value => {
      window.location.hash = value;
    },
    `v1;url=${encodeURIComponent(world.daemonOrigin)};code=${body.code};fp=${fields.get('fp') ?? ''}`,
  );
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
  const nameCard = page.getByRole('button', { name: 'Not now' }).first();
  if ((await nameCard.count()) > 0) await nameCard.click({ timeout: 3_000 }).catch(() => undefined);
});

afterAll(async () => {
  console.log(`LIMITED SUMMARY (${FULL ? 'FULL device' : 'LIMITED device'}):\n${results.join('\n')}`);
  await world?.stop();
});

const agendaUrl = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;
const itemUrl = (key: string) => `${agendaUrl()}/${encodeURIComponent(ids[key] ?? '')}`;

const checks = async (): Promise<{ sideways: boolean; text: string }> =>
  page.evaluate(() => ({
    sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
    text: (document.body.innerText ?? '').replace(/\s+/gu, ' ').slice(0, 1500),
  }));

const record = async (step: string, key: string | undefined, pass: boolean, note: string, shot: string) => {
  await page.screenshot({ path: `${dir}/${shot}.png` }).catch(() => undefined);
  const state = key === undefined ? '' : await stateOf(key);
  const line = `LIMITED step ${step}: ${pass ? 'PASS' : 'FAIL'} | ${note} | machine: ${state}`;
  results.push(line);
  console.log(line);
};

const SENTENCE = /read and chat/iu;
const press = async (name: string | RegExp): Promise<boolean> => {
  const button = page.getByRole('button', { name }).first();
  if ((await button.count()) === 0) return false;
  await button.click({ timeout: 10_000 }).catch(() => undefined);
  return true;
};

test('step 1: press an answer', async () => {
  await showOnly('q');
  await sleep(1000);
  await sleep(1500);
  const pressed = await press(/^saturday/iu);
  await sleep(4000);
  const { sideways, text } = await checks();
  const said = SENTENCE.test(text);
  const sending = /sending|sent\b/iu.test(text);
  const state = await stateOf('q');
  const stillOpen = state.includes('open=true') && state.includes('resolved=false');
  const pass = FULL ? !said && !stillOpen : pressed && said && !sideways && stillOpen && !/sending…|sending\.\.\./iu.test(text);
  await record('1', 'q', pass, `pressed=${pressed} sentence=${said} sideways=${sideways} sendingWords=${sending} text="${text.slice(0, 400)}"`, 'step1');
});

test('step 2: Got it', async () => {
  await showOnly('n');
  await sleep(1000);
  await sleep(1500);
  const pressed = await press(/^got it/iu);
  await sleep(4000);
  const { sideways, text } = await checks();
  const said = SENTENCE.test(text);
  const state = await stateOf('n');
  const stillOpen = state.includes('open=true') && state.includes('resolved=false');
  const pass = FULL ? !said && !stillOpen : pressed && said && !sideways && stillOpen;
  await record('2', 'n', pass, `pressed=${pressed} sentence=${said} sideways=${sideways} text="${text.slice(0, 400)}"`, 'step2');
});

test('step 3: type an answer and send', async () => {
  await showOnly('o');
  await sleep(1000);
  await sleep(1500);
  const field = page.getByRole('textbox').first();
  const hasField = (await field.count()) > 0;
  if (hasField) await field.fill('Potato salad and lemonade');
  const pressed = await press(/^(send|submit|answer|done)/iu);
  await sleep(4000);
  const { sideways, text } = await checks();
  const said = SENTENCE.test(text);
  const state = await stateOf('o');
  const stillOpen = state.includes('open=true') && state.includes('resolved=false');
  const pass = FULL ? !said && !stillOpen : hasField && pressed && said && !sideways && stillOpen;
  await record('3', 'o', pass, `field=${hasField} pressed=${pressed} sentence=${said} sideways=${sideways} text="${text.slice(0, 400)}"`, 'step3');
});

test('step 4: approve a spec (board route probe)', async () => {
  const probe = await world.adminCall('GET', '/v1/board/tasks');
  const note = `GET /v1/board/tasks as admin answered ${probe.status} ${probe.text.slice(0, 160).replace(/\s+/gu, ' ')}`;
  results.push(`LIMITED step 4: NOT RUN through the page (no plan item can be raised in this rig; ${note})`);
  console.log(results[results.length - 1]);
  expect(true).toBe(true);
});

test('step 5: send a chat message (must work)', async () => {
  await page.goto(chatUrl(world));
  await sleep(1000);
  await page.locator('[data-composer-send]').first().waitFor({ timeout: 60_000 });
  const field = page.getByRole('textbox').last();
  await field.click();
  await page.keyboard.type('Hello from the limited phone');
  await page.locator('[data-composer-send]').first().click();
  await sleep(6000);
  const { sideways, text } = await checks();
  const shown = /Hello from the limited phone/u.test(text);
  const refused = SENTENCE.test(text);
  await record('5', undefined, shown && !refused && !sideways, `shown=${shown} refusedSentence=${refused} sideways=${sideways} text="${text.slice(0, 300)}"`, 'step5');
});

const RAISES: Record<string, [string, Record<string, unknown>]> = {
  q: [
    'Which day for the picnic',
    {
      ask: { kind: 'multiple-choice', options: [{ label: 'Saturday' }, { label: 'Sunday' }] },
      recommendation: { decision: 'Saturday', why: 'the forecast is dry.' },
    },
  ],
  n: ['The tent arrived', { kind: 'info' }],
  o: ['What to cook for the picnic', { ask: { kind: 'open-question' } }],
};
/** Only this item is on the machine's agenda (the others are taken off by the admin), then the deck is opened on the phone. */
const showOnly = async (key: string): Promise<void> => {
  for (const [other, id] of Object.entries(ids)) {
    if (other !== key) await asTalk('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id }).catch(() => undefined);
  }
  const [subject, extra] = RAISES[key] ?? ['x', {}];
  if (ids[key] === undefined) await raise(key, subject, extra);
  await page.goto(agendaUrl());
  await sleep(2500);
  if (key === 'n') {
    await page.getByText(/^Updates/u).first().click().catch(() => undefined);
    await sleep(1000);
  }
  await page.getByText(subject, { exact: true }).first().click({ timeout: 15_000 }).catch(() => undefined);
  await sleep(3000);
};
