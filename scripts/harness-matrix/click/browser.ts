/**
 * The real app in real headless Chrome, paired to the matrix world's daemon: the signed site (built by `build-site.sh`) is served under the
 * production origin's name by a local TLS front plus Chrome's resolver rules; the daemon is reached through a second TLS front
 * (`https://matrix.test:<port>`), as the app needs https. NORMAL build kind: the pairing ends in a passkey, made by Chrome's virtual authenticator.
 * Nothing here reads the owner's home; every name is made up. Servers only (it starts Chrome).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { World } from '../world.ts';
import { serveSiteFolder } from './site-serve.ts';

export const APP_NORMAL = 'https://ferretry.pages.dev';
/** Bun fetches this exact version on first import; a variable keeps the type checker from looking for it. */
const PLAYWRIGHT: string = 'playwright-core@1.62.1';
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

// playwright-core is not in the shipped folder: Bun fetches the pinned version into its own cache on first use
// biome-ignore lint/suspicious/noExplicitAny: the module is loaded at run time
type Pw = any;
export interface Click {
  readonly page: Pw;
  /** Everything the page said that was wrong since the last call (console errors, failed requests, http >= 400). */
  problems(): string[];
  shot(name: string): Promise<void>;
  close(): Promise<void>;
}

export interface ClickOptions {
  readonly world: World;
  readonly siteFolder: string;
  readonly kind: 'normal' | 'preview';
  readonly out: string;
  readonly log: (line: string) => void;
}

