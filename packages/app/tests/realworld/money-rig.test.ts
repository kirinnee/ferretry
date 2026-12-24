/**
 * THROWAWAY WALK RIG (never merged): the loop money limits, for people. One command starts the REAL daemon of this checkout (in
 * process, sela's scripts/test/loop-money/daemon.ts: made-up priced model, tiny limits), serves the REAL signed app, pairs a REAL
 * Chrome to it with a virtual passkey, creates one approved task with a run, and STAYS OPEN. A walker drives the page with
 * `pg.ts` (Chrome over CDP) and the money side with `rigctl` (this file's control port).
 *
 * Env: RIG_DIR (state: where `rig.json` and the pictures go), RIG_CTL (control port), RIG_CDP (Chrome's debug port).
 * Only invented values; no relay (the app is built with the relay directory OFF and Chrome has no outside network).
 */

import { test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BrowserContext, chromium, type Page } from 'playwright-core';
import { moneyDaemon, TALK_FERRET } from '../../../../scripts/test/loop-money/daemon.ts';
import { buildSite, serveSite } from './bad-network/site.ts';

test('the money walk rig stays open', async () => {
const ORDINARY_PATH = process.env.PATH ?? '';
const DIR = process.env.RIG_DIR ?? '/tmp/money-rig';
  const CTL = Number(process.env.RIG_CTL ?? 7510);
  const CDP = Number(process.env.RIG_CDP ?? 7511);
  mkdirSync(DIR, { recursive: true });
  const log = (...words: unknown[]): void => console.log(new Date().toISOString().slice(11, 19), ...words);
  const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

  // The app is built first, with the ordinary PATH (the daemon's PATH is the fake model's).
  const built = await buildSite();
  const w = await moneyDaemon();
  const ok = async (method: string, path: string, body?: unknown) => {
    const answer = await w.call(method, path, body);
    if (answer.status < 200 || answer.status >= 300) throw new Error(`${method} ${path}: ${answer.status} ${answer.text}`);
    return answer.json();
  };
  await w.withPath(async () => {
  await w.confirmLogin();

  // The limits: $1 a run (the spec), $2 a task a day, $3 a machine a day (and a project a day).
  const put = async (path: string, text: string): Promise<void> => {
    let etag: string | undefined;
    const found = await w.call('GET', `/v1/config/file?path=${encodeURIComponent(path)}`);
    if (found.status === 200) etag = found.json().etag;
    await ok('PUT', '/v1/config/file', { path, text, ...(etag === undefined ? {} : { etag }) });
  };
  await put('loop-projects/unfiled.yaml', 'usdPerDay: 3\nperLoop:\n  usdPerDay: 2\n');
  await put('loops.yaml', 'usdPerDay: 3\n');

  // One approved task with a run.
  const spec = (usd: number): string =>
    `# Make spec\n\n## Goal\n\nKeep the invented file.\n\n## Approach\n\nRun the offline fake model.\n\n## Decisions\n\nKeep all uncommitted work.\n\n## Not doing\n\nNo provider calls.\n\n## Risk\n\nOnly a temporary home is used.\n\n## Done when\n\n- G1: the file is still there\n\n## Built check\n\n- run: true (proves G1)\n\n## Limits\n\n- money: $${usd}\n`;
  const made = await ok('POST', '/v1/board/tasks', {
    kind: 'feature',
    title: 'Money Walk',
    ask: { text: 'Stop this invented run at one dollar.', source: 'https://example.test/money-walk' },
    assignee: TALK_FERRET,
  });
  const task = made.task.id as string;
  await ok('POST', `/v1/board/tasks/${task}/triage`, {
    triage: {
      kind: 'make',
      size: 'small',
      risk: { level: 'low', tags: [] },
      emergency: false,
      assumptions: [],
      discovery: null,
      clarity: {
        goalUnclear: false,
        answers: {
          doneCheckable: true,
          placeKnown: true,
          approachKnown: true,
          inputsReachable: true,
          noBlockingUnknowns: true,
          easyToUndo: true,
        },
      },
    },
  });
  await ok('POST', `/v1/board/tasks/${task}/stage`, { stage: 'spec', reason: 'Ready for the invented check.' });
  await ok('PUT', `/v1/board/tasks/${task}/spec`, { markdown: spec(1) });
  await ok('POST', `/v1/board/tasks/${task}/spec/approve`, { version: 1, maxUsd: 1 });
  await ok('POST', `/v1/rounds/${task}/start`, {
    lead: TALK_FERRET,
    folder: w.work(),
    runtimes: { builder: 'claude-default', reviewers: ['other'] },
  });
  const builder = await (async () => {
    for (let n = 0; n < 360; n += 1) {
      const rows = await w.sql<{ ferret: string }>(
        `SELECT ferret FROM round_roles WHERE task = '${task}' AND role = 'builder' ORDER BY generation DESC LIMIT 1`,
      );
      if (rows[0] !== undefined) return rows[0].ferret;
      await sleep(250);
    }
    throw new Error('the builder did not start');
  })();
  log('task', task, 'lead', TALK_FERRET, 'builder', builder);

  // The app and a paired Chrome with a virtual passkey.
  const site = serveSite(built.files);
  const siteOrigin = `http://127.0.0.1:${site.port}`;
  const width = Number(process.env.RIG_WIDTH ?? 390);
  const context: BrowserContext = await chromium.launchPersistentContext(join(DIR, 'chrome'), {
    executablePath: Bun.which('google-chrome') ?? undefined,
    headless: true,
    viewport: { width, height: width < 800 ? 844 : 900 },
    isMobile: width < 800,
    hasTouch: width < 800,
    serviceWorkers: 'block',
    env: { ...process.env, PATH: ORDINARY_PATH } as Record<string, string>,
    args: [
      `--remote-debugging-port=${CDP}`,
      '--proxy-server=socks5://127.0.0.1:9',
      '--proxy-bypass-list=127.0.0.1;localhost',
      '--no-sandbox',
      '--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecksWebSockets',
    ],
  });
  // A passkey can only be made on the hosted origin: its address is answered with the built app, from this machine only.
  await context.route('https://ferretry.pages.dev/**', async route => {
    const u = new URL(route.request().url());
    const r = await fetch(`${siteOrigin}${u.pathname}${u.search}`, { headers: { 'accept-encoding': 'identity' } });
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => {
      if (!['content-encoding', 'content-length'].includes(k)) headers[k] = v;
    });
    await route.fulfill({ status: r.status, headers, body: Buffer.from(await r.arrayBuffer()) });
  });
  const page: Page = context.pages()[0] ?? (await context.newPage());
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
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
  const pairBrowser = async (): Promise<void> => {
    const minted = await w.call('POST', '/v1/pair/code', { form: 'phone' });
    const body = minted.json() as { code: string; pairUrl?: string };
    const fields = new Map(
      new URL(body.pairUrl ?? '').hash
        .slice(1)
        .split(';')
        .slice(1)
        .map(part => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)] as const),
    );
    const fragment = `v1;url=${encodeURIComponent(w.daemon.url)};code=${body.code};fp=${fields.get('fp') ?? ''}`;
    await page.goto('https://ferretry.pages.dev/pair');
    await page.evaluate(f => {
      window.location.hash = f;
    }, fragment);
    await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30_000 });
    await sleep(1500);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const skip = page.getByRole('button', { name: 'Skip for now' });
    const offer = page.locator('[data-first-passkey-offer]');
    await skip.or(offer).or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 }).catch(async () => {
      log('pairing page says:', (await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 400));
      throw new Error('pairing did not finish');
    });
    if (await offer.isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
    if (await skip.isVisible().catch(() => false)) await skip.click();
      };
  await pairBrowser();
  log('Chrome paired', page.url());
    log('page says:', (await page.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 300));

  // The control port: the money side by hand.
  const switches: Record<string, string> = { work: 'on', usage: 'on' };
  const status = async () => ({
    task,
    lead: TALK_FERRET,
    builder,
    daemon: w.daemon.url,
    app: 'https://ferretry.pages.dev (answered from this machine)',
    cdp: CDP,
    switches,
    home: w.daemon.home,
    work: w.work(),
    stops: await w.sql<unknown>('SELECT * FROM round_money_stops'),
    items: await w.items(),
  });
  Bun.serve({
    hostname: '127.0.0.1',
    port: CTL,
    fetch: async request => {
      const url = new URL(request.url);
      const arg = (name: string): string => url.searchParams.get(name) ?? '';
      try {
        if (url.pathname === '/status') return Response.json(await status());
        if (url.pathname === '/spend') {
          await w.appendSpend(arg('ferret'), Math.round(Number(arg('usd')) * 1_000_000));
          return Response.json({ spent: arg('usd'), ferret: arg('ferret') });
        }
        if (url.pathname === '/restart') {
          await w.restart();
          await pairBrowser();
          return Response.json({ restarted: true, daemon: w.daemon.url });
        }
        if (url.pathname === '/switch') {
          // usage | board, on | off. Plugins are chosen at boot, so the daemon restarts; the browser is paired again.
          const name = arg('name');
          const state = arg('state');
          if (!['usage', 'board'].includes(name) || !['on', 'off'].includes(state))
            return new Response('switch?name=usage|board&state=on|off', { status: 400 });
          switches[name === 'board' ? 'work' : 'usage'] = state;
          const text = `work: ${switches.work}\nplugins:\n  usage: ${switches.usage}\n`;
          const found = await w.call('GET', '/v1/config/file?path=plugins.yaml');
          await ok('PUT', '/v1/config/file', { path: 'plugins.yaml', text, ...(found.status === 200 ? { etag: found.json().etag } : {}) });
          await w.restart();
          await pairBrowser();
          return Response.json({ switches, daemon: w.daemon.url });
        }
        if (url.pathname === '/prices') {
          // off: the price list is unreadable (garbage in the file); on: the made-up list is back.
          const file = join(w.daemon.home, 'state/usage/pricing.json');
          if (arg('state') === 'off') {
            if (!existsSync(file + '.good')) copyFileSync(file, file + '.good');
            writeFileSync(file, 'this is not a price list');
          } else copyFileSync(file + '.good', file);
          await w.restart();
          await pairBrowser();
          return Response.json({ prices: arg('state'), daemon: w.daemon.url });
        }
        return new Response('spend?ferret=&usd= | status | restart | switch?name=&state= | prices?state=', { status: 404 });
      } catch (error) {
        return new Response(String(error), { status: 500 });
      }
    },
  });
  writeFileSync(join(DIR, 'rig.json'), JSON.stringify(await status(), null, 2));
  log('RIG READY: control http://127.0.0.1:' + String(CTL), 'chrome cdp', CDP, 'details', join(DIR, 'rig.json'));
  await new Promise(() => undefined);
  });
}, 4 * 3_600_000);
