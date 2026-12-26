/**
 * ONE APPROVAL FOR SEVERAL HELD CHANGES, as a person sees it: one row in the Inbox, one press, a box with every file, one passkey touch; Refuse asks
 * for none; a device that only reads and chats can do neither. Made-up words only; the passkey is a virtual one in a test home.
 */
import { setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Locator, type Page } from 'playwright-core';
import { DEFAULT_HOSTED_APP_ORIGIN } from '../../../core/kernel/contract/hosted-app.ts';
import type { DaemonTransport } from '../../src/client/transport.ts';
import { connector, type DirectDial, pairOverDirect } from '../../src/connect/connector.ts';
import { directDial, type SocketLike } from '../../src/session/direct-dial.ts';
import { WebCryptoRelayCrypto } from '../../src/session/webcrypto.ts';
import { toBase64Url } from '../../src/session/wire/index.ts';
import { ANSWER_FERRET } from './bad-network/seed.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(1_400_000);
const shots = process.env.SHOTS ?? '/tmp/devices';
mkdirSync(shots, { recursive: true });
const APP = DEFAULT_HOSTED_APP_ORIGIN;
const WORDS = 'This device can read and chat. Answer on another one, or at the computer.';
const GONE = 'This machine no longer accepts this browser';
type Who = 'limited' | 'full';
const say = (kind: string, value: Record<string, unknown>): void => {
  const line = JSON.stringify({ kind, ...value });
  appendFileSync(join(shots, 'facts.jsonl'), `${line}\n`);
  console.log(`APPROVAL ${line.slice(0, 1100)}`);
};
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
const first = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n')[0]?.slice(0, 240) ?? '';
interface Answer { status: number; text: string }
const admin = (world: World, method: string, path: string, body?: unknown, ferret?: string): Promise<Answer> =>
  (world.adminCall as (method: string, path: string, body?: unknown, ferret?: string) => Promise<Answer>)(method, path, body, ferret);