export const openClick = async (o: ClickOptions): Promise<Click> => {
  const { world, log } = o;
  // the origin the build under test serves its app from is a fact of that build (it moved once): the site folder says it, else the old default
  const named = (() => {
    try {
      return readFileSync(join(o.siteFolder, 'HOSTED-ORIGIN'), 'utf8').trim();
    } catch {
      return '';
    }
  })();
  const app = /^https:\/\/[a-z0-9.-]+$/u.test(named) ? named : APP_NORMAL;
  const pictures = join(o.out, 'pictures');
  mkdirSync(pictures, { recursive: true });
  const { chromium } = (await import(PLAYWRIGHT)) as Pw;
  const plain = serveSiteFolder(o.siteFolder);
  const key = join(o.out, 'k.pem');
  const cert = join(o.out, 'c.pem');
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
      key,
      '-out',
      cert,
      '-days',
      '2',
      '-subj',
      `/CN=${new URL(app).host}`,
      '-addext',
      `subjectAltName=DNS:ferretry.pages.dev,DNS:${new URL(app).hostname},DNS:*.test`,
    ],
    { stdio: 'ignore' },
  );
  const tls = { key: Bun.file(key), cert: Bun.file(cert) };
  const appFront = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    tls,
    fetch: async request => {
      const url = new URL(request.url);
      const upstream = await fetch(`http://127.0.0.1:${String(plain.port)}${url.pathname}${url.search}`, {
        headers: { 'accept-encoding': 'identity' },
      });
      const headers = new Headers(upstream.headers);
      headers.delete('content-length');
      return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers });
    },
  });
  // the daemon behind https (the app is https; a plain-http daemon is mixed content)
  type Data = { path: string; protocols: string[]; up?: WebSocket; queue: (string | ArrayBuffer | Uint8Array)[] };
  const daemonFront = Bun.serve<Data>({
    hostname: '127.0.0.1',
    port: 0,
    tls,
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
      try {
        const upstream = await fetch(`${world.url}${path}`, {
          method: request.method,
          headers,
          body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(),
          redirect: 'manual',
        });
        const out = new Headers(upstream.headers);
        out.delete('content-length');
        out.delete('content-encoding');
        return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: out });
      } catch {
        return new Response('the daemon is not answering', { status: 502 });
      }
    },
    websocket: {
      open(ws) {
        const up = new WebSocket(`${world.url.replace('http', 'ws')}${ws.data.path}`, {
          protocols: ws.data.protocols,
          headers: { origin: app },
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
  const alias = `https://matrix.test:${String(daemonFront.port)}`;
  const found = Bun.which('google-chrome') ?? Bun.which('chromium') ?? Bun.which('chromium-browser');
  if (found === null) throw new Error('no Chrome on this server');
  // END TIME: Chrome runs under `timeout`, so it (and its whole group) is ended after 10 minutes by itself, whatever happens to this process.
  // Only the program this step started: the wrapper is a file of this run's own folder.
  const chrome = join(o.out, 'chrome-10min.sh');
  writeFileSync(chrome, `#!/bin/sh\nexec timeout -k 5 600 '${found}' "$@"\n`, { mode: 0o755 });
  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: [
      `--host-resolver-rules=MAP ${new URL(app).host} 127.0.0.1:${String(appFront.port)}, MAP *.test 127.0.0.1, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1, EXCLUDE localhost`, // nothing outside this machine is reachable: the page can never dial the live relay or its directory
      '--allow-running-insecure-content',
      '--ignore-certificate-errors',
      '--disable-features=HttpsUpgrades,AutoupgradeMixedContent,MixedContentAutoupgrade,LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults',
    ],
  });
  log(`Chrome ${String(browser.version())}; site ${String(plain.files)} files; app ${app}; daemon alias ${alias}`);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ignoreHTTPSErrors: true,
    serviceWorkers: 'allow',
    colorScheme: 'light',
  });
  const page = await context.newPage();
  const problems: string[] = [];
  const note = (text: string): void => {
    problems.push(text);
  };
  page.on('requestfailed', (r: Pw) =>
    note(
      `requestfailed ${String(r.url())
        .replace(/code=[^&;]*/u, 'code=…')
        .slice(0, 140)} ${String(r.failure()?.errorText ?? '')}`,
    ),
  );
  page.on('response', (r: Pw) => {
    if (r.status() >= 400)
      note(
        `http ${String(r.status())} ${String(r.url())
          .replace(/code=[^&;]*/u, 'code=…')
          .slice(0, 140)}`,
      );
  });
  page.on('pageerror', (e: unknown) => note(`pageerror: ${String(e).slice(0, 220)}`));
  page.on('console', (m: Pw) => {
    if (m.type() === 'error') note(`console.error: ${String(m.text()).slice(0, 220)}`);
  });
  let shots = 0;
  const shot = async (name: string): Promise<void> => {
    shots += 1;
    await page
      .screenshot({ path: join(pictures, `${String(shots).padStart(3, '0')}-${name}.jpg`), type: 'jpeg', quality: 70 })
      .catch(() => undefined);
  };

  // pair: a code from the daemon, the app's own pairing page, then (normal build) a passkey made by the virtual authenticator
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const minted = await world.api('POST', '/v1/pair/code', {});
  const body = minted.json as { code?: string; pairUrl?: string; refusal?: string };
  if (typeof body.code !== 'string' || typeof body.pairUrl !== 'string')
    throw new Error(
      `no pairing code (HTTP ${String(minted.status)}): ${String(body.refusal ?? minted.text.slice(0, 120))}`,
    );
  const fp =
    new Map(
      new URL(body.pairUrl).hash
        .slice(1)
        .split(';')
        .slice(1)
        .map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]),
    ).get('fp') ?? '';
  const fragment = `v1;url=${encodeURIComponent(alias)};code=${body.code};fp=${fp}`;
  await page.goto(`${app}/pair`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((f: string) => {
    window.location.hash = f;
  }, fragment);
  await page.getByText('Connect this device?').waitFor({ timeout: 60_000 });
  await sleep(1000);
  await page.locator('[data-step-next]').click({ timeout: 30_000 });
  await sleep(5500);
  const confirm = page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  if (o.kind === 'preview') {
    await page
      .locator('[data-paired-toast]')
      .waitFor({ timeout: 60_000 })
      .catch(() => log('no paired toast (continuing)'));
  } else {
    await page
      .locator('[data-first-passkey-add]')
      .waitFor({ timeout: 45_000 })
      .catch(async (error: unknown) => {
        await shot('pairing-stuck');
        const said = String(
          await page
            .locator('body')
            .innerText()
            .catch(() => ''),
        )
          .replace(/\s+/gu, ' ')
          .slice(0, 500);
        throw new Error(
          `pairing stuck (no passkey step): page says "${said}"; problems: ${problems.slice(0, 5).join(' // ')}; ${String(error).slice(0, 80)}`,
        );
      });
    await page.locator('[data-first-passkey-add]').click();
    const unlock = page.locator('[data-passkey-unlock]');
    await unlock.waitFor({ timeout: 60_000 }).catch(async (error: unknown) => {
      // what the page said after the first passkey was added: the reader needs the words, not only "timeout"
      await shot('unlock-missing');
      const said = String(
        await page
          .locator('body')
          .innerText()
          .catch(() => ''),
      )
        .replace(/\s+/gu, ' ')
        .slice(0, 500);
      throw new Error(
        `pairing stuck (no unlock button after the passkey was added): page says "${said}"; problems: ${problems.slice(0, 5).join(' // ')}; ${String(error).slice(0, 60)}`,
      );
    });
    await unlock.click();
    await sleep(3000);
    const next = page.locator('[data-step-next]');
    if (await next.isVisible().catch(() => false)) await next.click().catch(() => undefined);
    await page
      .locator('[data-paired-toast]')
      .waitFor({ timeout: 60_000 })
      .catch(() => log('no paired toast (continuing)'));
  }
  const notNow = page.getByRole('button', { name: 'Not now', exact: true });
  if (await notNow.isVisible().catch(() => false)) await notNow.click({ timeout: 3000 }).catch(() => undefined);
  log('paired');
  await shot('paired');
  return {
    page,
    problems: () => problems.splice(0),
    shot,
    close: async () => {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
      await appFront.stop(true);
      await daemonFront.stop(true);
      plain.stop();
    },
  };
};
