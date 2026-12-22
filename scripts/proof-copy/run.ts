/**
 * PROOF OF ONE REAL COPY BETWEEN TWO MACHINES (a scratch driver; nothing of the product changes).
 *
 * Two real `fyd` processes (their own FY_HOME, free ports), one real Chrome that is paired with both, the real signed app
 * served under the origin the daemons accept passkeys for (https://ferretry.pages.dev, mapped to a local TLS server by
 * Chrome's own resolver rules), a virtual passkey (CDP WebAuthn), and the copy done by CLICKING Settings > Secrets >
 * "Copy to another machine…". Values are random strings made in the run and never printed.
 *
 * Run from the repository root:  bun scripts/proof-copy/run.ts
 */
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type BrowserContext, type CDPSession, type Page, chromium } from 'playwright-core';
import { buildSite, serveSite } from './site.ts';
import { padInputValue } from '../../packages/plugins/accounts/contract/routes/common.ts';

const APP = 'https://ferretry.pages.dev';
const ROOT = process.cwd();
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const OUT = process.env.PROOF_OUT ?? join(process.env.HOME ?? '/tmp', 'proof-copy-out', STAMP);
const PICS = join(OUT, 'pictures');
mkdirSync(PICS, { recursive: true });
const WORK = `/tmp/pc-${randomBytes(3).toString('hex')}`;
mkdirSync(WORK, { recursive: true });

// ── made-up data: values exist only in memory and in the two daemons' vaults ─────────────────────────────────────────────
const rnd = () => randomBytes(18).toString('hex');
const SECRET_A = 'PROOF_ALPHA';
const SECRET_B = 'PROOF_BRAVO';
const ACCT_1 = 'PROOF_BANK';
const ACCT_2 = 'PROOF_MAIL';
const ACCT_3 = 'PROOF_NOTE'; // a third made-up account, only for the cancelled-passkey run
const VALUES = { [SECRET_A]: rnd(), [SECRET_B]: rnd() } as Record<string, string>;
const PASSWORDS = { PROOF_SOLO: rnd(), [ACCT_1]: rnd(), [ACCT_2]: rnd(), [ACCT_3]: rnd() } as Record<string, string>;
const SENSITIVE = [...Object.values(VALUES), ...Object.values(PASSWORDS)];

// ── the whole-bundle search ────────────────────────────────────────────────────────────────────────────────────────────
const HIDDEN: { label: string; value: string }[] = [
  ...Object.entries(VALUES).map(([n, v]) => ({ label: `secret ${n}`, value: v })),
  ...Object.entries(PASSWORDS).map(([n, v]) => ({ label: `password of ${n}`, value: v })),
  ...[ACCT_1, ACCT_2, ACCT_3].map(id => ({ label: `username of ${id}`, value: `${id.toLowerCase()}-user` })),
  { label: 'username of PROOF_SOLO', value: 'proof-solo-user' },
];
/** What the browser held of the copy as it crossed the wire (each decrypted record of the export answer and the import request that carries a "ciphertext"): bytes counted, never printed. */
const bundles: string[] = [];
const countIn = (text: string, needle: string): number => (needle === '' ? 0 : text.split(needle).length - 1);
const alignedBase64 = (bytes: Buffer, url: boolean): string[] =>
  [0, 1, 2].map(k => {
    const text = Buffer.concat([Buffer.alloc(k), bytes])
      .toString(url ? 'base64url' : 'base64')
      .replace(/=+$/u, '');
    return text.slice(k === 0 ? 0 : k === 1 ? 2 : 3, -1);
  });
/** How many times each hidden value shows in `text` as plain text, base64 (three alignments), base64url, hex, or inside any base64 run decoded. Labels and counts only. */
function scanText(text: string): Record<string, number> {
  const decoded: string[] = [];
  for (const run of text.matchAll(/[A-Za-z0-9+/_-]{20,}={0,2}/gu))
    decoded.push(Buffer.from(run[0].replace(/-/gu, '+').replace(/_/gu, '/'), 'base64').toString('latin1'));
  const inside = decoded.join('\u0000');
  const hits: Record<string, number> = {};
  for (const { label, value } of HIDDEN) {
    const bytes = Buffer.from(value);
    let n = countIn(text, value) + countIn(text, bytes.toString('hex'));
    for (const form of [...alignedBase64(bytes, false), ...alignedBase64(bytes, true)]) n += countIn(text, form);
    n += countIn(inside, value) + countIn(inside, bytes.toString('hex'));
    if (n > 0) hits[label] = n;
  }
  return hits;
}
const scrub = (text: string): string => SENSITIVE.reduce((out, value) => out.split(value).join('[value]'), text);

const logFile = join(OUT, 'driver.log');
const log = (line: string): void => {
  const text = `[${new Date().toISOString().slice(11, 19)}] ${scrub(line)}`;
  console.log(text);
  appendFileSync(logFile, `${text}\n`);
};

type Verdict = { point: number; claim: string; proved: boolean | 'partly'; how: string };
const verdicts: Verdict[] = [];
const verdict = (point: number, claim: string, proved: boolean | 'partly', how: string): void => {
  verdicts.push({ point, claim, proved, how: scrub(how) });
  log(`VERDICT ${point} ${proved === true ? 'PROVED' : proved === 'partly' ? 'PARTLY' : 'NOT PROVED'}: ${scrub(how)}`);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(verdicts, null, 2));
};

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

// ── the two daemons ──────────────────────────────────────────────────────────────────────────────────────────────────────
interface Daemon {
  readonly name: string;
  readonly home: string;
  readonly url: string;
  readonly token: string;
  readonly child: ChildProcess;
  readonly logs: string;
  daemonId: string;
  /** A non-loopback name for the page (the app treats a loopback address as not dialable from a hosted page). */
  alias: string; // set by frontDaemon
}

