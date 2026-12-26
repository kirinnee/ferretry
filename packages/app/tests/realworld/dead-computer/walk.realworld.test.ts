/**
 * THE DEAD-COMPUTER WALK (card F14225). The real signed app, one or two real sandbox daemons, each behind its own
 * loopback port, and a real Chromium at 390 and 1280. A paired computer is made dead in each of the ways a computer dies,
 * and the app is opened fresh and, separately, was already open; every second of the first twenty is read off the page
 * (what stands on it, what a person can press), then the way out is tried (the bare `/settings`, the other computer).
 *
 * It MEASURES; it asserts nothing about the outcome, so it is the same file before and after the fix and its numbers are
 * the before/after of the pull request. Off unless `FY_DEAD_WALK=1`.
 *
 *   FY_DEAD_WALK=1 FY_DEAD_OUT=<folder> [FY_DEAD_ONLY=a,d] [FY_DEAD_VPS=390,1280] \
 *     bun test --config=bunfig.realworld.toml --timeout 3000000 packages/app/tests/realworld/dead-computer/walk.realworld.test.ts
 *
 * Case keys: `a` daemon stopped, `b` link blacked out, `c1` this device removed there, `c2` a different daemon at the old
 * address, `d` answers nothing, `e1` machine older than the app, `e2` machine newer. A `two-` prefix keeps a second living
 * computer ("Birch") beside the dead one ("Maple"). Names are invented. Loopback only.
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { type StartedDaemon, startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { CLEAN, type Shaper, startShaper } from '../../../../../scripts/test/shaper/index.ts';
import { pageSettled, sharedChromium } from '../../support/browser/index.ts';
import { buildSite, serveSite } from '../bad-network/site.ts';

setDefaultTimeout(50 * 60_000);

const on = process.env.FY_DEAD_WALK === '1';
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

interface Computer {
  readonly name: string;
  readonly version: string;
  daemon: StartedDaemon;
  shaper: Shaper;
  readonly port: number;
  readonly id: string;
  readonly origin: string;
  readonly admin: (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
}

/** The sample times, in ms after the page was opened (fresh) or the computer was broken (open). */
const SAMPLES = [500, 1000, 2000, 4000, 8000, 14000, 20000];
const SHOT_AT = new Set([2000, 20000]);

