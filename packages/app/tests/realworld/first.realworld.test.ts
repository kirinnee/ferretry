/**
 * WHAT STANDS STILL FOR THE OWNER MUST BE SAID: one thing waits at a time (a command, a dialog, a paid call, a move the Warden proposes, a signed-out
 * GitHub account, a plain question), and the first page, the sidebar, the menu's count and the Inbox are read at 390 and at 1280. Made-up words only.
 */
import { setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { providedFor } from '../../../core/kernel/manifest/implement.ts';
import { pageSettled } from '../support/browser/index.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(1_400_000);
const shots = process.env.SHOTS ?? '/tmp/first';
mkdirSync(shots, { recursive: true });
type Who = 'limited' | 'full';
const say = (kind: string, value: Record<string, unknown>): void => {
  const line = JSON.stringify({ kind, ...value });
  appendFileSync(join(shots, 'facts.jsonl'), `${line}\n`);
  console.log(`RIGHTS ${line.slice(0, 1100)}`);
};
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
const first = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]?.slice(0, 240) ?? '';

let world: World;
interface Answer { status: number; text: string }
type Admin = (method: string, path: string, body?: unknown, ferret?: string) => Promise<Answer>;
const admin: Admin = (method, path, body, ferret) => (world.adminCall as Admin)(method, path, body, ferret);


const target = async (grants: Who): Promise<{ code: string; fp: string }> => {
  const minted = await admin('POST', '/v1/pair/code', { grants });
  if (minted.status >= 300) throw new Error(`minting a ${grants} code answered ${minted.status}`);
  const body = JSON.parse(minted.text) as { code: string; pairUrl?: string };
  const fp = /(?:^|;)fp=([^;]*)/u.exec(new URL(body.pairUrl ?? 'http://x/#').hash)?.[1] ?? '';
  return { code: body.code, fp };
};
interface Seat { who: Who; page: Page; context: BrowserContext; errors: string[] }
const seat = async (who: Who, wide: number): Promise<Seat> => {
  const { code, fp } = await target(who);
  const phone = await world.phone();
  const context = wide === 390 ? phone.context : await phone.context.browser()!.newContext({ serviceWorkers: 'allow', viewport: { height: 800, width: wide } });
  const page = wide === 390 ? phone.page : await context.newPage();
  const errors: string[] = [];
  page.on('console', one => void (one.type() === 'error' && errors.push(one.text().slice(0, 200))));
  page.on('pageerror', one => void errors.push(`page error: ${one.message.slice(0, 200)}`));
  await page.goto(`${world.siteOrigin}/pair`);
  await page.evaluate(hash => void (window.location.hash = hash), `v1;url=${encodeURIComponent(world.daemonOrigin)};code=${code};fp=${fp}`);
  await pageSettled(page, 60_000);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  say('paired', { who });
  return { who, page, context, errors };
};

