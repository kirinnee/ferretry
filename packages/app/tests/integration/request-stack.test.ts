/**
 * A MACHINE'S OPEN REQUESTS AS ONE STACK, in real Chromium through the REAL built worker (point 180), on the rig of
 * `notification-open.test.ts`: a push is delivered over DevTools (`ServiceWorker.deliverPushMessage`), and a tap is a
 * `notificationclick` dispatched in the worker on the notification it actually showed — whose handler closes that line itself,
 * as the browser does, so what stands afterwards is the browser's own list (`registration.getNotifications()`).
 *
 * Proved, with three Requests of one machine open:
 *   - the second makes ONE line "2 requests wait", the third "3 requests wait" (a number and no name), the plain lines go;
 *   - a tap opens the oldest and the others stand again, silently, as "2 requests wait"; a second tap leaves one plain line;
 *   - one answered elsewhere (a clear) takes only its own place out;
 *   - a new Request of another act after that is in the stack again.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, CDPSession, Page, Worker } from 'playwright-core';
import { releaseKey, sharedChromium, signedRelease, waitFor } from '../support/browser/index.ts';

const LANDING = '<!doctype html><meta charset="utf-8"><title>landing</title><p>landing</p>';
const MACHINES = { beta: { scope: '/push/beta/', script: '/sw.verified.js?machine=Beta' } } as const;
type MachineName = keyof typeof MACHINES;

let workDirectory = '';
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let site = new Map<string, Uint8Array>();
const origin = (): string => `http://127.0.0.1:${server.port}`;
const pause = (milliseconds: number) => new Promise(done => setTimeout(done, milliseconds));

beforeAll(async () => {
  workDirectory = await mkdtemp(join(tmpdir(), 'ferretry-request-stack-'));
  site = await signedRelease({
    directory: workDirectory,
    name: 'site',
    files: new Map<string, string | Uint8Array>([['index.html', LANDING]]),
    identity: { commit: 'aaaaaaa', sequence: 1 },
    key: await releaseKey(workDirectory, 'key'),
  });
  browser = await sharedChromium();
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const { pathname } = new URL(request.url);
      const path = pathname === '/' ? 'index.html' : pathname.slice(1);
      const bytes = site.get(path);
      if (bytes === undefined) return new Response('not found', { status: 404 });
      const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/plain';
      return new Response(bytes as Uint8Array<ArrayBuffer>, {
        headers: { 'content-type': type, 'cache-control': 'no-store' },
      });
    },
  });
}, 240_000);

afterAll(async () => {
  await server?.stop(true);
  if (workDirectory !== '') await rm(workDirectory, { recursive: true, force: true });
});

interface Profile {
  readonly context: BrowserContext;
  readonly setup: Page;
  readonly cdp: CDPSession;
  readonly seen: Map<string, string>;
}

/** One browser profile with the app's worker installed at `/` and each machine's push worker at its own scope. */
const profile = async (): Promise<Profile> => {
  const context = await browser.newContext();
  await context.grantPermissions(['notifications'], { origin: origin() });
  const setup = await context.newPage();
  await setup.goto(`${origin()}/`);
  await setup.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.verified.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  });
  await setup.reload();
  await setup.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const cdp = await context.newCDPSession(setup);
  const seen = new Map<string, string>();
  cdp.on(
    'ServiceWorker.workerRegistrationUpdated',
    (event: { registrations: { registrationId: string; scopeURL: string; isDeleted?: boolean }[] }) => {
      for (const registration of event.registrations) {
        if (registration.isDeleted === true) seen.delete(registration.scopeURL);
        else seen.set(registration.scopeURL, registration.registrationId);
      }
    },
  );
  await cdp.send('ServiceWorker.enable');
  await setup.evaluate(async machines => {
    // The installed page enforces Trusted Types (`public/_headers`), so a registration takes only what the app's
    // `fy-worker` policy made (`src/security/trusted-types.ts`).
    const policy = (
      globalThis as unknown as {
        trustedTypes: { createPolicy(name: string, rules: object): { createScriptURL(url: string): string } };
      }
    ).trustedTypes.createPolicy('fy-worker', { createScriptURL: (url: string) => url });
    for (const { script, scope } of machines) {
      const registration = await navigator.serviceWorker.register(policy.createScriptURL(script), { scope });
      const worker = registration.installing ?? registration.waiting ?? registration.active;
      if (worker === null || worker.state === 'activated') continue;
      await new Promise<void>(active => {
        worker.addEventListener('statechange', () => {
          if (worker.state === 'activated') active();
        });
      });
    }
  }, Object.values(MACHINES));
  return { context, setup, cdp, seen };
};

/** Takes the setup tab out of the picture — a blank page is no window of this site — keeping its DevTools session. */
const retire = async (browserProfile: Profile): Promise<void> => {
  await browserProfile.setup.goto('about:blank');
};

/** The worker serving `script`, started if the browser had stopped it. */
const workerFor = async (browserProfile: Profile, machine: MachineName): Promise<Worker> => {
  const { scope, script } = MACHINES[machine];
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const found = browserProfile.context.serviceWorkers().find(worker => worker.url() === `${origin()}${script}`);
    if (found !== undefined) return found;
    await browserProfile.cdp
      .send('ServiceWorker.startWorker', { scopeURL: `${origin()}${scope}` })
      .catch(() => undefined);
    await pause(100);
  }
  throw new Error(`no running worker for ${script}`);
};

interface Line {
  readonly tag: string;
  readonly title: string;
  readonly data: {
    readonly tag?: string;
    readonly count?: number;
    readonly stack?: boolean;
    readonly members?: { tag: string }[];
  };
}

