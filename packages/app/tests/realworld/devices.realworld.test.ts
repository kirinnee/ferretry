/**
 * UNLOCK, REMOVE A DEVICE, A SECOND COMPUTER, as a person sees them, with a device that only reads and chats beside a full one.
 * The app is served under its own https name by a front on this machine and Chrome's resolver rules (a passkey belongs to a name, never to
 * an address); every other name is not found. The passkey is Chrome's virtual one in a test home. Made-up words only.
 */
import { setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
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
  console.log(`DEVICES ${line.slice(0, 1100)}`);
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
/** Answers "Yes" to a question of the small ferret, as a person does; the machine says how often it was taken. */
const answer = async (at: Seat, world: World, subject: string, id: string): Promise<void> => {
  let failed: string | undefined;
  try {
    await open(at, world, `/agenda/${ANSWER_FERRET}/${id}`);
    const setup = at.page.getByRole('button', { name: /^Skip for now/u }).filter({ visible: true }).first();
    if ((await textOf(at.page)).includes('Express or Advanced?') && (await visible(setup))) { await setup.click({ timeout: 5_000 }); await still(at.page); await open(at, world, `/agenda/${ANSWER_FERRET}/${id}`); }
    await at.page.getByRole('button', { name: /^Yes/u }).or(at.page.getByRole('radio', { name: /^Yes/u })).filter({ visible: true }).first().click({ timeout: 8_000 });
  } catch (error) { failed = first(error); }
  await sleep(3_000);
  const item = await admin(world, 'GET', `/v1/agendas/${id}`);
  say('answer', { subject, who: at.who, state: /"state":"([^"]+)"/u.exec(item.text)?.[1] ?? item.text.slice(0, 120), failed, ...(await look(at)) });
  await shot(at, `answer-${subject}`);
};

// ── a device with no page: its own sealed session, to send what a page would never offer ──
interface Hand { session: DaemonTransport; deviceId: string }
const relay = new WebCryptoRelayCrypto(crypto.subtle);
const byHand = async (world: World, who: Who): Promise<Hand> => {
  const direct: DirectDial = to => directDial({ address: to.address, daemonId: to.daemon, openSocket: url => new WebSocket(url) as unknown as SocketLike, after: (ms, run) => void setTimeout(run, ms) });
  const { code } = await mint(world, who);
  const key = await relay.generateDeviceKey();
  const handle = relay.deviceKeyHandle(key.privateKey);
  const paired = await pairOverDirect(relay, direct)({ address: world.daemon.url, daemonId: world.daemonId, code, key: { deviceName: `by hand ${who}`, publicKey: toBase64Url(key.publicKeySpki), key: handle, save: async () => {} } } as never);
  const deviceId = String((paired.response as { deviceId?: unknown }).deviceId);
  const claims = { claim: async () => ({ deviceId, key: handle, appSession: toBase64Url(relay.randomBytes(16)) }), pairingKey: async () => { throw new Error('already paired'); }, forget: async () => {} };
  const session = await connector({ crypto: relay, claims, carriers: [], direct } as never)({ daemon: world.daemonId, machine: 'fixture', deviceId, address: world.daemon.url, pairedOver: 'direct' } as never);
  if (session === undefined) throw new Error('no session');
  return { session, deviceId };
};
const send = async (hand: Hand, method: string, path: string, body?: unknown): Promise<{ status: number; answer: string }> => {
  const got = await Promise.race([
    hand.session.request({ method, path, headers: method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }, ...(body === undefined ? {} : { body }) } as never).catch((error: unknown) => ({ status: 0, body: first(error) })),
    sleep(20_000).then(() => ({ status: -1, body: 'no answer in 20 seconds' })),
  ]);
  return { status: got.status, answer: (JSON.stringify(got.body) ?? '').slice(0, 260) };
};
const unlockAsked = async (world: World, on: boolean): Promise<void> => {
  const set = await admin(world, 'PATCH', '/v1/security', { unlockOnOpen: on });
  say('unlock is asked', { on, status: set.status });
};
const part = async (name: string, work: () => Promise<void>): Promise<void> => {
  const only = process.env.ONLY ?? '';
  if (only !== '' && !new RegExp(only, 'u').test(name)) return;
  say('part', { name });
  await work().catch((error: unknown) => say('broke', { part: name, error: first(error), at: (error instanceof Error ? (error.stack ?? '') : '').split('\n').find(line => line.includes('devices.realworld'))?.trim() }));
};