const still = async (page: Page): Promise<void> => {
  let last = '';
  for (let turn = 0; turn < 16; turn += 1) {
    const now = await page.evaluate(() => `${location.href}|${document.body.innerText.length}|${document.querySelectorAll('*').length}`).catch(() => '');
    if (now === last && now !== '') return;
    last = now;
    await sleep(450);
  }
};
const open = async ({ page }: Seat, path: string): Promise<void> => {
  await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`, { timeout: 45_000 });
  await still(page);
  const later = page.getByRole('button', { name: 'Not now' }).first();
  if (await later.isVisible().catch(() => false)) await later.click({ timeout: 3_000 }).catch(() => undefined);
  await still(page);
};

interface Port { raise(input: unknown, meta: unknown): Promise<unknown>; close(id: unknown, input: unknown, meta: unknown): Promise<unknown> }
/** The daemon's own asks port, as the plugin named holds it. */
const portOf = (plugin: string): Port => {
  const host = (world.daemon as unknown as { host: { plugins: Map<string, { half?: { provides?: Record<string, unknown> } }> } }).host;
  const provided = host.plugins.get('asks')?.half?.provides?.asksV2;
  if (provided === undefined) throw new Error('the asks plugin is not running');
  return providedFor(provided as never, { id: plugin, permissions: {}, ownedSecretReferences: () => new Set<string>() } as never) as unknown as Port;
};
const F = { kind: 'ferret', ref: TALK_FERRET };
const base = { raisedBy: 'daemon', urgency: 2, howToResolve: 'Made up: nothing is done.' };
/** The same form each plugin raises (read in its own code): kind, about, from and the raise key. */
const CASES = [
  { name: 'a command to allow', plugin: 'conversation', key: `conversation.prompt:p:permission:madeup-1:p1`, input: { ...base, kind: 'task', title: 'Wants to run a made-up command', why: 'It stands still until you answer.', about: F, from: TALK_FERRET } },
  { name: 'a dialog', plugin: 'conversation', key: `conversation.prompt:p:dialog:madeup-2:p2`, input: { ...base, kind: 'task', title: 'Stands at a made-up dialog', why: 'It stands still until you answer.', about: F, from: TALK_FERRET } },
  { name: 'a paid call', plugin: 'create', key: 'create-spend:madeup-3', input: { ...base, kind: 'permission', title: 'Spend a made-up dollar on one picture?', why: 'It costs a made-up dollar.', from: TALK_FERRET } },
  { name: 'a move of the Warden', plugin: 'warden', key: 'warden.madeup-move:4', input: { ...base, kind: 'permission', title: 'Move the made-up ferret to Lamp login?', why: 'Its login is nearly used up.', about: F } },
  { name: 'a signed-out GitHub account', plugin: 'git-accounts', key: 'git-accounts.signed-out:madeup:5', mode: 'standing', input: { ...base, kind: 'notice', title: 'GitHub @made-up-lake needs signing in', why: 'Sign in again.', about: { kind: 'machine' } } },
  { name: 'a login that ended', plugin: 'logins', key: 'logins.login-ended:madeup-6', mode: 'standing', input: { ...base, kind: 'notice', title: 'The made-up login ended', why: 'Sign in again.', about: { kind: 'machine' } } },
] as const;
const NOTHING = 'Nothing needs you right now';
const look = async (at: Seat, wide: number, name: string, title: string | undefined): Promise<void> => {
  try {
    await open(at, '');
    await sleep(2_500);
    // A fresh machine shows "Get this machine ready" on the first page: without this press neither a line nor "Nothing needs you" stands there.
    const skip = at.page.getByRole('button', { name: /^Skip for now/u }).filter({ visible: true }).first();
    const skipped = await skip.isVisible().catch(() => false);
    if (skipped) { await skip.click({ timeout: 5_000 }); await still(at.page); await sleep(2_500); }
    const read = async () => at.page.evaluate(() => {
      const seen = (selector: string): string[] => Array.from(document.querySelectorAll(selector)).filter(el => el.getBoundingClientRect().height > 0).map(el => (el.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 160));
      return { text: document.body.innerText, side: seen('[data-sbar-needs-you-group],[data-sbar-needs-you-rail]'), nav: Array.from(document.querySelectorAll('nav a, nav button')).filter(el => el.getBoundingClientRect().height > 0).map(el => ((el.getAttribute('aria-label') ?? '') + ' ' + (el.textContent ?? '')).replace(/\s+/gu, ' ').trim()).filter(line => /inbox/iu.test(line)) };
    });
    const home = await read();
    await at.page.screenshot({ path: join(shots, `first-${String(wide)}-${name.replace(/[^a-z0-9]+/giu, '_')}.jpg`), type: 'jpeg', quality: 55, scale: 'css' }).catch(() => undefined);
    await open(at, '/agenda');
    await sleep(1_000);
    const inbox = await read();
    await at.page.screenshot({ path: join(shots, `inbox-${String(wide)}-${name.replace(/[^a-z0-9]+/giu, '_')}.jpg`), type: 'jpeg', quality: 55, scale: 'css' }).catch(() => undefined);
    const main = home.text.replace(/\s+/gu, ' ');
    say('look', { wide, waits: name, skipped, saysNothing: home.text.includes(NOTHING), titleOnPage: title === undefined ? undefined : home.text.includes(title), sidebar: home.side, menu: home.nav, titleInInbox: title === undefined ? undefined : inbox.text.includes(title), home: main.slice(0, 500), errors: at.errors.splice(0) });
  } catch (error) {
    say('look', { wide, waits: name, broke: first(error) });
  }
};

test('what waits for the owner is said on the first page and in the sidebar', async () => {
  world = await startWorld({ seed: 12, talk: true, board: false });
  const seats = [[390, await seat('full', 390)], [1280, await seat('full', 1280)]] as const;
  const both = async (name: string, title?: string): Promise<void> => { for (const [wide, at] of seats) await look(at, wide, name, title); };
  await both('nothing');
  const asked = await admin('POST', '/v1/agendas', { item: { newTopic: 'The lamp', title: 'Which lamp to take', about: 'It gets dark at nine.', where: 'not-needed', need: 'Pick one, please.', tabs: 'not-needed', type: 'choice', options: [{ label: 'Red' }, { label: 'Blue' }], recommended: 'Red', why: 'It is bright.', after: 'It is packed.', urgency: 1 } }, TALK_FERRET);
  const question = /"id":"([^"]+)"/u.exec(asked.text)?.[1];
  say('raised', { name: 'a question', status: asked.status, id: question });
  await both('a question', 'Which lamp to take');
  say('closed', { name: 'a question', status: (await admin('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'dismiss', id: question })).status });
  for (const one of CASES) {
    const port = portOf(one.plugin);
    const id = await port.raise(one.input, { requestId: crypto.randomUUID(), raiseKey: one.key, ...('mode' in one ? { mode: one.mode } : {}) }).catch((error: unknown) => `failed ${first(error)}`);
    say('raised', { name: one.name, id });
    if (typeof id === 'string' && id.startsWith('failed')) continue;
    await both(one.name, one.input.title);
    const closed = await port.close(id, { reason: 'withdrawn' }, { requestId: crypto.randomUUID() }).then(() => 'yes', (error: unknown) => first(error));
    say('closed', { name: one.name, closed });
  }
  await both('nothing again');
  say('end', {});
  await world.stop().catch(() => undefined);
});