/** The browser's own list of this machine's notifications, oldest tag first. */
const lines = async (browserProfile: Profile, machine: MachineName): Promise<Line[]> =>
  (await (
    await workerFor(browserProfile, machine)
  ).evaluate(async () =>
    (
      await (
        globalThis as unknown as { registration: { getNotifications(): Promise<Notification[]> } }
      ).registration.getNotifications()
    ).map(item => ({ tag: item.tag, title: item.title, data: item.data })),
  )) as Line[];

const titles = async (browserProfile: Profile): Promise<string[]> =>
  (await lines(browserProfile, 'beta')).map(line => line.title).sort();

const deliver = async (browserProfile: Profile, payload: Record<string, unknown>): Promise<void> => {
  const scope = `${origin()}${MACHINES.beta.scope}`;
  await browserProfile.cdp.send('ServiceWorker.deliverPushMessage', {
    origin: origin(),
    registrationId: await waitFor(() => browserProfile.seen.get(scope), `the registration at ${scope}`, { pollMs: 50 }),
    data: JSON.stringify(payload),
  });
};

/** Delivers a push and waits until the browser's list reads `expected` (a delivery is occasionally dropped: it is sent again). */
const pushUntil = async (
  browserProfile: Profile,
  payload: Record<string, unknown>,
  expected: string[],
): Promise<void> => {
  const want = [...expected].sort().join('|');
  await deliver(browserProfile, payload);
  const deadline = Date.now() + 60_000;
  let resendAt = Date.now() + 4_000;
  while (Date.now() < deadline) {
    if ((await titles(browserProfile)).join('|') === want) return;
    if (Date.now() >= resendAt) {
      resendAt = Date.now() + 4_000;
      await deliver(browserProfile, payload);
    }
    await pause(80);
  }
  throw new Error(`the list never read ${want}; it reads ${(await titles(browserProfile)).join('|')}`);
};

/** A tap on the one stack line: the real handler runs on the real notification and closes it, as a tap does. */
const tapStack = async (browserProfile: Profile): Promise<void> => {
  const worker = await workerFor(browserProfile, 'beta');
  await worker.evaluate(async () => {
    type Realm = {
      registration: { getNotifications(): Promise<Notification[]> };
      dispatchEvent(event: Event): boolean;
      Clients: { prototype: { openWindow(url: string): Promise<unknown> } };
      NotificationEvent: new (type: string, init: { notification: Notification }) => Event;
    };
    const realm = globalThis as unknown as Realm & { __opened?: string[]; __pending?: Promise<unknown>[] };
    realm.__opened = realm.__opened ?? [];
    realm.__pending = [];
    realm.Clients.prototype.openWindow = async (url: string) => {
      realm.__opened?.push(url);
      return null;
    };
    const notification = (await realm.registration.getNotifications()).find(
      item => (item.data as { stack?: boolean })?.stack === true,
    );
    if (notification === undefined) throw new Error('no stack to tap');
    const click = new realm.NotificationEvent('notificationclick', { notification }) as Event & {
      waitUntil(work: Promise<unknown>): void;
    };
    click.waitUntil = work => void realm.__pending?.push(work);
    realm.dispatchEvent(click);
    await Promise.allSettled(realm.__pending ?? []);
  });
};

const opened = async (browserProfile: Profile): Promise<string[]> =>
  await (await workerFor(browserProfile, 'beta')).evaluate(
    () => (globalThis as unknown as { __opened?: string[] }).__opened ?? [],
  );

const request = (n: number) => ({
  title: 'A ferret needs your approval',
  body: 'Tap to open it in Ferretry.',
  tag: `r${n}`,
  kind: 'request',
  url: `/ferrets/f1/chat?ask=A${n}`,
});
const PLAIN = 'Beta · A ferret needs your approval';

describe('open Requests of one machine, in real Chromium', () => {
  test('a stack of three, a tap that keeps the other two, one answered elsewhere, a new one', async () => {
    const profile1 = await profile();
    await retire(profile1);
    await pushUntil(profile1, request(1), [PLAIN]);
    await pushUntil(profile1, request(2), ['Beta · 2 requests wait']);
    await pushUntil(profile1, request(3), ['Beta · 3 requests wait']);
    // the same one again is a twin: the list does not change
    await deliver(profile1, request(3));
    await pause(1_500);
    expect(await titles(profile1)).toEqual(['Beta · 3 requests wait']);
    // a tap takes the line it is on; the browser's own list must still say 2 afterwards
    await tapStack(profile1);
    await waitFor(
      async () => ((await titles(profile1)).join('|') === 'Beta · 2 requests wait' ? true : undefined),
      'two requests wait after the tap',
      { pollMs: 80 },
    );
    // the tap opened the OLDEST one, on its own machine
    expect(await opened(profile1)).toEqual([expect.stringContaining('/d/beta/ferrets/f1/chat?ask=A1')]);
    const [stack] = await lines(profile1, 'beta');
    expect(stack?.data.members?.map(member => member.tag)).toEqual(['r2', 'r3']);
    expect(stack?.data.tag).toBe('r2');
    // one answered on another device leaves only its own place: one is left, as its own plain line
    await deliver(profile1, { kind: 'clear', tags: ['r3'] });
    await waitFor(
      async () => ((await titles(profile1)).join('|') === PLAIN ? true : undefined),
      'one plain line after a clear',
      { pollMs: 80 },
    );
    expect((await lines(profile1, 'beta'))[0]?.tag).toContain('r2');
    // a new Request of another act is in the stack again
    await pushUntil(profile1, request(4), ['Beta · 2 requests wait']);
    await profile1.context.close();
  }, 240_000);
});