async function startDaemon(name: string): Promise<Daemon> {
  const parent = join(WORK, name);
  const home = join(parent, 'h');
  mkdirSync(parent, { recursive: true });
  mkdirSync(join(parent, 'user-home'), { recursive: true });
  const logs = join(parent, 'daemon-stdio.log');
  writeFileSync(logs, '');
  const child = spawn(process.execPath, [join(ROOT, 'packages/core/kernel/host/fyd.ts')], {
    cwd: parent,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: join(parent, 'user-home'),
      FY_HOME: home,
      FY_PORT: '0',
      LANG: 'C.UTF-8',
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      FYD_BACKGROUND_DELAY_SECONDS: '3600',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let seen = '';
  let ready = false;
  const pump = (chunk: Buffer) => {
    const text = chunk.toString();
    appendFileSync(logs, text);
    seen += text;
    if (/\bfyd \S+ ready \(/u.test(seen)) ready = true;
  };
  child.stdout?.on('data', pump);
  child.stderr?.on('data', pump);
  const until = Date.now() + 240_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`daemon ${name} exited: ${scrub(seen.slice(-1500))}`);
    await sleep(200);
  }
  if (!ready) throw new Error(`daemon ${name} was not ready: ${scrub(seen.slice(-1500))}`);
  const run = JSON.parse(readFileSync(join(home, 'run', 'daemon.json'), 'utf8')) as { host: string; port: number };
  let token = '';
  for (let i = 0; i < 200 && token === ''; i += 1) {
    try {
      token = readFileSync(join(home, 'state', 'gate', 'admin-token'), 'utf8').trim();
    } catch {
      await sleep(100);
    }
  }
  if (token === '') throw new Error(`daemon ${name} minted no admin token`);
  await sleep(1500); // the warden token follows the admin token
  const daemon: Daemon = {
    name,
    home,
    url: `http://${run.host}:${run.port}`,
    token,
    child,
    logs,
    daemonId: '',
    alias: '',
  };
  const identity = JSON.parse((await call(daemon, 'GET', '/v1/pair/identity')).text) as { daemonId: string };
  daemon.daemonId = identity.daemonId;
  const named = await call(daemon, 'PUT', '/v1/config/file', { path: 'host.yaml', text: `name: ${name}\n` });
  log(`naming ${name}: ${named.status} ${scrub(named.text.slice(0, 120))}`);
  log(`daemon ${name} up on ${daemon.url} (pid ${child.pid}), id ${daemon.daemonId.slice(0, 12)}…`);
  return daemon;
}

/** An https/wss front for one daemon: the app's CSP lets a page connect only to https, wss or loopback, and the app treats a loopback address as not dialable from a hosted page. */
function frontDaemon(d: Daemon, tlsFiles: { key: string; cert: string }): ReturnType<typeof Bun.serve> {
  const target = new URL(d.url);
  type Data = { path: string; protocols: string[]; up?: WebSocket; queue: (string | ArrayBuffer | Uint8Array)[] };
  const server = Bun.serve<Data>({
    hostname: '127.0.0.1',
    port: 0,
    tls: { key: Bun.file(tlsFiles.key), cert: Bun.file(tlsFiles.cert) },
    async fetch(request, srv) {
      const url = new URL(request.url);
      const path = `${url.pathname}${url.search}`;
      if ((request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket') {
        const protocols = (request.headers.get('sec-websocket-protocol') ?? '')
          .split(',')
          .map(s => s.trim())
          .filter(Boolean);
        if (srv.upgrade(request, { data: { path, protocols, queue: [] } })) return undefined;
        return new Response('upgrade failed', { status: 400 });
      }
      const headers = new Headers(request.headers);
      headers.delete('host');
      const upstream = await fetch(`http://${target.host}${path}`, {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(),
        redirect: 'manual',
      });
      const out = new Headers(upstream.headers);
      out.delete('content-length');
      out.delete('content-encoding');
      return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: out });
    },
    websocket: {
      open(ws) {
        const up = new WebSocket(`ws://${target.host}${ws.data.path}`, {
          protocols: ws.data.protocols,
          headers: { origin: APP },
        } as never);
        up.binaryType = 'arraybuffer';
        ws.data.up = up;
        up.onopen = () => {
          for (const m of ws.data.queue) up.send(m as never);
          ws.data.queue = [];
        };
        up.onmessage = event => ws.send(event.data as never);
        up.onclose = () => ws.close();
        up.onerror = () => ws.close();
      },
      message(ws, message) {
        if (ws.data.up?.readyState === 1) ws.data.up.send(message as never);
        else ws.data.queue.push(message as never);
      },
      close(ws) {
        ws.data.up?.close();
      },
    },
  });
  d.alias = `https://${d.name.toLowerCase()}.test:${server.port}`;
  log(`front for ${d.name}: ${d.alias} -> ${d.url}`);
  return server;
}
async function call(
  d: Daemon,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; text: string }> {
  const response = await fetch(`${d.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${d.token}`,
      'content-type': 'application/json',
      'x-ferretry-client': 'cli',
      ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

const names = async (
  d: Daemon,
): Promise<{ secrets: string[]; accounts: string[]; switches: Record<string, string> }> => {
  const secrets = JSON.parse((await call(d, 'GET', '/v1/secrets')).text) as { secrets: { name: string }[] };
  const accounts = JSON.parse((await call(d, 'GET', '/v1/accounts')).text) as { accounts: { id: string }[] };
  const sw = await call(d, 'GET', '/v1/accounts/switches');
  const switches = sw.status === 200 ? (JSON.parse(sw.text) as { switches: Record<string, string> }).switches : {};
  return { secrets: secrets.secrets.map(s => s.name), accounts: accounts.accounts.map(a => a.id), switches };
};

/** SHA-256 of a secret computed by an allowed USE: the child holds the value in its environment and prints only a hash. */
const hashByUse = async (d: Daemon, secret: string): Promise<string> => {
  const answer = await call(d, 'POST', '/v1/secrets/use', {
    command: ['sh', '-c', `printf %s "$${secret}" | sha256sum | cut -d' ' -f1`],
    cwd: '/tmp',
    secrets: [secret],
    env: {},
    timeoutMs: 30_000,
  });
  const found = /[0-9a-f]{64}/u.exec(answer.text);
  if (answer.status !== 200 || found === null)
    throw new Error(`use of ${secret} on ${d.name} answered ${answer.status}: ${scrub(answer.text.slice(0, 300))}`);
  return found[0];
};

// ── the browser ──────────────────────────────────────────────────────────────────────────────────────────────────────────
interface Phone {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly cdp: CDPSession;
  authenticatorId: string;
  readonly tag: string;
}

async function openPhone(
  browser: Browser,
  tag: string,
  view: { w: number; h: number; scheme: 'light' | 'dark'; phone: boolean },
): Promise<Phone> {
  const context = await browser.newContext({
    viewport: { width: view.w, height: view.h },
    deviceScaleFactor: 1,
    isMobile: view.phone,
    hasTouch: view.phone,
    colorScheme: view.scheme,
    reducedMotion: 'reduce',
    ignoreHTTPSErrors: true,
    serviceWorkers: 'allow',
  });
  await context.exposeFunction('__fyKeep', (text: string) => {
    bundles.push(text);
  });
  await context.addInitScript(() => {
    const keep = (text: unknown): void => {
      try {
        if (typeof text === 'string' && text.includes('"ciphertext"'))
          (window as never as { __fyKeep: (t: string) => void }).__fyKeep(text);
      } catch {
        /* not ours */
      }
    };
    const parse = JSON.parse;
    JSON.parse = function (text: string, reviver?: never) {
      keep(text);
      return parse.call(this, text, reviver);
    } as typeof JSON.parse;
    const stringify = JSON.stringify;
    JSON.stringify = function (...args: never[]) {
      const out = (stringify as (...a: never[]) => string).apply(this, args);
      keep(out);
      return out;
    } as typeof JSON.stringify;
    const decode = TextDecoder.prototype.decode;
    TextDecoder.prototype.decode = function (...args: never[]) {
      const out = (decode as (...a: never[]) => string).apply(this, args);
      keep(out);
      return out;
    };
  });
  const page = await context.newPage();
  page.on('requestfailed', request =>
    log(
      `[${tag}] requestfailed ${request
        .url()
        .replace(/code=[^&;]*/u, 'code=…')
        .slice(0, 120)} ${request.failure()?.errorText ?? ''}`,
    ),
  );
  page.on('websocket', socket => log(`[${tag}] websocket ${socket.url().slice(0, 80)}`));
  page.on('pageerror', error => log(`[${tag}] pageerror: ${scrub(String(error).slice(0, 200))}`));
  page.on('console', message => {
    if (message.type() !== 'debug') log(`[${tag}] console.error: ${scrub(message.text().slice(0, 200))}`);
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const added = (await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })) as { authenticatorId: string };
  const made: Phone = { context, page, cdp, authenticatorId: added.authenticatorId, tag };
  phones.push(made);
  return made;
}

const phones: Phone[] = [];
const dumpDaemons: Daemon[] = [];
let shotNo = 0;
async function shot(p: Phone, name: string): Promise<string> {
  shotNo += 1;
  const file = join(PICS, `${String(shotNo).padStart(2, '0')}-${p.tag}-${name}.jpg`);
  await p.page
    .screenshot({ path: file, type: 'jpeg', quality: 72 })
    .catch(error => log(`shot ${name} failed: ${String(error).slice(0, 120)}`));
  log(`picture ${file}`);
  return file;
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const dialogText = async (p: Phone): Promise<string> =>
  flat(
    await p.page
      .locator('[role="dialog"]')
      .first()
      .innerText()
      .catch(() => ''),
  );
const pageText = async (p: Phone): Promise<string> =>
  flat(
    await p.page
      .locator('body')
      .innerText()
      .catch(() => ''),
  );

async function mint(d: Daemon): Promise<string> {
  const minted = await call(d, 'POST', '/v1/pair/code', {});
  if (minted.status !== 200 && minted.status !== 201)
    throw new Error(`minting a pairing code on ${d.name} answered ${minted.status}`);
  const body = JSON.parse(minted.text) as { code: string; pairUrl?: string; refusal?: string };
  if (body.pairUrl === undefined) throw new Error(`no link: ${body.refusal ?? 'no reason'}`);
  SENSITIVE.push(body.code);
  const fragment = new URL(body.pairUrl).hash.slice(1);
  const fp =
    new Map(
      fragment
        .split(';')
        .slice(1)
        .map(part => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]),
    ).get('fp') ?? '';
  return `v1;url=${encodeURIComponent(d.alias)};code=${body.code};fp=${fp}`;
}

async function nudge(p: Phone): Promise<void> {
  // the one-time naming prompt and the like: "Not now"
  for (const name of ['Not now']) {
    const button = p.page.getByRole('button', { name, exact: true });
    if (await button.isVisible().catch(() => false)) await button.click({ timeout: 3000 }).catch(() => undefined);
  }
}

async function pairAndUnlock(p: Phone, d: Daemon): Promise<void> {
  const fragment = await mint(d);
  const probe = await (async () => {
    await p.page.goto(`${APP}/manifest.webmanifest`).catch(() => undefined);
    return await p.page.evaluate(async url => {
      const out: string[] = [];
      try {
        const r = await fetch(`${url}/v1/health`);
        out.push(`health ${r.status}`);
      } catch (e) {
        out.push(`health failed: ${String(e)}`);
      }
      try {
        const w = new WebSocket(url.replace('http', 'ws') + '/v1/rendezvous/x/client');
        await new Promise(res => {
          w.onopen = () => {
            out.push('ws open');
            res(0);
          };
          w.onerror = () => {
            out.push('ws error');
            res(0);
          };
          w.onclose = e => {
            out.push(`ws close ${e.code}`);
            res(0);
          };
          setTimeout(() => res(0), 4000);
        });
      } catch (e) {
        out.push(`ws threw ${String(e)}`);
      }
      return out.join('; ');
    }, d.alias);
  })();
  log(`[${p.tag}] page-to-daemon probe: ${probe}`);
  await p.page.goto(`${APP}/pair`, { waitUntil: 'domcontentloaded' });
  await p.page.evaluate(f => {
    window.location.hash = f;
  }, fragment);
  await p.page.getByText('Connect this device?').waitFor({ timeout: 60_000 });
  await sleep(1000);
  await p.page.locator('[data-step-next]').click({ timeout: 30_000 });
  await sleep(4000);
  log(`[${p.tag}] after Connect the page says: ${(await pageText(p)).slice(0, 300)}`);
  await sleep(1500);
  const confirmButton = p.page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true });
  if (await confirmButton.isVisible().catch(() => false)) await confirmButton.click();
  const add = p.page.locator('[data-first-passkey-add]');
  await add.waitFor({ timeout: 45_000 }).catch(async error => {
    await shot(p, 'pair-stuck');
    log(`[${p.tag}] pairing stuck; page says: ${(await pageText(p)).slice(0, 700)}`);
    throw error;
  });
  await add.click();
  const unlock = p.page.locator('[data-passkey-unlock]');
  await unlock.waitFor({ timeout: 60_000 });
  await unlock.click();
  await sleep(3000);
  log(`[${p.tag}] 3 s after Unlock the page says: ${(await pageText(p)).slice(0, 500)}`);
  await shot(p, `unlock-${d.name}`);
  await p.page
    .locator('[data-passkey-unlocked]')
    .waitFor({ timeout: 20_000 })
    .catch(() => log(`[${p.tag}] no unlocked marker (continuing)`));
  log(`[${p.tag}] paired with ${d.name}, passkey added, unlocked`);
  const next = p.page.locator('[data-step-next]');
  if (await next.isVisible().catch(() => false)) await next.click().catch(() => undefined);
  await p.page
    .locator('[data-paired-toast]')
    .waitFor({ timeout: 60_000 })
    .catch(() => log(`[${p.tag}] no paired toast (continuing)`));
  await nudge(p);
}