// ── the fronts ──
let tls: { key: ReturnType<typeof Bun.file>; cert: ReturnType<typeof Bun.file> };
const closers: (() => unknown)[] = [];
const certificate = (): void => {
  const [key, cert] = [join(shots, 'k.pem'), join(shots, 'c.pem')];
  const made = Bun.spawnSync(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', `/CN=${new URL(APP).hostname}`, '-addext', `subjectAltName=DNS:${new URL(APP).hostname},DNS:*.test`]);
  if (made.exitCode !== 0) throw new Error(`openssl failed: ${made.stderr.toString().slice(0, 200)}`);
  tls = { key: Bun.file(key), cert: Bun.file(cert) };
};
const appFront = (world: World): number => {
  const front = Bun.serve({
    hostname: '127.0.0.1', port: 0, tls,
    fetch: async request => {
      const url = new URL(request.url);
      const upstream = await fetch(`${world.siteOrigin}${url.pathname}${url.search}`, { headers: { 'accept-encoding': 'identity' } });
      const headers = new Headers(upstream.headers);
      headers.delete('content-length');
      return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers });
    },
  });
  closers.push(() => front.stop(true));
  return front.port as number;
};
/** The daemon behind https, as the app reaches a machine by name; the page's own origin is handed on. */
const daemonFront = (world: World): string => {
  type Data = { path: string; protocols: string[]; origin: string; up?: WebSocket; queue: (string | Uint8Array)[] };
  const front = Bun.serve<Data>({
    hostname: '127.0.0.1', port: 0, tls,
    async fetch(request, server) {
      const url = new URL(request.url);
      const path = `${url.pathname}${url.search}`;
      if ((request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket') {
        const protocols = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map(one => one.trim()).filter(Boolean);
        if (server.upgrade(request, { data: { path, protocols, origin: request.headers.get('origin') ?? APP, queue: [] } })) return undefined;
        return new Response('upgrade failed', { status: 400 });
      }
      const headers = new Headers(request.headers);
      headers.delete('host');
      const upstream = await fetch(`${world.daemon.url}${path}`, { method: request.method, headers, body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(), redirect: 'manual' }).catch(() => undefined);
      if (upstream === undefined) return new Response('the daemon is not answering', { status: 502 });
      const out = new Headers(upstream.headers);
      out.delete('content-length');
      out.delete('content-encoding');
      return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: out });
    },
    websocket: {
      open(ws) {
        const up = new WebSocket(`${world.daemon.url.replace('http', 'ws')}${ws.data.path}`, { protocols: ws.data.protocols, headers: { origin: ws.data.origin } } as never);
        up.binaryType = 'arraybuffer';
        ws.data.up = up;
        up.onopen = () => { for (const one of ws.data.queue) up.send(one as never); ws.data.queue = []; };
        up.onmessage = event => void ws.send(event.data as never);
        // The daemon's own reason goes on to the page: a removed device is told so by the close code.
        up.onclose = event => ws.close(event.code >= 3000 || event.code === 1000 ? event.code : 1000, event.reason);
        up.onerror = () => ws.close();
      },
      message(ws, message) { if (ws.data.up?.readyState === 1) ws.data.up.send(message as never); else ws.data.queue.push(message as never); },
      close(ws, code, reason) { ws.data.up?.close(code >= 3000 || code === 1000 ? code : 1000, reason); },
    },
  });
  closers.push(() => front.stop(true));
  return `https://matrix.test:${String(front.port)}`;
};
let browser: Browser;
const launch = async (port: number): Promise<void> => {
  const found = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (found === null) throw new Error('no Chrome on this server');
  const chrome = join(shots, 'chrome-22min.sh');
  writeFileSync(chrome, `#!/bin/sh\nexec timeout -k 5 1320 '${found}' "$@"\n`, { mode: 0o755 });
  browser = await chromium.launch({
    executablePath: chrome, headless: true,
    args: [
      `--host-resolver-rules=MAP ${new URL(APP).hostname} 127.0.0.1:${String(port)}, MAP *.test 127.0.0.1, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1, EXCLUDE localhost`,
      '--ignore-certificate-errors',
      '--disable-features=HttpsUpgrades,AutoupgradeMixedContent,MixedContentAutoupgrade,LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults',
    ],
  });
  closers.push(() => browser.close());
};

// ── a seat: one browser with its own virtual passkey ──
interface Seat { name: string; who: Who; wide: number; page: Page; context: BrowserContext; errors: string[]; ids: Record<string, string> }
const devicesOf = async (world: World): Promise<{ id: string; name: string }[]> =>
  (JSON.parse((await admin(world, 'GET', '/v1/pair/devices')).text) as { devices: { id: string; name: string }[] }).devices;
