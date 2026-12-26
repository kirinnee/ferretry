// This import MUST come first: it captures Bun's WebSocket and WebCrypto before anything replaces the globals.
import { NativeResponse, nativeSetTimeout } from '../two-release/native-socket.ts';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { type ApiRequest, type ApiResponse, HOSTED_APP_ORIGIN } from '@ferretry/kernel/contract';
import { type StartedDaemon, startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import type { DaemonTransport } from '../../../src/client/transport.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { type AppSession, openApp } from '../two-release/session.ts';

/**
 * "UPDATE NOW" ON A LOCKED BROWSER, in front of a computer whose build is older than the app (the owner, 2026-12-26: "the update process is
 * still pretty broken"). The daemon and its Gate are the real ones, and this device is paired and never unlocked, which is the same branch
 * of the Gate as an unlock that ran out. Only the door's answer "there is a newer version and a press takes it" is written in, because a
 * source run follows no preview.
 *
 * The Gate of this build lets the press in while locked. An OLDER computer's Gate asked for the unlock there, so for it the press is sent
 * to a neighbour that still asks: the refusal is the real Gate's.
 */
let daemon: StartedDaemon;
let session: AppSession;
let dom: typeof import('../../support/dom.ts');
const originalResponse = globalThis.Response;
const PRESS = '/v1/update-door';
let older = true;
let pressed = 0;
const DOOR = { door: 1, can: 'press', way: 'installer', behind: true, running: false, last: null };

const browser = (): ShellWindow => ({
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
});

beforeAll(async () => {
  globalThis.Response = NativeResponse;
  const { generated } = (await import('../../../src/generated/surfaces.ts')) as unknown as {
    generated: { appVersion: string; surfaces: readonly SurfaceEntry[] };
  };
  daemon = await startDaemon({ name: 'A', daemon: await realDaemonRegistry() } as never, {
    version: generated.appVersion,
    buildTime: 1,
  });
  dom = await import('../../support/dom.ts');
  dom.registerDom();
  globalThis.Response = NativeResponse; // the DOM replaced it, and `Bun.serve` accepts only Bun's own
  // The app of a later build: a core piece has another contract, so every ordinary route is closed to it.
  const surfaces = generated.surfaces.map(entry => (entry.id === 'kernel' ? { ...entry, contract: 'later' } : entry));
  session = await openApp(
    daemon,
    { surfaces, appVersion: generated.appVersion },
    { grants: 'full', passkey: true, origin: HOSTED_APP_ORIGIN, appBuild: 2 },
  );
  await session.ready({ daemonVersion: true });
  const link = session.recording();
  const send = link.request;
  link.request = (async request => {
    const press = request.method === 'POST' && request.path === PRESS;
    if (press) pressed += 1;
    const answer = await send(press && older ? { ...request, path: '/v1/daemon/update' } : request);
    return request.method === 'GET' && request.path === PRESS ? { ...answer, status: 200, body: DOOR } : answer;
  }) as DaemonTransport['request'];
}, 90_000);

afterAll(async () => {
  session?.close();
  await daemon?.stop();
  globalThis.Response = originalResponse;
  await dom?.unregisterDom();
});

const pause = async (): Promise<void> =>
  await dom.interact(() => new Promise<void>(resolve => nativeSetTimeout(resolve, 20)));
async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`waited for ${what}; the page says: ${document.body.textContent}`);
    await pause();
  }
}

let view: Awaited<ReturnType<typeof dom.mount>>;
afterEach(async () => await view?.unmount());

/** The page of the older computer, opened by a person who has unlocked nothing. */
async function openPage(): Promise<void> {
  window.history.replaceState({}, '', `/d/${session.daemonId}`);
  view = await dom.mount(
    <App
      runtime={session.runtime}
      themes={new ThemePreferenceStore(session.storage)}
      layouts={new DeviceLayoutStore(session.storage)}
      browser={browser()}
      scroll={new ScrollMemory(null)}
    />,
  );
  await until(() => button() !== undefined, 'the button');
}
const button = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('button')].find(item => item.textContent === 'Update now');
const dialog = (): Element | null => document.querySelector('[data-step-up-dialog]');
/** The commands that stand open on the page. */
const commands = (): string[] =>
  [...document.querySelectorAll('[data-stop-command]')]
    .filter(item => item.closest('details') === null)
    .map(item => item.textContent ?? '');