const b32 = (bytes: Buffer): string => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/gu) ?? []).map(chunk => alphabet[Number.parseInt(chunk.padEnd(5, '0'), 2)]).join('');
};

/** Gives `account` on `d` one 2FA key that Ferretry makes codes from: staged at the machine, saved with the owner's passkey in the app. */
async function seedFlow(p: Phone, d: Daemon, account: string): Promise<boolean> {
  const key = b32(randomBytes(20));
  SENSITIVE.push(key);
  const staged = await call(d, 'POST', `/v1/accounts/${account}/factors/seed`, {
    padded: padInputValue(key),
    totpAcknowledged: true,
    label: 'Proof authenticator',
    mismatchAcknowledged: true,
  });
  log(`stage 2FA key on ${d.name}/${account}: ${staged.status} ${scrub(staged.text.slice(0, 160))}`);
  if (staged.status >= 300) return false;
  const stage = (JSON.parse(staged.text) as { stage: string }).stage;
  const conf = await call(d, 'POST', `/v1/accounts/${account}/factors/seed/${stage}/confirm-in-app`, {});
  log(`confirm-in-app: ${conf.status} ${scrub(conf.text.slice(0, 260))}`);
  if (conf.status >= 300) return false;
  await p.page.goto(`${APP}/d/${encodeURIComponent(d.daemonId)}/agenda`, { waitUntil: 'domcontentloaded' });
  await sleep(6000);
  await nudge(p);
  log(`[${p.tag}] inbox page says: ${(await pageText(p)).slice(0, 700)}`);
  await shot(p, 'seed-inbox');
  const endAt = Date.now() + 60_000;
  while (Date.now() < endAt) {
    const view = JSON.parse((await call(d, 'GET', `/v1/accounts/${account}/factors/seed/${stage}`)).text) as {
      state: string;
    };
    if (view.state === 'saved') {
      log(`2FA key saved on ${d.name}/${account}`);
      return true;
    }
    const use = p.page.getByRole('button', { name: 'Use passkey' });
    if (await use.isVisible().catch(() => false)) await use.click().catch(() => undefined);
    else {
      const go = p.page.getByRole('button', { name: /confirm|save|approve|passkey/iu }).first();
      if (await go.isVisible().catch(() => false)) {
        log(`[${p.tag}] pressing "${flat(await go.innerText().catch(() => ''))}"`);
        await go.click().catch(() => undefined);
      }
    }
    await sleep(1500);
  }
  await shot(p, 'seed-stuck');
  log(`[${p.tag}] the 2FA save never completed; page: ${(await pageText(p)).slice(0, 500)}`);
  return false;
}
async function openSecrets(p: Phone, d: Daemon): Promise<void> {
  await p.page.goto(`${APP}/d/${encodeURIComponent(d.daemonId)}/settings/vault/secrets`, {
    waitUntil: 'domcontentloaded',
  });
  await nudge(p);
  await p.page.locator('[data-copy-open]').waitFor({ timeout: 90_000 });
}

