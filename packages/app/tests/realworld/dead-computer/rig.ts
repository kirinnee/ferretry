/**
 * THE RIG BOTH DEAD-COMPUTER FILES STAND ON (card F14225): real daemons behind their own loopback ports, pairing a real Chromium
 * by the real link, and the ways a computer dies. `walk.realworld.test.ts` MEASURES with it; `ways.realworld.test.ts` ASSERTS with it.
 * Names are invented; loopback only.
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { type StartedDaemon, startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import type { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { CLEAN, type Shaper, startShaper } from '../../../../../scripts/test/shaper/index.ts';
import { pageSettled } from '../../support/browser/index.ts';

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export interface Computer {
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
export const SAMPLES = [500, 1000, 2000, 4000, 8000, 14000, 20000];
export const SHOT_AT = new Set([2000, 20000]);

export const VIEWPORTS = {
  '390': { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '1280': { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
} as const;

export type Vp = keyof typeof VIEWPORTS;
export type Mode = 'fresh' | 'open';

export interface Probe {
  readonly path: string;
  readonly text: string;
  readonly acts: readonly string[];
  readonly waiting: boolean;
}

/** What is on the page now: its path, its words, and everything a person could press, with where a link goes. */
export const probe = (page: Page): Promise<Probe> =>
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

export const boot = async (opts: {
  readonly name: string;
  readonly version: string;
  readonly registry: Awaited<ReturnType<typeof realDaemonRegistry>>;
  readonly port?: number;
  /** `false`: the home is left as a start MAKES it (a new home is given `work: on` itself); the default turns it on the owner's way too. */
  readonly workOn?: false;
}): Promise<Computer> => {
  const daemon = await startDaemon({ name: 'A', daemon: opts.registry } as never, {
    version: opts.version,
    workOn: opts.workOn !== false,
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

export const pair = async (siteOrigin: string, page: Page, computer: Computer, out: string): Promise<void> => {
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
    if (response.status() >= 400) trail.push(`${response.status()}: ${new URL(response.url()).pathname.slice(0, 60)}`);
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
    await page.screenshot({ path: join(out, `pair-failed-${computer.name}-${Date.now()}.png`) }).catch(() => undefined);
    throw new Error(
      `pairing ${computer.name} failed at "${step}": ${String(error instanceof Error ? error.message : error).split('\n')[0]} | page: ${words} | ${trail.slice(0, 10).join(' / ')}`,
    );
  }
};

/** How each way of dying is done to a computer. The shaper stays in front of a stopped daemon only where the address would still answer. */
export const breakIt = async (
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