const cancel = (): HTMLButtonElement | undefined =>
  [...(dialog()?.querySelectorAll('button') ?? [])].find(item => item.textContent === 'Cancel');

describe('a locked browser in front of an older computer', () => {
  test('one press opens the unlock by itself, and a cancelled one ends the press: the sentence, and the button again', async () => {
    await openPage();
    expect(commands()).toEqual([]);
    const before = pressed;
    await dom.interact(() => button()?.click());
    await until(() => dialog() !== null, 'the unlock');
    expect(dialog()?.textContent).toContain('Unlock');
    await dom.interact(() => cancel()?.click());
    await until(() => button() !== undefined, 'the button again');
    expect(document.body.textContent).toContain('You did not confirm that it is you, so nothing was changed.');
    expect(pressed - before).toBe(1);
  });

  test('a browser that never made a passkey is told what to do on the computer, in the unlock and after it', async () => {
    await openPage();
    await dom.interact(() => button()?.click());
    await until(() => dialog() !== null, 'the unlock');
    await dom.interact(() => dialog()?.querySelector<HTMLButtonElement>('[data-step-up-confirm]')?.click());
    await until(() => dialog()?.querySelector('[data-step-up-failure]') !== null, 'the reason');
    expect(dialog()?.querySelector('[data-step-up-failure]')?.textContent).toBe(
      'This browser has no passkey for this computer, and can get one only when both have the same version. Run fy update in a terminal on the computer, then reload this page.',
    );
    await dom.interact(() => cancel()?.click());
    await until(() => button() !== undefined, 'the button again');
    expect(document.body.textContent).toContain('On the computer itself, fy update does the same.');
    // The command stands open on the page, with its copy button, not only under "It did not work".
    expect(commands()).toEqual(['fy update']);
  });
});

describe('a locked browser in front of a computer of this build', () => {
  test('the press asks for nothing: no window opens, and the computer itself answers it', async () => {
    older = false;
    await openPage();
    const before = pressed;
    await dom.interact(() => button()?.click());
    // A source run cannot update itself, and says so: the press got past the Gate, with no passkey.
    await until(() => document.body.textContent?.includes('The update did not start: ') === true, 'the answer');
    expect([dialog(), pressed - before]).toEqual([null, 1]);
  });
});

test('at the real daemon only the owner at the computer gets past the door without being a device: not a connector, not the admin token by relay', async () => {
  const token = await daemon.adminToken();
  const dispatcher = daemon.host.dispatcher as { dispatch(request: ApiRequest): Promise<ApiResponse> };
  const press = async (arrival: object, bearer?: string): Promise<readonly [number, unknown]> => {
    const answer = await dispatcher.dispatch({
      method: 'POST',
      path: PRESS,
      query: new Map(),
      headers: new Map(bearer === undefined ? [] : [['authorization', `Bearer ${bearer}`]]),
      arrival,
      signal: new AbortController().signal,
      text: async () => '{}',
    } as unknown as ApiRequest);
    return [answer.status, (JSON.parse(String(answer.body)) as { code?: unknown }).code];
  };
  expect({
    connector: await press({ kind: 'delegated', by: 'connector', grant: 'cg_abcdefghij' }),
    'admin by relay': await press({ kind: 'carried', carrier: 'relay' }, token),
    // Past the door: a source run has no build to update.
    'admin on the host': await press({ kind: 'local', privileged: false }, token),
  }).toEqual({
    // The kernel hands a connector a short list of routes, and this is none of them; the door itself refuses it as well (`preview.test.ts`).
    connector: [500, 'delegate_refused'],
    'admin by relay': [403, 'forbidden'],
    'admin on the host': [503, 'update_host_unavailable'],
  });
});