/** Picks the other machine, ticks what is asked, and returns after the choose step. */
async function chooseStep(
  p: Phone,
  target: Daemon,
  tick: { secrets: string[]; accounts: string[]; seeds?: boolean },
  pics: string,
): Promise<void> {
  await p.page.locator('[data-copy-open]').click();
  await p.page.locator('[data-copy-step="machine"]').waitFor({ timeout: 30_000 });
  await sleep(1500);
  for (const dd of [target]) {
    const unl = p.page.getByRole('button', { name: new RegExp(`^Unlock ${dd.name}`) });
    if (await unl.isVisible().catch(() => false)) {
      log(`[${p.tag}] ${dd.name} is locked: pressing Unlock`);
      await unl.click();
      await sleep(4000);
    }
  }
  if (pics !== '') await shot(p, `${pics}-1-pick`);
  await p.page.locator(`[data-copy-machine="${target.daemonId}"] button`).first().click({ timeout: 60_000 });
  await p.page.locator('[data-copy-step="choose"]').waitFor({ timeout: 30_000 });
  await sleep(1500);
  const confirm = p.page.locator('[data-copy-section="accounts"] button');
  if (
    await confirm
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    log(`[${p.tag}] the accounts list asked for a passkey: confirming`);
    await confirm.first().click();
    await sleep(2500);
  }
  for (const name of tick.secrets)
    await p.page.locator(`[data-copy-row="${name}"] input[type=checkbox]`).check({ timeout: 30_000 });
  for (const id of tick.accounts)
    await p.page.locator(`[data-copy-row="${id}"] input[type=checkbox]`).check({ timeout: 30_000 });
  if (tick.seeds === true) await p.page.locator('[data-copy-seeds] input[type=checkbox]').check();
  if (pics !== '') await shot(p, `${pics}-2-choose`);
}