const mint = async (world: World, grants: Who): Promise<{ code: string; fp: string }> => {
  const minted = await admin(world, 'POST', '/v1/pair/code', { grants });
  if (minted.status >= 300) throw new Error(`minting a ${grants} code answered ${minted.status}`);
  const body = JSON.parse(minted.text) as { code: string; pairUrl?: string };
  return { code: body.code, fp: /(?:^|;)fp=([^;]*)/u.exec(new URL(body.pairUrl ?? 'http://x/#').hash)?.[1] ?? '' };
};
let picture = 0;
const shot = async (at: Seat, name: string): Promise<void> => {
  picture += 1;
  await at.page.screenshot({ path: join(shots, `${String(picture).padStart(3, '0')}-${at.name}-${at.wide}-${name.replace(/[^a-z0-9]+/giu, '_').slice(0, 40)}.jpg`), type: 'jpeg', quality: 55, scale: 'css', timeout: 20_000 }).catch(() => undefined);
};
const textOf = (page: Page): Promise<string> => page.evaluate(() => document.body.innerText).catch(() => '');
/** What stands on the screen: its first words, whether it is blank, wider than the window, asks for the passkey or says the device is gone. */
const look = async (at: Seat): Promise<Record<string, unknown>> => {
  const text = await textOf(at.page);
  return {
    seat: at.name, head: text.replace(/\s+/gu, ' ').slice(0, 260), blank: text.trim().length < 40,
    sideways: await at.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).catch(() => -1),
    prompt: await at.page.locator('[data-step-up-dialog]').isVisible().catch(() => false),
    refused: (await at.page.locator('[data-device-refused]').isVisible().catch(() => false)) || text.includes(GONE), sentence: text.includes(WORDS),
  };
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
const visible = (at: Locator): Promise<boolean> => at.isVisible().catch(() => false);
/** Pairs this seat's browser with a machine. `later` leaves the passkey for the prompt; `add` takes it at once and unlocks. */
const pair = async (at: Seat, world: World, address: string, passkey: 'add' | 'later'): Promise<void> => {
  const { page } = at;
  const before = new Set((await devicesOf(world)).map(one => one.id));
  const { code, fp } = await mint(world, at.who);
  await page.goto(`${APP}/pair`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.evaluate(hash => void (window.location.hash = hash), `v1;url=${encodeURIComponent(address)};code=${code};fp=${fp}`);
  await still(page);
  await page.getByRole('button', { name: 'Connect' }).filter({ visible: true }).first().click({ timeout: 30_000 });
  const offer = page.locator('[data-first-passkey-add]');
  const toast = page.locator('[data-paired-toast]');
  const seen: string[] = [];
  for (let turn = 0; turn < 90; turn += 1) {
    const now = (await textOf(page)).replace(/\s+/gu, ' ').slice(0, 160);
    if (seen.at(-1) !== now) seen.push(now);
    if ((await visible(offer)) || (await visible(toast))) break;
    const confirm = page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true });
    if (await visible(confirm)) await confirm.click({ timeout: 3_000 }).catch(() => undefined);
    await sleep(700);
  }
  const offered = await visible(offer);
  if (!offered) say('pairing', { seat: at.name, toast: await visible(toast), seen: seen.slice(0, 8), errors: at.errors.slice(-5) });
  let unlocked: boolean | string = false;
  if (offered && passkey === 'add') {
    await offer.click();
    const unlock = page.locator('[data-passkey-unlock]');
    await unlock.or(page.locator('[data-passkey-unlocked]')).first().waitFor({ timeout: 45_000 }).catch((error: unknown) => { unlocked = first(error); });
    if (await visible(unlock)) await unlock.click();
    await sleep(2_500);
    if (unlocked === false) unlocked = (await visible(page.locator('[data-passkey-unlocked]'))) || !(await visible(unlock));
  }
  await shot(at, `paired-${passkey}`);
  for (const next of [page.locator('[data-step-next]').first(), page.getByRole('button', { name: 'Not now' }).first()]) if (await visible(next)) await next.click({ timeout: 5_000 }).catch(() => undefined);
  await sleep(1_500);
  const mine = (await devicesOf(world)).find(one => !before.has(one.id));
  at.ids[world.daemonId] = mine?.id ?? '';
  say('paired', { seat: at.name, who: at.who, passkey, offered, unlocked, device: mine !== undefined, ...(await look(at)) });
};
const seat = async (name: string, who: Who, wide: number): Promise<Seat> => {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true, serviceWorkers: 'allow', colorScheme: 'light',
    ...(wide === 390 ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: wide, height: 800 } }),
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', one => void errors.push(`page error: ${one.message.slice(0, 200)}`));
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  return { name, who, wide, page, context, errors, ids: {} };
};
const open = async (at: Seat, world: World, path: string): Promise<void> => {
  await at.page.goto(`${APP}/d/${encodeURIComponent(world.daemonId)}${path}`, { timeout: 45_000 });
  await still(at.page);
};
/** Confirms the prompt on the screen with this seat's passkey; says whether it went away. */
const confirm = async (at: Seat): Promise<boolean> => {
  const button = at.page.locator('[data-step-up-confirm]').filter({ visible: true }).first();
  const bar = at.page.locator('[data-passkey-bar-press]').filter({ visible: true }).first();
  const dialog = at.page.locator('[data-step-up-dialog]').filter({ visible: true }).first();
  const steps: string[] = [];
  if (!(await visible(button)) && (await visible(bar))) { steps.push('pressed Unlock on the line'); await bar.click({ timeout: 8_000 }); await button.waitFor({ timeout: 15_000 }).catch(() => undefined); }
  for (let turn = 0; turn < 3 && (await visible(button)); turn += 1) {
    steps.push((await dialog.innerText().catch(() => '')).replace(/\s+/gu, ' ').slice(0, 220));
    await shot(at, `prompt-${String(turn)}`);
    await button.click({ timeout: 8_000 }).catch((error: unknown) => steps.push(first(error)));
    await dialog.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined);
    await sleep(1_500);
  }
  await still(at.page);
  say('confirm', { seat: at.name, steps, bar: await visible(bar) });
  return steps.length > 0 && !(await visible(dialog)) && !(await visible(bar));
};
// ── the ferret that changes settings ──
const WRITER = TALK_FERRET;
let world: World;
interface Held { path: string; etag: string; changes: string[]; set?: string; ask?: string; madeByLine?: string }
const pendingNow = async (): Promise<Held[]> => (JSON.parse((await admin(world, 'GET', '/v1/config/status')).text) as { pending: Held[] }).pending;
/** One write with the ferret's own tool and its own credential. */
const writes = async (path: string, text: string): Promise<void> => {
  const token = readFileSync(join((world.daemon as unknown as { home: string }).home, 'state', 'claude-code', 'agent-homes', TALK_FERRET, 'made-up-credential'), 'utf8');
  const got = await fetch(`${world.daemon.url}/v1/agent/config`, {
    method: 'POST', body: JSON.stringify({ tool: 'config.write', path, text }),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli', 'x-fy-request-id': crypto.randomUUID() },
  });
  say('ferret writes', { path, status: got.status, answer: (await got.text()).slice(0, 260) });
};
/** Waits until every held file names its item (the daemon waits for the ferret to be quiet for 20 seconds). */
const raised = async (count: number, step: string): Promise<Held[]> => {
  let held: Held[] = [];
  const from = Date.now();
  while (Date.now() - from < 60_000) {
    held = await pendingNow();
    if (held.length === count && held.every(one => one.ask !== undefined)) break;
    await sleep(500);
  }
  say('held', { step, seconds: Math.round((Date.now() - from) / 1000), files: held.map(one => one.path), items: [...new Set(held.map(one => one.ask))], sets: new Set(held.map(one => one.set)).size, maker: held[0]?.madeByLine, changes: held.map(one => one.changes) });
  return held;
};
const sent = (): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const { route, status } of (world as unknown as { routeEntries(): { route: string; status: number }[] }).routeEntries()) if (/config\/(?:confirm|discard)/u.test(route)) out[`${route} -> ${String(status)}`] = (out[`${route} -> ${String(status)}`] ?? 0) + 1;
  return out;
};
const modal = (at: Seat): Locator => at.page.locator('[data-requests-modal]').filter({ visible: true }).first();
const closeModal = async (at: Seat): Promise<boolean> => {
  if (!(await visible(modal(at)))) return false;
  const seen: string[] = [];
  for (let turn = 0; turn < 3 && (await visible(modal(at))); turn += 1) {
    const buttons = at.page.getByRole('button', { name: 'Not now' }).filter({ visible: true });
    const inBox = at.page.locator('dialog,[role="dialog"]').filter({ has: at.page.locator('[data-requests-modal]') }).getByRole('button', { name: 'Not now' }).first();
    seen.push(`${String(await buttons.count())} such buttons`);
    await inBox.click({ timeout: 5_000 }).then(() => seen.push('pressed'), (error: unknown) => seen.push(first(error)));
    for (let wait = 0; wait < 6; wait += 1) { await sleep(500); seen.push((await visible(modal(at))) ? 'box' : 'no box'); }
  }
  say('not now', { seat: at.name, wide: at.wide, seen });
  return true;
};
/** What stands in the box, compared with what the machine holds: every file, every sentence. */
const readBox = async (at: Seat, step: string): Promise<void> => {
  const held = await pendingNow();
  const box = await at.page.evaluate(() => {
    const el = document.querySelector('[data-requests-modal]');
    const dialog = el?.closest('[role="dialog"],dialog') ?? el;
    const squeeze = (node: Element | null | undefined): string => (node?.textContent ?? '').replace(/\s+/gu, ' ').trim();
    const allow = el?.querySelector('[data-held-set-allow]')?.getBoundingClientRect();
    return {
      card: el?.getAttribute('data-requests-modal-card')?.replace(/@.*$/u, '@…') ?? null, title: squeeze(dialog?.querySelector('h1,h2')), text: squeeze(dialog).slice(0, 900), all: squeeze(dialog),
      files: Array.from(el?.querySelectorAll('[data-held-set-file]') ?? []).map(one => one.getAttribute('data-held-set-file')),
      ticked: Array.from(el?.querySelectorAll<HTMLInputElement>('[data-held-set-file] input') ?? []).map(one => one.checked),
      marks: Array.from(el?.querySelectorAll('[data-held-set-mark]') ?? []).map(one => one.getAttribute('data-held-set-mark')),
      buttons: Array.from(dialog?.querySelectorAll('button') ?? []).map(one => squeeze(one) || one.getAttribute('aria-label') || ''),
      failed: squeeze(el?.querySelector('[data-held-set-failed],[data-held-set-left]')), decided: squeeze(el?.querySelector('[data-held-set-decided]')),
      allowAt: allow === undefined ? null : [Math.round(allow.top), Math.round(allow.bottom)], high: window.innerHeight, where: location.pathname.replace(/^\/d\/[^/]+/u, ''),
      itemPage: document.querySelector('.fy-ask-page,[data-ask-page]') !== null, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      boxSideways: dialog === null || dialog === undefined ? 0 : dialog.scrollWidth - dialog.clientWidth,
    };
  });
  const words = (line: string): string => line.replaceAll('`', '').replace(/\s+/gu, ' ').trim().toLowerCase();
  const all = words(box.all);
  const missing = held.flatMap(one => one.changes.filter(change => !all.includes(words(change))).map(change => `${one.path}: ${change.slice(0, 90)}`));
  const { all: _all, ...rest } = box;
  say('box', { step, seat: at.name, wide: at.wide, ...rest, everyFile: held.every(one => all.includes(words(one.path))), missing });
  await shot(at, `box-${step}`);
};
/** Opens the Inbox, puts away a box that came by itself, and presses the row of the item once. */
const pressRow = async (at: Seat, step: string, ask: string): Promise<void> => {
  await open(at, world, '/agenda');
  await sleep(2_000);
  const byItself = await closeModal(at);
  const rows = await at.page.evaluate(() => Array.from(document.querySelectorAll('li[data-ask]')).filter(el => el.getBoundingClientRect().height > 0).map(el => `${el.getAttribute('data-ask') ?? ''} ${(el.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 170)}`));
  await shot(at, `inbox-${step}`);
  let failed: string | undefined;
  const row = at.page.locator(`li[data-ask="${ask}"]`).filter({ visible: true }).first();
  const press = row.locator('[data-request-open]').first();
  await ((await visible(press)) ? press : row).click({ timeout: 8_000 }).catch((error: unknown) => { failed = first(error); });
  await sleep(2_500);
  say('row', { step, seat: at.name, wide: at.wide, boxCameByItself: byItself, rows, failed, boxOpen: await visible(modal(at)) });
  await readBox(at, step);
};
/** Presses a button of the box and confirms with the passkey as often as it is asked; says how often that was. */
const decide = async (at: Seat, step: string, button: Locator): Promise<void> => {
  const before = sent();
  let failed: string | undefined;
  await button.click({ timeout: 8_000 }).catch((error: unknown) => { failed = first(error); });
  const dialog = at.page.locator('[data-step-up-dialog]').filter({ visible: true }).first();
  const asked: string[] = [];
  for (let turn = 0; turn < 24; turn += 1) {
    if (await visible(dialog)) {
      asked.push((await dialog.innerText().catch(() => '')).replace(/\s+/gu, ' ').slice(0, 260));
      await shot(at, `touch-${step}-${String(asked.length)}`);
      await at.page.locator('[data-step-up-confirm]').filter({ visible: true }).first().click({ timeout: 8_000 }).catch((error: unknown) => { failed = first(error); });
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined);
    }
    if (await visible(at.page.locator('[data-held-set-decided],[data-held-set-failed],[data-held-set-left]').first())) break;
    await sleep(400);
  }
  await readBox(at, `after-${step}`);
  await sleep(5_000);
  const after = sent();
  say('decided', { step, seat: at.name, wide: at.wide, failed, touches: asked.length, asked, sent: Object.fromEntries(Object.entries(after).map(([route, count]) => [route, count - (before[route] ?? 0)]).filter(([, count]) => count !== 0)), boxStillOpen: await visible(modal(at)), stillHeld: (await pendingNow()).map(one => one.path), errors: at.errors.splice(0) });
};
const itemState = async (step: string, ask: string): Promise<void> => {
  const got = await admin(world, 'GET', `/v1/agendas/${ask}`);
  say('item', { step, ask, status: got.status, state: /"state":"([^"]+)"/u.exec(got.text)?.[1] ?? got.text.slice(0, 160) });
};
/** What the ferret was told: the lines on its way (the agenda's own store) and the lines its program really got. */
const told = async (step: string): Promise<void> => {
  await sleep(6_000);
  const home = (world.daemon as unknown as { home: string }).home;
  const read = (folder: string): string[] => Bun.spawnSync(['grep', '-rhoaE', 'The owner decided on the [0-9]+ held changes you made: [^"\\\\]{0,320}', folder]).stdout.toString().split('\n').filter(Boolean);
  say('ferret is told', { step, stored: [...new Set(read(join(home, 'state', 'asks')))], got: read(join(home, 'state', 'claude-code', 'agent-homes', TALK_FERRET, 'projects')) });
};
const BASE = 'settings:\n  model: opus\n';
const status = (command: string): string => `${BASE}  statusLine:\n    type: command\n    command: ${command}\n`;
const SETTINGS = 'claude-code/settings/base.yaml';
const part = async (name: string, run: () => Promise<void>): Promise<void> => {
  say('part', { name });
  try { await run(); } catch (error) { say('part broke', { name, why: first(error) }); }
};