const VIEWPORTS = {
  '390': { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '1280': { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
} as const;

type Vp = keyof typeof VIEWPORTS;
type Mode = 'fresh' | 'open';

interface Probe {
  readonly path: string;
  readonly text: string;
  readonly acts: readonly string[];
  readonly waiting: boolean;
}

/** What is on the page now: its path, its words, and everything a person could press, with where a link goes. */
const probe = (page: Page): Promise<Probe> =>
  page
    .evaluate((): Probe => {
      const shown = (el: Element): boolean => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const acts = [...document.querySelectorAll('a[href],button,[role=button],[role=link],[role=tab]')]
        .filter(shown)
        .map(el => {
          const words = (el.textContent || el.getAttribute('aria-label') || '')
            .trim()
            .replace(/\s+/gu, ' ')
            .slice(0, 44);
          const href = el instanceof HTMLAnchorElement ? ` -> ${el.getAttribute('href')}` : '';
          return words === '' ? '' : `${words}${href}`;
        })
        .filter(entry => entry !== '');
      const main = document.querySelector('main') ?? document.body;
      return {
        path: location.pathname + location.search,
        text: (main as HTMLElement).innerText.replace(/\s+/gu, ' ').trim().slice(0, 260),
        acts: acts.slice(0, 30),
        waiting: document.querySelector('[data-loading],.fy-loading,[aria-busy="true"]') !== null,
      };
    })
    .catch(
      (error: unknown): Probe => ({
        path: '?',
        text: `(page unreadable: ${String(error instanceof Error ? error.message : error)
          .split('\n')[0]
          ?.slice(0, 100)})`,
        acts: [],
        waiting: false,
      }),
    );

describe.skipIf(!on)('the dead-computer walk', () => {
  const out = process.env.FY_DEAD_OUT ?? join(tmpdir(), `dead-walk-${process.pid}`);
  const only = (process.env.FY_DEAD_ONLY ?? '').split(',').filter(key => key !== '');
  const vps = (process.env.FY_DEAD_VPS ?? '390,1280').split(',') as Vp[];
  mkdirSync(out, { recursive: true });
  const log = (record: unknown): void => {
    const line = JSON.stringify(record);
    appendFileSync(join(out, 'walk.jsonl'), `${line}\n`);
    console.log(`WALK ${line}`);
  };

  const boot = async (opts: {
    readonly name: string;
    readonly version: string;
    readonly registry: Awaited<ReturnType<typeof realDaemonRegistry>>;
    readonly port?: number;
  }): Promise<Computer> => {
    const daemon = await startDaemon({ name: 'A', daemon: opts.registry } as never, {
      version: opts.version,
      workOn: true,
      // The machine's own name, so no pairing offers to name it and no host name is ever drawn.
      seed: async home => {
        await mkdir(join(home, 'config'), { recursive: true });
        await Bun.write(join(home, 'config', 'host.yaml'), `name: ${JSON.stringify(opts.name)}\n`);
      },
    });
    const token = await daemon.adminToken();
    const admin = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${daemon.url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-ferretry-client': 'cli',
          ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, text: await response.text() };
    };
    const unlock = await admin('PATCH', '/v1/security', { unlockOnOpen: false });
    if (unlock.status !== 200) throw new Error(`turning the unlock off answered ${unlock.status}`);
    const shaper = startShaper({
      label: opts.name,
      upstream: { hostname: '127.0.0.1', port: Number(new URL(daemon.url).port) },
      profile: CLEAN,
      ...(opts.port === undefined ? {} : { port: opts.port }),
    });
    const id = (JSON.parse((await admin('GET', '/v1/pair/identity')).text) as { daemonId: string }).daemonId;
    return {
      name: opts.name,
      version: opts.version,
      daemon,
      shaper,
      port: shaper.port,
      id,
      origin: `http://127.0.0.1:${shaper.port}`,
      admin,
    };
  };

  const pair = async (siteOrigin: string, page: Page, computer: Computer): Promise<void> => {
    const minted = await computer.admin('POST', '/v1/pair/code', {});
    const body = JSON.parse(minted.text) as { code: string; pairUrl?: string };
    if (body.pairUrl === undefined) throw new Error(`no pairing link (${minted.status})`);
    const fields = new Map(
      new URL(body.pairUrl).hash
        .slice(1)
        .split(';')
        .slice(1)
        .map(part => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)] as const),
    );
    const fragment = `v1;url=${encodeURIComponent(computer.origin)};code=${body.code};fp=${fields.get('fp') ?? ''}`;
    const trail: string[] = [];
    page.on('console', message => {
      if (message.type() === 'error') trail.push(`console: ${message.text().slice(0, 160)}`);
    });
    page.on('pageerror', error => trail.push(`pageerror: ${error.message.slice(0, 160)}`));
    page.on('requestfailed', request =>
      trail.push(`failed: ${new URL(request.url()).pathname.slice(0, 60)} ${request.failure()?.errorText ?? ''}`),
    );
    page.on('response', response => {
      if (response.status() >= 400)
        trail.push(`${response.status()}: ${new URL(response.url()).pathname.slice(0, 60)}`);
    });
    page.on('websocket', socket => trail.push(`socket: ${new URL(socket.url()).pathname.slice(0, 60)}`));
    let step = 'open the pair page';
    try {
      await page.goto(`${siteOrigin}/pair`);
      await page.evaluate(value => {
        window.location.hash = value;
      }, fragment);
      step = 'press Connect';
      await pageSettled(page, 20_000);
      await page.getByRole('button', { name: 'Connect' }).click({ timeout: 30_000 });
      step = 'wait for the page to leave /pair';
      // A pairing lands on the paired toast or on onboarding; either way the path leaves /pair. A passkey offer may stand first.
      const offer = page.locator('[data-first-passkey-offer]');
      const deadline = performance.now() + 60_000;
      while (new URL(page.url()).pathname === '/pair' && performance.now() < deadline) {
        if (await offer.isVisible().catch(() => false))
          await page
            .getByRole('button', { name: 'Not now' })
            .click({ timeout: 10_000 })
            .catch(() => undefined);
        await sleep(250);
      }
      if (new URL(page.url()).pathname === '/pair') throw new Error('the page never left /pair');
    } catch (error) {
      const words = await page
        .evaluate(() => document.body.innerText.replace(/\s+/gu, ' ').slice(0, 300))
        .then(text => text.split(body.code).join('[code]'))
        .catch(() => '?');
      await page
        .screenshot({ path: join(out, `pair-failed-${computer.name}-${Date.now()}.png`) })
        .catch(() => undefined);
      throw new Error(
        `pairing ${computer.name} failed at "${step}": ${String(error instanceof Error ? error.message : error).split('\n')[0]} | page: ${words} | ${trail.slice(0, 10).join(' / ')}`,
      );
    }
  };

  /** How each way of dying is done to a computer. The shaper stays in front of a stopped daemon only where the address would still answer. */
  const breakIt = async (
    key: string,
    computer: Computer,
    registry: Awaited<ReturnType<typeof realDaemonRegistry>>,
  ): Promise<Computer> => {
    switch (key) {
      case 'a':
        computer.shaper.stop();
        await computer.daemon.stop();
        return computer;
      case 'b':
        computer.shaper.blackout('both');
        return computer;
      case 'c1': {
        const list = JSON.parse((await computer.admin('GET', '/v1/pair/devices')).text) as unknown;
        const rows = (Array.isArray(list) ? list : ((list as { devices?: unknown[] }).devices ?? [])) as {
          id?: string;
          deviceId?: string;
        }[];
        const device = rows[0]?.deviceId ?? rows[0]?.id;
        if (device === undefined) throw new Error(`no device to remove: ${JSON.stringify(list).slice(0, 200)}`);
        const removed = await computer.admin('DELETE', `/v1/pair/devices/${encodeURIComponent(device)}`);
        if (removed.status >= 300) throw new Error(`removing the device answered ${removed.status}`);
        return computer;
      }
      case 'c2': {
        const port = computer.port;
        computer.shaper.stop();
        await computer.daemon.stop();
        // A different machine at the same address: a new home, so a new identity.
        return await boot({ name: computer.name, version: computer.version, registry, port });
      }
      case 'd':
        computer.shaper.blackout('down');
        return computer;
      default:
        return computer;
    }
  };

  const cases: readonly { readonly key: string; readonly version?: (app: string) => string; readonly fresh?: true }[] =
    [
      { key: 'a' },
      { key: 'b' },
      { key: 'c1' },
      { key: 'c2' },
      { key: 'd' },
      { key: 'e1', version: () => '4.0.0', fresh: true },
      { key: 'e2', version: () => '99.0.0', fresh: true },
      { key: 'two-a' },
      { key: 'two-c1' },
      { key: 'two-d' },
    ];

  test('walk', async () => {
    const generated = (await import('../../../src/generated/surfaces.ts')) as unknown as {
      generated: { appVersion: string };
    };
    const app = generated.generated.appVersion;
    const registry = await realDaemonRegistry();
    const built = await buildSite('off');
    const site = serveSite(built.files);
    const siteOrigin = `http://127.0.0.1:${site.port}`;
    const browser = await sharedChromium();
    log({ at: 'start', app, vps });
    try {
      for (const entry of cases) {
        if (only.length > 0 && !only.includes(entry.key)) continue;
        const two = entry.key.startsWith('two-');
        const key = entry.key.replace(/^two-/u, '');
        for (const vp of vps) {
          for (const mode of (entry.fresh === true ? ['fresh'] : ['fresh', 'open']) as Mode[]) {
            const label = `${entry.key}-${mode}-${vp}`;
            let dead: Computer | undefined;
            let living: Computer | undefined;
            let context: BrowserContext | undefined;
            try {
              const version = entry.version?.(app) ?? app;
              // The living one is paired FIRST so the dead one is the one the app opens on (the newest pairing).
              if (two) living = await boot({ name: 'Birch', version: app, registry });
              dead = await boot({ name: 'Maple', version, registry });
              context = await browser.newContext({ ...VIEWPORTS[vp], serviceWorkers: 'allow' });
              const setup = await context.newPage();
              if (living !== undefined) await pair(siteOrigin, setup, living);
              await pair(siteOrigin, setup, dead);
              // The worker installs the whole release before it takes over: the app then opens from this device whatever the machine does.
              await setup
                .waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
                  timeout: 180_000,
                  polling: 500,
                })
                .catch(() => undefined);
              await setup.close();
              const page = await context.newPage();
              const start = performance.now();
              let t0 = start;
              if (mode === 'open') {
                await page.goto(`${siteOrigin}/app/`);
                await page.waitForURL(/\/d\//u, { timeout: 30_000 }).catch(() => undefined);
                // The first visit offers the setup rail: a person taps Skip for now once, and the machine's own page stands.
                await page
                  .getByRole('button', { name: 'Skip for now' })
                  .click({ timeout: 5000 })
                  .catch(() => undefined);
                await sleep(3000);
                dead = await breakIt(key, dead, registry);
                t0 = performance.now();
              } else {
                dead = await breakIt(key, dead, registry);
                t0 = performance.now();
                await page.goto(`${siteOrigin}/app/`, { waitUntil: 'commit' }).catch(() => undefined);
              }
              const timeline: { atMs: number; probe: Probe }[] = [];
              for (const at of SAMPLES) {
                const wait = at - (performance.now() - t0);
                if (wait > 0) await sleep(wait);
                timeline.push({ atMs: Math.round(performance.now() - t0), probe: await probe(page) });
                if (SHOT_AT.has(at)) await page.screenshot({ path: join(out, `${label}-t${at / 1000}.png`) });
              }
              // The way out: the bare Settings page (a reload of it, as a bookmark would), then the other computer.
              await page.goto(`${siteOrigin}/settings`).catch(() => undefined);
              await sleep(3000);
              const settings = await probe(page);
              await page.screenshot({ path: join(out, `${label}-settings.png`) });
              let other: Probe | undefined;
              if (living !== undefined) {
                await page.goto(`${siteOrigin}/d/${encodeURIComponent(living.id)}`).catch(() => undefined);
                await sleep(4000);
                other = await probe(page);
                await page.screenshot({ path: join(out, `${label}-other.png`) });
              }
              log({ label, case: entry.key, mode, vp, timeline, settings, other });
              await page.close();
            } catch (error) {
              log({
                label,
                case: entry.key,
                mode,
                vp,
                error: String(error instanceof Error ? error.message : error).split('\n')[0],
              });
            } finally {
              await context?.close().catch(() => undefined);
              for (const computer of [dead, living]) {
                if (computer === undefined) continue;
                computer.shaper.stop();
                await computer.daemon.stop().catch(() => undefined);
              }
            }
          }
        }
      }
    } finally {
      await site.stop();
      await rm(built.work, { recursive: true, force: true });
      writeFileSync(join(out, 'done'), 'done\n');
    }
    expect(true).toBe(true);
  });
});