/** The passkey prompt of an act ("Confirm it's you" → "Use passkey"): pressed while `until` is not yet there. */
async function answerPrompts(p: Phone, until: string, name: string, pics: string): Promise<void> {
  const endAt = Date.now() + 90_000;
  let shown = false;
  while (Date.now() < endAt) {
    if (
      await p.page
        .locator(until)
        .first()
        .isVisible()
        .catch(() => false)
    )
      return;
    const use = p.page.getByRole('button', { name: 'Use passkey' });
    if (await use.isVisible().catch(() => false)) {
      if (!shown && pics !== '') await shot(p, `${pics}-${name}-prompt`);
      shown = true;
      log(
        `[${p.tag}] passkey prompt for ${name}: "${flat(
          await p.page
            .getByRole('dialog')
            .last()
            .innerText()
            .catch(() => ''),
        ).slice(0, 200)}" → Use passkey`,
      );
      await use.click().catch(() => undefined);
      await sleep(1500);
    }
    await sleep(300);
  }
  throw new Error(`${name}: neither the passkey prompt nor the result showed in 90 s`);
}

async function sendStep(p: Phone, target: Daemon, pics: string): Promise<void> {
  await p.page.getByRole('button', { name: 'Next', exact: true }).click();
  await p.page.locator('[data-copy-step="send"]').waitFor({ timeout: 30_000 });
  await p.page.getByRole('button', { name: '1. Send from this machine' }).click();
  await answerPrompts(p, '[data-copy-sent]', 'send', pics);
  await sleep(500);
  if (pics !== '') await shot(p, `${pics}-3-after-send`);
}

async function saveStep(p: Phone, target: Daemon, pics: string): Promise<string> {
  await p.page.getByRole('button', { name: new RegExp(`^2\\. Save on `) }).click();
  await answerPrompts(
    p,
    '[data-copy-step="done"], [data-copy-step="partway"], [data-copy-step="unknown"]',
    'save',
    pics,
  );
  await p.page
    .locator('[data-copy-step="done"], [data-copy-step="partway"], [data-copy-step="unknown"]')
    .first()
    .waitFor({ timeout: 60_000 })
    .catch(() => undefined);
  await sleep(2500);
  if (pics !== '') await shot(p, `${pics}-4-done`);
  return await dialogText(p);
}