test('one row, one press, every file, one touch', async () => {
  certificate();
  world = await startWorld({ seed: 31, talk: true, board: false });
  await launch(appFront(world));
  const address = daemonFront(world);
  const own = async (path: string, text: string): Promise<void> => say('owner writes', { path, answer: (await admin(world, 'PUT', '/v1/config/file', { path, text })).text.slice(0, 160) });
  await own('limits.yaml', 'agentControl:\n  ferretrySettings: true\n');
  await own(SETTINGS, BASE);
  const phone = await seat('phone', 'full', 390);
  const desk = await seat('desk', 'full', 1280);
  const guest = await seat('guest', 'limited', 390);
  await pair(phone, world, address, 'add');
  await pair(desk, world, address, 'add');
  await pair(guest, world, address, 'add');
  say('before', { held: (await pendingNow()).map(one => one.path) });

  let held: Held[] = [];
  await part('five files of one ferret are one row', async () => {
    await writes('instructions/lamp.yaml', 'text: Switch the lamp off at nine.\n');
    await writes(SETTINGS, status('./lamp.sh'));
    await writes('codex/settings/base.yaml', 'settings:\n  notify:\n    - ./lamp.sh\n');
    await writes('profiles/plain.yaml', 'contents:\n  - instructions/lamp\n');
    await writes('runtimes/claude-default.yaml', 'login: talk\nprofile: spare\n');
    await sleep(1_000);
    held = await raised((await pendingNow()).length, 'first list');
  });
  const ask = held[0]?.ask ?? '';
  await part('the limited device can neither approve nor refuse', async () => {
    await pressRow(guest, 'guest', ask);
    await decide(guest, 'guest-approve', guest.page.locator('[data-held-set-allow]').first());
    if (!(await visible(modal(guest)))) await pressRow(guest, 'guest-again', ask);
    await decide(guest, 'guest-refuse', guest.page.locator('[data-held-set-refuse]').first());
    await itemState('after the limited device', ask);
    await told('after the limited device pressed both');
  });
  await part('the box at 1280', async () => { await pressRow(desk, 'desk', ask); await closeModal(desk); });
  await part('one file changes while the owner reads, then one touch', async () => {
    await pressRow(phone, 'phone', ask);
    await writes(SETTINGS, status('./other-lamp.sh'));
    await phone.page.locator('[data-held-set-mark]').first().waitFor({ timeout: 20_000 }).catch(() => undefined);
    await readBox(phone, 'edited');
    await phone.page.locator('[data-held-set-looked]').first().click({ timeout: 5_000 }).catch((error: unknown) => say('looked', { failed: first(error) }));
    await sleep(800);
    await decide(phone, 'phone-approve', phone.page.locator('[data-held-set-allow]').first());
    await itemState('after Approve', ask);
    await told('after Approve');
    const now = JSON.parse((await admin(world, 'GET', `/v1/config/file?path=${encodeURIComponent(SETTINGS)}`)).text) as { text?: string; state?: string };
    say('in effect', { path: SETTINGS, state: now.state, hasTheNewCommand: now.text?.includes('./other-lamp.sh') });
    await open(phone, world, '/agenda');
    await sleep(2_000);
    say('row gone', { rowLeft: await visible(phone.page.locator(`li[data-ask="${ask}"]`).first()), boxByItself: await visible(modal(phone)) });
    await shot(phone, 'inbox-after-approve');
  });
  await part('Refuse asks for no touch, and one file left opens its own box', async () => {
    await writes('instructions/boat.yaml', 'text: Tie the boat at ten.\n');
    await writes(SETTINGS, status('./boat.sh'));
    await writes('codex/settings/base.yaml', 'settings:\n  notify:\n    - ./boat.sh\n');
    await sleep(1_000);
    const second = await raised((await pendingNow()).length, 'second list');
    const other = second[0]?.ask ?? '';
    await open(desk, world, '');
    await sleep(2_500);
    const byItself = await closeModal(desk);
    const skip = desk.page.getByRole('button', { name: /^Skip for now/u }).filter({ visible: true }).first();
    if (await visible(skip)) { await skip.click({ timeout: 5_000 }).catch(() => undefined); await sleep(2_500); }
    say('first page', { boxCameByItself: byItself, says: (await textOf(desk.page)).split('\n').filter(line => /Allow \d+ change/u.test(line)).slice(0, 4) });
    await shot(desk, 'first-page');
    await pressRow(desk, 'second', other);
    await desk.page.locator('[data-held-set-file="instructions/boat.yaml"] input').first().uncheck({ timeout: 5_000 }).catch((error: unknown) => say('untick', { failed: first(error) }));
    await decide(desk, 'desk-refuse', desk.page.locator('[data-held-set-refuse]').first());
    await itemState('after Refuse of two', other);
    await told('after Refuse');
    const left = await raised(1, 'one left');
    await pressRow(desk, 'one-left', left[0]?.ask ?? other);
    await itemState('one left', left[0]?.ask ?? other);
  });
  say('end', { pictures: picture });
  for (const close of closers.reverse()) await Promise.resolve(close()).catch(() => undefined);
  await world.stop().catch(() => undefined);
});