test('unlock, remove a device, a second computer', async () => {
  certificate();
  const world = await startWorld({ seed: 21, talk: true, board: false });
  const address = daemonFront(world);
  await launch(appFront(world));

  await part('unlock', async () => {
    await unlockAsked(world, true);
    const a = await seat('A', 'full', 390);
    await pair(a, world, address, 'later');
    const locked = await world.raiseQuestion('Is the red tent dry');
    await open(a, world, '/agenda');
    say('locked', { step: 'opens the agenda', ...(await look(a)), words: (await a.page.locator('[data-step-up-dialog]').innerText().catch(() => '')).replace(/\s+/gu, ' ').slice(0, 300), shows: (await textOf(a.page)).includes('Is the red tent dry') });
    await shot(a, 'locked-agenda');
    const cancel = a.page.locator('[data-step-up-dialog]').getByRole('button', { name: 'Cancel', exact: true });
    if (await visible(cancel)) { await cancel.click(); await sleep(2_500); say('locked', { step: 'after Cancel', ...(await look(a)) }); await shot(a, 'locked-cancelled'); }
    // The same locked machine, asked by hand by a full device and a limited one that never unlocked.
    for (const who of ['full', 'limited'] as const) {
      const hand = await byHand(world, who);
      for (const [method, path, body] of [
        ['GET', '/v1/ferrets', undefined], ['GET', `/v1/ferrets/${ANSWER_FERRET}/agenda`, undefined], ['GET', '/v1/pair/devices', undefined],
        ['POST', `/v1/ferrets/${ANSWER_FERRET}/agenda`, { action: 'dismiss', id: locked }], ['POST', '/v1/pair/code', {}], ['PATCH', '/v1/security', { unlockOnOpen: false }],
      ] as const) say('locked by hand', { who, door: `${method} ${path}`, ...(await send(hand, method, path, body)) });
      const security = JSON.parse((await admin(world, 'GET', '/v1/security')).text) as { settings?: { unlockOnOpen?: boolean } };
      say('locked by hand, after', { who, unlockStillAsked: security.settings?.unlockOnOpen, itemStillThere: (await admin(world, 'GET', `/v1/ferrets/${ANSWER_FERRET}/agenda`)).text.includes('Is the red tent dry') });
      await admin(world, 'DELETE', `/v1/pair/devices/${hand.deviceId}`);
    }
    await open(a, world, '/agenda');
    const went = await confirm(a);
    say('unlocked', { step: 'passkey pressed', went, ...(await look(a)), shows: (await textOf(a.page)).includes('Is the red tent dry') });
    await shot(a, 'unlocked');
    await answer(a, world, 'full after unlock', locked);
    await a.page.reload();
    await still(a.page);
    say('unlocked', { step: 'after a reload', ...(await look(a)) });
    const b = await seat('B', 'limited', 390);
    await pair(b, world, address, 'add');
    await open(b, world, '/agenda');
    if (await visible(b.page.locator('[data-step-up-dialog]'))) say('unlocked', { step: 'limited confirms', went: await confirm(b) });
    say('unlocked', { step: 'limited opens the agenda', ...(await look(b)) });
    await answer(b, world, 'limited after unlock', await world.raiseQuestion('Is the blue tent dry'));
    say('errors', { a: a.errors, b: b.errors });
    await a.context.close();
    await b.context.close();
  });

  await part('remove', async () => {
    await unlockAsked(world, true);
    const a = await seat('A2', 'full', 390);
    await pair(a, world, address, 'add');
    const b = await seat('B2', 'limited', 390);
    await pair(b, world, address, 'add');
    await unlockAsked(world, false);
    const [mine, theirs] = [a.ids[world.daemonId] ?? '', b.ids[world.daemonId] ?? ''];
    // A limited device may not remove, add, widen or loosen anything.
    const hand = await byHand(world, 'limited');
    for (const [method, path, body] of [
      ['DELETE', `/v1/pair/devices/${mine}`, undefined], ['POST', '/v1/pair/code', {}], ['PATCH', '/v1/security', { stepUpOnActions: true }], ['GET', '/v1/pair/devices', undefined], ['GET', '/v1/audit', undefined],
      ['PATCH', `/v1/pair/devices/${hand.deviceId}/grants`, { fleet: { configure: true } }], ['PATCH', `/v1/pair/devices/${hand.deviceId}/unlock`, { unlock: false }],
    ] as const) say('limited by hand', { door: `${method} ${path.replace(mine, ':A').replace(hand.deviceId, ':self')}`, ...(await send(hand, method, path, body)) });
    const listed = await devicesOf(world);
    say('limited by hand, after', { aStillThere: listed.some(one => one.id === mine), devices: listed.length });
    await open(b, world, '/settings/access/devices');
    say('remove', { step: 'limited opens Devices', ...(await look(b)), revokes: await b.page.locator('[data-pair-revoke-device]').count() });
    await shot(b, 'limited-devices');
    await open(b, world, `/ferrets/${TALK_FERRET}/chat`);
    say('remove', { step: 'limited has the chat open', ...(await look(b)) });
    await open(a, world, '/settings/access/devices');
    const rows = a.page.locator('[data-pair-revoke-device]');
    await rows.first().waitFor({ timeout: 20_000 }).catch(() => undefined);
    const before = await rows.count();
    say('remove', { step: 'full opens Devices', ...(await look(a)), rows: before, self: await a.page.locator('[data-paired-device-self]').count() });
    await shot(a, 'devices');
    await a.page.locator(`[data-pair-revoke-device="${theirs}"]`).click({ timeout: 8_000 });
    await sleep(500);
    say('remove', { step: 'it asks first', stillThere: (await devicesOf(world)).some(one => one.id === theirs), words: (await a.page.locator(`[data-pair-revoke-device-confirming="${theirs}"]`).innerText().catch(() => '')).replace(/\s+/gu, ' ').slice(0, 300) });
    await shot(a, 'remove-asks');
    await a.page.locator(`[data-pair-revoke-device-confirm="${theirs}"]`).click({ timeout: 8_000 });
    await sleep(2_000);
    const asked = await visible(a.page.locator('[data-step-up-dialog]'));
    if (asked) await confirm(a);
    await sleep(1_500);
    say('remove', { step: 'removed', askedPasskey: asked, onMachine: (await devicesOf(world)).some(one => one.id === theirs), rows: await rows.count(), before, ...(await look(a)) });
    await shot(a, 'removed');
    // The removed device: first with its page simply left open, then after a press, then after a reload.
    await sleep(6_000);
    say('removed device', { step: 'page left open', ...(await look(b)) });
    await shot(b, 'removed-left-open');
    const box = b.page.getByRole('textbox', { name: 'Message' }).filter({ visible: true }).first();
    if (await visible(box)) {
      await box.click({ timeout: 5_000 }).catch(() => undefined);
      await b.page.keyboard.type('Words of a removed device.');
      await b.page.getByRole('button', { name: /^Send/u }).filter({ visible: true }).first().click({ timeout: 5_000 }).catch(() => undefined);
      await sleep(4_000);
      say('removed device', { step: 'tried to send', reached: (await admin(world, 'GET', `/v1/ferrets/${TALK_FERRET}/conversation`)).text.includes('Words of a removed device'), ...(await look(b)) });
    } else say('removed device', { step: 'tried to send', box: 'there is no message box any more' });
    await b.page.reload();
    await still(b.page);
    await sleep(3_000);
    say('removed device', { step: 'after a reload', ...(await look(b)) });
    await shot(b, 'removed-reloaded');
    // A session that is open while its device is removed, then the same key once more.
    const live = await send(hand, 'GET', '/v1/ferrets');
    await admin(world, 'DELETE', `/v1/pair/devices/${hand.deviceId}`);
    await sleep(500);
    say('removed by hand', { before: live.status, get: await send(hand, 'GET', '/v1/ferrets'), chat: await send(hand, 'POST', `/v1/ferrets/${ANSWER_FERRET}/agenda`, { action: 'dismiss', id: 'A1' }) });
    // The machine's own list: names and ids only.
    const audit = await admin(world, 'GET', '/v1/audit');
    const parsed = JSON.parse(audit.text) as Record<string, unknown>;
    const entries = Object.values(parsed).filter(Array.isArray).flat() as unknown[];
    say('audit', { status: audit.status, keys: Object.entries(parsed).map(([key, value]) => `${key}:${Array.isArray(value) ? String(value.length) : typeof value}`), events: entries.map(one => String((one as { event?: unknown }).event)).filter(event => event.startsWith('device.')), entries: entries.length, removals: entries.map(one => JSON.stringify(one)).filter(line => line.includes(theirs) || line.includes(hand.deviceId)).slice(-5).map(line => line.slice(0, 220)) });
    // At the computer the owner removes the full phone as well.
    await open(a, world, '/agenda');
    await admin(world, 'DELETE', `/v1/pair/devices/${mine}`);
    await sleep(6_000);
    say('removed device', { step: 'the full phone, removed at the computer', ...(await look(a)) });
    await shot(a, 'full-removed');
    say('errors', { a: a.errors, b: b.errors });
    await a.context.close();
    await b.context.close();
  });

  await part('computer', async () => {
    await unlockAsked(world, false);
    const p = await seat('P', 'full', 390);
    await pair(p, world, address, 'later');
    const c = await seat('C', 'full', 1280);
    await pair(c, world, address, 'later');
    const id = await world.raiseQuestion('Which gate is closed');
    await open(c, world, `/agenda/${ANSWER_FERRET}/${id}`);
    say('computer', { step: 'the item at 1280', ...(await look(c)), there: (await textOf(c.page)).includes('Which gate is closed'), yes: await c.page.getByRole('button', { name: /^Yes/u }).or(c.page.getByRole('radio', { name: /^Yes/u })).filter({ visible: true }).count() });
    await shot(c, 'item-before');
    await answer(p, world, 'phone, computer looks on', id);
    let seen = -1;
    for (let turn = 0; turn < 20 && seen < 0; turn += 1) {
      const open = await c.page.getByRole('button', { name: /^Yes/u }).or(c.page.getByRole('radio', { name: /^Yes/u })).filter({ visible: true }).count();
      const text = await textOf(c.page);
      if (open === 0 || /answered|you said|Yes ·/iu.test(text)) seen = turn;
      else await sleep(1_000);
    }
    say('computer', { step: 'answered on the phone', secondsUntilSeen: seen, ...(await look(c)) });
    await shot(c, 'item-after');
    const l = await seat('L', 'limited', 1280);
    await pair(l, world, address, 'later');
    await answer(l, world, 'limited computer at 1280', await world.raiseQuestion('Which lamp is broken'));
    await open(l, world, '/settings/access/devices');
    say('computer', { step: 'limited at 1280 opens Devices', ...(await look(l)) });
    await shot(l, 'devices');
    await open(p, world, '/settings/access/devices');
    const theirs = c.ids[world.daemonId] ?? '';
    await p.page.locator(`[data-pair-revoke-device="${theirs}"]`).click({ timeout: 20_000 });
    await p.page.locator(`[data-pair-revoke-device-confirm="${theirs}"]`).click({ timeout: 8_000 });
    await sleep(8_000);
    say('computer', { step: 'removed from the phone', onMachine: (await devicesOf(world)).some(one => one.id === theirs), ...(await look(c)) });
    await shot(c, 'computer-removed');
    say('computer', { step: 'the phone goes on', ...(await look(p)) });
    say('errors', { p: p.errors, c: c.errors, l: l.errors });
    for (const one of [p, c, l]) await one.context.close();
  });

  await part('machine', async () => {
    // One browser, two machines: it only reads and chats on the first and is a full device on the second.
    process.env.FY_BAD_NETWORK_DIST = join(world.built.work, 'dist');
    await unlockAsked(world, false);
    const m = await seat('M', 'limited', 1280);
    await pair(m, world, address, 'later');
    await answer(m, world, 'first machine, before the second', await world.raiseQuestion('Is the early boat tied'));
    const second = await startWorld({ seed: 22, talk: false, board: false });
    try {
      const other = daemonFront(second);
      await pair({ ...m, who: 'full' }, second, other, 'later');
      say('machine', { step: 'two machines', differ: world.daemonId !== second.daemonId, devices: [(await devicesOf(world)).length, (await devicesOf(second)).length] });
      await answer(m, world, 'first machine, limited', await world.raiseQuestion('Is the first boat tied'));
      await answer({ ...m, who: 'full' }, second, 'second machine, full', await second.raiseQuestion('Is the second boat tied'));
      await answer(m, world, 'first machine, limited, again', await world.raiseQuestion('Is the third boat tied'));
      await m.page.goto(`${APP}/app/`);
      await still(m.page);
      say('machine', { step: 'home with both', ...(await look(m)) });
      await shot(m, 'home');
      await m.context.close();
    } finally { await second.stop().catch(() => undefined); }
  });

  say('end', { pictures: picture });
  for (const close of closers.reverse()) await Promise.resolve(close()).catch(() => undefined);
  await world.stop().catch(() => undefined);
});