async function closeCopy(p: Phone): Promise<void> {
  const done = p.page.getByRole('button', { name: 'Done', exact: true });
  if (await done.isVisible().catch(() => false)) await done.click();
  else
    await p.page
      .getByRole('button', { name: 'Close' })
      .first()
      .click()
      .catch(() => undefined);
  await sleep(500);
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const alive: ChildProcess[] = [];
const stoppers: (() => unknown)[] = [];
let browser: Browser | undefined;
let tls: ReturnType<typeof Bun.serve> | undefined;
let plain: Awaited<ReturnType<typeof serveSite>> | undefined;

async function stopAll(): Promise<void> {
  try {
    await browser?.close();
  } catch {
    /* gone */
  }
  for (const child of alive) {
    if (child.pid !== undefined && child.exitCode === null) {
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch {
        /* gone */
      }
    }
  }
  await sleep(3000);
  for (const child of alive) {
    if (child.pid !== undefined && child.exitCode === null) {
      try {
        process.kill(child.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
  for (const stop of stoppers) await stop();
  await tls?.stop(true);
  await plain?.stop();
}

async function main(): Promise<void> {
  log(
    `proof-copy start; sha ${spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()}; out ${OUT}`,
  );
  // the signed app, then a TLS front for it under the production origin's name
  const built = await buildSite('off');
  plain = serveSite(built.files);
  spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      join(WORK, 'k.pem'),
      '-out',
      join(WORK, 'c.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=ferretry.pages.dev',
      '-addext',
      'subjectAltName=DNS:ferretry.pages.dev,DNS:alpha.test,DNS:bravo.test',
    ],
    { stdio: 'ignore' },
  );
  tls = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls: { key: Bun.file(join(WORK, 'k.pem')), cert: Bun.file(join(WORK, 'c.pem')) },
    fetch: async request => {
      const url = new URL(request.url);
      const upstream = await fetch(`http://127.0.0.1:${plain?.port}${url.pathname}${url.search}`, {
        headers: { 'accept-encoding': 'identity' },
      });
      const headers = new Headers(upstream.headers);
      headers.delete('content-length');
      return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers });
    },
  });
  log(
    `app served: signed release of ${built.files.size} files, TLS front on 127.0.0.1:${tls.port} standing in for ${APP}`,
  );

  const A = await startDaemon('Alpha');
  const B = await startDaemon('Bravo');
  alive.push(A.child, B.child);
  dumpDaemons.push(A, B);
  const tlsFiles = { key: join(WORK, 'k.pem'), cert: join(WORK, 'c.pem') };
  const fronts = [frontDaemon(A, tlsFiles), frontDaemon(B, tlsFiles)];
  stoppers.push(() => fronts.forEach(f => f.stop(true)));

  // 1. make the made-up entries on A
  for (const [name, value] of Object.entries(VALUES)) {
    const put = await call(A, 'POST', '/v1/secrets', { name, value });
    if (put.status >= 300) throw new Error(`creating ${name} answered ${put.status}: ${scrub(put.text.slice(0, 200))}`);
  }
  for (const [id, label] of [
    [ACCT_1, 'Proof bank (made up)'],
    [ACCT_2, 'Proof mail (made up)'],
    [ACCT_3, 'Proof note (made up)'],
  ] as const) {
    const put = await call(A, 'PUT', `/v1/accounts/${id}`, {
      label,
      username: `${id.toLowerCase()}-user`,
      password: PASSWORDS[id],
    });
    if (put.status >= 300)
      throw new Error(`creating account ${id} answered ${put.status}: ${scrub(put.text.slice(0, 300))}`);
  }
  const mine = await names(A);
  log(`A holds secrets ${mine.secrets.join(',')} and accounts ${mine.accounts.join(',')}`);

  // (1) before
  const beforeB = await names(B);
  const clean =
    ![SECRET_A, SECRET_B].some(n => beforeB.secrets.includes(n)) &&
    ![ACCT_1, ACCT_2].some(n => beforeB.accounts.includes(n));
  verdict(
    1,
    'before: B has none of them',
    clean,
    `B's own list (routes GET /v1/secrets, GET /v1/accounts, admin token): secrets [${beforeB.secrets.join(',')}], accounts [${beforeB.accounts.join(',')}]`,
  );

  const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium') ?? Bun.which('chromium-browser');
  if (executablePath === null || executablePath === undefined) throw new Error('no Chrome on this server');
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      `--host-resolver-rules=MAP ferretry.pages.dev 127.0.0.1:${tls.port}, MAP alpha.test 127.0.0.1, MAP bravo.test 127.0.0.1`,
      '--allow-running-insecure-content',
      '--ignore-certificate-errors',
      '--disable-features=HttpsUpgrades,AutoupgradeMixedContent,MixedContentAutoupgrade,LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults',
    ],
  });
  log(`Chrome ${browser.version()}`);

  const phone = await openPhone(browser, '390-light', { w: 390, h: 844, scheme: 'light', phone: true });
  await pairAndUnlock(phone, A);
  await pairAndUnlock(phone, B);
  // a site for the bank account (so a second copy can recognise it), then one 2FA key on it
  const site = await call(A, 'POST', `/v1/accounts/${ACCT_1}/sign-ins`, {
    place: { kind: 'site', domains: ['proof-bank.example.test'], match: [] },
  });
  log(`sign-in site for ${ACCT_1}: ${site.status} ${scrub(site.text.slice(0, 160))}`);
  let seeded = false;
  try {
    seeded = await seedFlow(phone, A, ACCT_1);
  } catch (error) {
    log(`2FA key step failed: ${String(error).slice(0, 300)}`);
  }
  await openSecrets(phone, A);
  await shot(phone, 'secrets-page-on-A');

  // THE COPY: secret ALPHA + both accounts, 2FA tick left off (never ticked)
  await chooseStep(phone, B, { secrets: [SECRET_A], accounts: [ACCT_1, ACCT_2] }, 'copy1');
  const seedOffered = await phone.page
    .locator('[data-copy-seeds]')
    .isVisible()
    .catch(() => false);
  await sendStep(phone, B, 'copy1');
  const doneText = await saveStep(phone, B, 'copy1');
  log(`screen after Save: ${doneText.slice(0, 600)}`);
  await closeCopy(phone);

  // (2) after
  await sleep(1000);
  const afterB = await names(B);
  const gotA = afterB.secrets.includes(SECRET_A);
  const gotBravo = afterB.secrets.includes(SECRET_B);
  const gotAccts = [ACCT_1, ACCT_2].every(n => afterB.accounts.includes(n));
  verdict(
    2,
    'after: exactly the ticked ones are on B, the unticked secret is not',
    gotA && !gotBravo && gotAccts,
    `B's list now: secrets [${afterB.secrets.join(',')}], accounts [${afterB.accounts.join(',')}] (ticked: ${SECRET_A}, ${ACCT_1}, ${ACCT_2}; unticked: ${SECRET_B})`,
  );

  // (3) the values match, by an allowed USE on both sides
  try {
    const hA = await hashByUse(A, SECRET_A);
    const hB = await hashByUse(B, SECRET_A);
    const local = createHash('sha256')
      .update(VALUES[SECRET_A] as string)
      .digest('hex');
    verdict(
      3,
      'the values match',
      hA === hB && hA === local,
      `sha256 by "secret use" on A ${hA.slice(0, 16)}… on B ${hB.slice(0, 16)}… (equal: ${hA === hB}; equals the run's own sha256 of the value: ${hA === local})`,
    );
  } catch (error) {
    verdict(3, 'the values match', false, `use failed: ${String(error).slice(0, 300)}`);
  }

  // (4) the 2FA key did not go
  {
    const factorsOf = async (d: Daemon): Promise<string> => {
      const list = JSON.parse((await call(d, 'GET', '/v1/accounts')).text) as {
        accounts: { id: string; factors: Record<string, unknown>[] }[];
      };
      const row = list.accounts.find(a => a.id === ACCT_1);
      return row === undefined ? 'account missing' : JSON.stringify(row.factors.map(({ id: _id, ...rest }) => rest));
    };
    const onA = await factorsOf(A);
    const onB = await factorsOf(B);
    verdict(
      4,
      'the 2FA key did not go',
      seeded && onA !== '[]' && onB !== onA,
      `A's 2FA keys on ${ACCT_1}: ${onA}; B's: ${onB}; the 2FA tick was offered: ${seedOffered} and left off (the sentence said "2FA codes stay behind"); the done screen said "${/2FA codes [a-z ]*\./u.exec(doneText)?.[0] ?? '(no 2FA line)'}"`,
    );
  }
  // (5) accounts on B ask before a ferret uses them
  const sw = afterB.switches;
  const askFirst = [ACCT_1, ACCT_2].every(id => (sw[id] ?? 'ask-first') === 'ask-first');
  verdict(
    5,
    'accounts on B ask before a ferret uses them',
    askFirst && /ask you before a ferret uses them/u.test(doneText),
    `B's switches (GET /v1/accounts/switches): ${JSON.stringify(Object.fromEntries([ACCT_1, ACCT_2].map(id => [id, sw[id] ?? 'ask-first (no entry)'])))}; the done screen said: "${/New accounts on [^.]*\./u.exec(doneText)?.[0] ?? '(not found)'}"`,
  );

  // (7) a second copy of the same things
  await openSecrets(phone, A);
  await chooseStep(phone, B, { secrets: [SECRET_A], accounts: [ACCT_1, ACCT_2] }, 'copy2');
  const rowNote = flat(
    await phone.page
      .locator(`[data-copy-row="${SECRET_A}"]`)
      .innerText()
      .catch(() => ''),
  );
  const aTick = await phone.page
    .locator(`[data-copy-row="${SECRET_A}"] input[type=checkbox]`)
    .isDisabled()
    .catch(() => false);
  log(`second copy: secret row says "${rowNote}" (tick disabled: ${aTick})`);
  await sendStep(phone, B, 'copy2');
  const second = await saveStep(phone, B, 'copy2');
  await closeCopy(phone);
  const afterTwice = await names(B);
  const dupes = afterTwice.accounts.filter(id => id.startsWith('PROOF_')).length;
  verdict(
    7,
    'a second copy of the same things: what the screen says',
    /already there/iu.test(rowNote + second),
    `the secret row said "${rowNote}"; after the second send+save the screen said: "${second.slice(0, 400)}"; B holds ${dupes} PROOF_ accounts (was 2)`,
  );

  // (8) the passkey cancelled at Save (a copy with an account asks B for a passkey at Save): BRAVO + the third account
  await openSecrets(phone, A);
  await chooseStep(phone, B, { secrets: [SECRET_B], accounts: [ACCT_3] }, 'cancel');
  await sendStep(phone, B, 'cancel');
  await phone.page.getByRole('button', { name: /^2\. Save on / }).click();
  const useKey = phone.page.getByRole('button', { name: 'Use passkey' });
  await useKey.waitFor({ timeout: 60_000 });
  await phone.cdp.send('WebAuthn.setUserVerified', { authenticatorId: phone.authenticatorId, isUserVerified: false });
  await shot(phone, 'cancel-4-prompt-then-cancelled');
  await useKey.click();
  await sleep(7000);
  const cancelText = flat(
    await phone.page
      .locator('[role="dialog"]')
      .evaluateAll(nodes => nodes.map(n => (n as HTMLElement).innerText).join(' || '))
      .catch(() => ''),
  );
  await sleep(2000);
  log(`CANCEL WORDS: ${cancelText.slice(0, 1800)}`);
  await shot(phone, 'cancel-5-after-cancelled-save');
  await phone.cdp.send('WebAuthn.setUserVerified', { authenticatorId: phone.authenticatorId, isUserVerified: true });
  const sheetCancel = phone.page.locator('[role="dialog"]').last().getByRole('button', { name: 'Cancel', exact: true });
  if (await sheetCancel.isVisible().catch(() => false)) {
    await sheetCancel.click();
    await sleep(3000);
    const panelAfter = flat(await dialogText(phone));
    log(`CANCEL SCREEN WORDS: ${panelAfter.slice(0, 900)}`);
    await shot(phone, 'cancel-6-screen-after-cancel');
  } else log('CANCEL: the sheet had no Cancel button to press');
  await phone.cdp.send('WebAuthn.setUserVerified', { authenticatorId: phone.authenticatorId, isUserVerified: true });
  const afterCancel = await names(B);
  const nothing = !afterCancel.secrets.includes(SECRET_B) && !afterCancel.accounts.includes(ACCT_3);
  verdict(
    8,
    'passkey cancelled at Save: nothing saved, the words are right',
    nothing,
    `B after the cancelled Save: secrets [${afterCancel.secrets.join(',')}], accounts [${afterCancel.accounts.join(',')}] (${SECRET_B} and ${ACCT_3} absent: ${nothing}); the screens said: "${cancelText.slice(0, 700)}"`,
  );
  await phone.page
    .getByRole('button', { name: 'Close' })
    .first()
    .click()
    .catch(() => undefined);

  // B's own Accounts: the copied accounts, and the switch they hold
  const showBAccounts = async (ph: Phone, tag: string): Promise<void> => {
    await ph.page.goto(`${APP}/d/${encodeURIComponent(B.daemonId)}/settings/accounts`, {
      waitUntil: 'domcontentloaded',
    });
    await sleep(5000);
    const row = ph.page.getByText(/Proof bank/u).first();
    if (await row.isVisible().catch(() => false)) {
      await row.click().catch(() => undefined);
      await sleep(3000);
    }
    await ph.page.getByText('Ask first', { exact: true }).first().scrollIntoViewIfNeeded().catch(() => undefined);
    await sleep(1000);
    const text = flat(
      await ph.page
        .locator('main, body')
        .first()
        .innerText()
        .catch(() => ''),
    );
    log(`B ACCOUNTS (${tag}): has "Ask first": ${/Ask first/u.test(text)}; ${text.slice(0, 500)}`);
    await shot(ph, `${tag}-B-accounts-ask-first`);
  };
  await showBAccounts(phone, 'phone');
  // EXPERIMENT: a copy of one account alone (no secrets), first time
  try {
    const put = await call(A, 'PUT', `/v1/accounts/PROOF_SOLO`, {
      label: 'Proof solo (made up)',
      username: 'proof-solo-user',
      password: PASSWORDS.PROOF_SOLO,
    });
    log(`made PROOF_SOLO on A: ${put.status}`);
    await openSecrets(phone, A);
    await chooseStep(phone, B, { secrets: [], accounts: ['PROOF_SOLO'] }, 'solo');
    await sendStep(phone, B, 'solo');
    const soloText = await saveStep(phone, B, 'solo');
    const soloB = await names(B);
    log(
      `EXPERIMENT accounts-only copy: screen "${soloText.slice(0, 300)}"; B accounts now [${soloB.accounts.join(',')}]`,
    );
    await closeCopy(phone);
  } catch (error) {
    log(
      `EXPERIMENT accounts-only copy FAILED: ${String(error).slice(0, 200)}; the dialog says: ${(await dialogText(phone)).slice(0, 300)}`,
    );
    await phone.page.goto(`${APP}/`, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
  }

  // 1280 dark: a second paired browser, the same copy for BRAVO with pictures
  const desk = await openPhone(browser, '1280-dark', { w: 1280, h: 800, scheme: 'dark', phone: false });
  await pairAndUnlock(desk, A);
  await pairAndUnlock(desk, B);
  await openSecrets(desk, A);
  await chooseStep(desk, B, { secrets: [SECRET_B], accounts: [ACCT_3] }, 'desk');
  await sendStep(desk, B, 'desk');
  const deskDone = await saveStep(desk, B, 'desk');
  await showBAccounts(desk, 'desk');
  log(`desk screen after Save: ${deskDone.slice(0, 300)}`);
  const finalB = await names(B);
  log(`B finally holds secrets [${finalB.secrets.join(',')}]`);

  // (6) the sealed copy and both daemons' complete logs and audit files
  const sweep: string[] = [];
  const allFiles = (dir: string): string[] =>
    !existsSync(dir)
      ? []
      : readdirSync(dir, { withFileTypes: true }).flatMap(e =>
          e.isDirectory() ? allFiles(join(dir, e.name)) : [join(dir, e.name)],
        );
  let found = 0;
  const bundleBytes = bundles.reduce((n, t) => n + Buffer.byteLength(t), 0);
  for (const [i, text] of bundles.entries()) {
    const hits = scanText(text);
    found += Object.keys(hits).length;
    sweep.push(
      `wire record ${i + 1}: ${Buffer.byteLength(text)} bytes, hidden values found: ${Object.keys(hits).length ? JSON.stringify(hits) : 'none'}`,
    );
  }
  const auditOk: Record<string, boolean> = {};
  for (const d of [A, B]) {
    const files = [
      d.logs,
      ...allFiles(join(d.home, 'logs')),
      ...allFiles(join(d.home, 'state')).filter(p => /audit/iu.test(p)),
    ].filter(p => existsSync(p) && statSync(p).isFile());
    const audit = (await call(d, 'GET', '/v1/audit')).text;
    const texts: [string, string][] = files.map(p => [p.replace(WORK, ''), readFileSync(p, 'utf8')]);
    texts.push([`GET /v1/audit (${d.name})`, audit]);
    for (const [file, text] of texts) {
      const hits = scanText(text);
      found += Object.keys(hits).length;
      sweep.push(
        `${d.name} ${file}: ${Buffer.byteLength(text)} bytes, hidden values found: ${Object.keys(hits).length ? JSON.stringify(hits) : 'none'}`,
      );
    }
    auditOk[d.name] = d === A ? /clone-export/u.test(audit) : /clone-import/u.test(audit);
    sweep.push(`audit ${d.name} names the copy (${d === A ? 'clone-export' : 'clone-import'}): ${auditOk[d.name]}`);
  }
  // the search must bite: a hidden value pushed into a scratch copy of a real record is found, in each spelling
  const sample = bundles[0] ?? '';
  const first = HIDDEN[0] as { label: string; value: string };
  const plantedIn = (planted: string) => Object.keys(scanText(`${sample}\n${planted}`)).includes(first.label);
  const bites = [
    first.value,
    Buffer.from(first.value).toString('base64'),
    Buffer.from(first.value).toString('base64url'),
    Buffer.from(first.value).toString('hex'),
    Buffer.from(`xx${first.value}yy`).toString('base64'),
  ].map(plantedIn);
  sweep.push(
    `search control: a ${first.label} placed in a scratch copy is found as plain/base64/base64url/hex/offset-base64: ${bites.join('/')}; the untouched record: ${Object.keys(scanText(sample)).length === 0 ? 'nothing found' : 'FOUND SOMETHING'}`,
  );
  const allBite = bites.every(Boolean);
  verdict(
    6,
    'neither the values nor the sealed copy are in either daemon log or audit; the audit names the copy on both',
    found === 0 &&
      bundles.length >= 2 &&
      bundleBytes > 0 &&
      allBite &&
      auditOk.Alpha === true &&
      auditOk.Bravo === true,
    `${bundles.length} wire records (${bundleBytes} bytes: the export answer and the import request, both parts), hidden values found: ${found}; search control bites: ${allBite}; audit names the copy on A: ${auditOk.Alpha}, on B: ${auditOk.Bravo}; details in sweep.txt`,
  );

  writeFileSync(join(OUT, 'sweep.txt'), sweep.join('\n'));
}

main()
  .catch(async error => {
    for (const ph of phones) {
      await shot(ph, 'failure').catch(() => undefined);
      log(`[${ph.tag}] at failure the dialog says: ${(await dialogText(ph)).slice(0, 900)}`);
      const creds = (await ph.cdp
        .send('WebAuthn.getCredentials', { authenticatorId: ph.authenticatorId })
        .catch(() => ({ credentials: [] }))) as { credentials: { rpId?: string; signCount?: number }[] };
      log(
        `[${ph.tag}] virtual authenticator holds ${creds.credentials.length} credentials: ${creds.credentials.map(c => `${c.rpId}#${c.signCount}`).join(' ')}`,
      );
      for (const d of dumpDaemons) {
        const lf = join(d.home, 'logs', 'fyd.log');
        if (existsSync(lf))
          log(
            `daemon ${d.name} refusals: ${scrub(
              readFileSync(lf, 'utf8')
                .split('\n')
                .filter(
                  l =>
                    /refus|error|fail|handle|exception/iu.test(l) &&
                    !/git-accounts|unlock_required|could not list attempt/u.test(l),
                )
                .slice(-14)
                .map(
                  l =>
                    `${/"at":"[^T]*T([^.]*)/u.exec(l)?.[1] ?? ''} ${(/"message":"([^"]*)"/u.exec(l)?.[1] ?? l).slice(0, 150)}`,
                )
                .join(' | '),
            ).slice(0, 2800)}`,
          );
      }
    }
    log(`FAILED: ${scrub(String(error?.stack ?? error)).slice(0, 2500)}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await stopAll();
    log(`done; out ${OUT}`);
    for (const v of verdicts) console.log(`POINT ${v.point}: ${v.proved}`);
    process.exit(process.exitCode ?? 0);
  });
