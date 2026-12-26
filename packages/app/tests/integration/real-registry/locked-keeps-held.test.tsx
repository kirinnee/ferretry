// This import MUST come first: it captures Bun's WebSocket and WebCrypto before anything replaces the globals.
import { NativeResponse, nativeFetch, nativeSetTimeout } from '../two-release/native-socket.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { heldRead, peekHeld } from '@ferretry/kernel/manifest';
import { type StartedDaemon, startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import type { DaemonRegistry } from '../../../../../scripts/test/two-release/releases.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { HeldStores } from '../../../src/storage/held-store.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';
import { type AppSession, openApp, turnUnlockOffAtTheMachine } from '../two-release/session.ts';

/**
 * A LOCKED DEVICE KEEPS WHAT IT HELD, READ-ONLY (owner ruling !A697: "dont erase -- allow keeping. what is risky are
 * operations (writes), not reads"), against the REAL Gate.
 *
 * A device whose unlock ended is a paired device the machine does not serve: `GET /v1/plugins` is `unlockExempt` and
 * answers it the ordinary list, but every other route (a plugin's own read, the grants read) answers `401 unlock_required`
 * (`admission.ts`). An unlock that never happened and one that ran out are the same admission branch
 * (`unlocked = unlockedUntil > now`), so the device here is paired and has simply never unlocked.
 */

let daemonRegistry: DaemonRegistry;
let surfaces: readonly SurfaceEntry[];
let appVersion: string;
/** The DOM, loaded for THIS file only (the integration tier runs every file in one process; see `two-release.test.tsx`). */
let dom: typeof import('../../support/dom.ts');
/** Registered AFTER a daemon boots: its own `turnWorkOn` is a global `fetch` that happy-dom would hold to a page's mixed-content rule. */
let domOn = false;
const originalResponse = globalThis.Response;

/** The roll-up read the Inbox holds (Agenda's `keep: true` route), spelled as the wire has it: a plugin reaches another only by contract. */
const READ = 'GET /v1/agenda/open';
const HEADERS = { 'x-fy-agenda-channel': '2' } as const;

beforeAll(async () => {
  // The daemon in this process answers through the global `Response`, and `Bun.serve` accepts only Bun's own.
  globalThis.Response = NativeResponse;
  daemonRegistry = await realDaemonRegistry();
  const generated = (await import('../../../src/generated/surfaces.ts')) as unknown as {
    generated: { appVersion: string; surfaces: readonly SurfaceEntry[] };
  };
  surfaces = generated.generated.surfaces;
  appVersion = generated.generated.appVersion;
});

afterAll(async () => {
  globalThis.Response = originalResponse;
  if (domOn) await dom.unregisterDom();
});

/** The owner at the machine turns the confirmation on opening back ON (what a device whose unlock ended meets). */
async function turnUnlockOnAtTheMachine(daemon: StartedDaemon): Promise<void> {
  const token = await daemon.adminToken();
  const response = await nativeFetch(`${daemon.url}/v1/security`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ unlockOnOpen: true }),
  });
  if (!response.ok) throw new Error(`turning unlockOnOpen on answered HTTP ${response.status}`);
}

const settle = async (ms = 400): Promise<void> => await new Promise<void>(resolve => nativeSetTimeout(resolve, ms));

describe('a device whose unlock ended, on a daemon of this commit', () => {
  let daemon: StartedDaemon;
  let backing: MemoryHeldBacking;
  let held: HeldStores;
  let before: AppSession;
  let after: AppSession;

  const clientOf = (session: AppSession) => {
    const client = session.runtime.client(session.daemonId, 'agenda');
    if (client === undefined) throw new Error('no agenda client');
    return client;
  };

  beforeAll(async () => {
    daemon = await startDaemon({ name: 'A', daemon: daemonRegistry } as never, { version: appVersion, workOn: true });
    backing = new MemoryHeldBacking();
    held = new HeldStores(backing, () => Date.now());
    // Unlocked: the page reads the roll-up and the device holds it.
    await turnUnlockOffAtTheMachine(daemon);
    before = await openApp(daemon, { surfaces, appVersion }, { grants: 'full', held });
    await before.ready();
    const read = await heldRead(clientOf(before), READ, { headers: HEADERS });
    expect(read.body).toBeDefined();
    expect(await peekHeld(clientOf(before), READ, { headers: HEADERS })).toBeDefined();
    // The unlock ends; the person reloads the page: the same device, the same browser storage.
    await turnUnlockOnAtTheMachine(daemon);
    after = await openApp(daemon, { surfaces, appVersion }, { grants: 'full', held, continueFrom: before });
    await after.ready();
    await settle();
  }, 90_000);

  afterAll(async () => {
    after?.close();
    before?.close();
    await daemon?.stop();
  });

  test('the machine really is locked to this device: a plugin read is `401 unlock_required`, the plugin list is served', async () => {
    const refused = await heldRead(clientOf(after), READ, { headers: HEADERS }).then(
      () => undefined,
      (failure: { status?: number; code?: string }) => failure,
    );
    expect(refused?.status).toBe(401);
    expect(refused?.code).toBe('unlock_required');
    const connection = after.runtime.connection(after.daemonId);
    if (connection.kind !== 'connected') throw new Error(`the app is ${connection.kind}`);
    expect(connection.client.inventory?.kind).toBe('read');
  });

  test('the held read is still held, and still peeked, after the locked reload', async () => {
    expect(await peekHeld(clientOf(after), READ, { headers: HEADERS })).toBeDefined();
    expect(backing.rowIds().length).toBeGreaterThan(0);
  });

  test('a write is still refused: every act asks for the passkey', async () => {
    const refused = await clientOf(after)
      .call('POST /v1/agenda/clear-agents', { body: {} })
      .then(
        () => undefined,
        (failure: { status?: number; code?: string }) => failure,
      );
    expect(refused?.status).toBe(401);
    expect(refused?.code).toBe('unlock_required');
  });

  test('the plugin is still allowed on the locked page, so its view draws the held copy', () => {
    const connection = after.runtime.connection(after.daemonId);
    if (connection.kind !== 'connected') throw new Error(`the app is ${connection.kind}`);
    expect(connection.client.standing('agenda')).toEqual({ state: 'allowed' });
  });
});

const browser = (): ShellWindow => ({
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
});

/** One open ask, as the machine's ask list answers it (`GET /v1/agenda/asks`: a summary row, the fields the Agenda page draws). */
const ROW = {
  id: 'A1',
  ref: '^A1',
  type: 'choice',
  state: 'open',
  title: 'Rebase the held branch?',
  summary: 'Because it was waiting when the unlock ended.',
  urgency: 1,
  waiting: 'owner',
  about: { kind: 'ferret', ref: 'a-ferret' },
  from: 'a-ferret',
  raisedBy: 'agent',
  at: new Date(Date.UTC(2026, 11, 3, 12, 1)).toISOString(),
};

describe('the Agenda page of a locked device draws what the device held, read-only', () => {
  let daemon: StartedDaemon;
  let held: HeldStores;
  let before: AppSession;
  let after: AppSession;

  beforeAll(async () => {
    daemon = await startDaemon({ name: 'A', daemon: daemonRegistry } as never, { version: appVersion, workOn: true });
    dom = await import('../../support/dom.ts'); // importing it registers the DOM
    dom.registerDom();
    domOn = true;
    globalThis.Response = NativeResponse; // the DOM replaced it, and `Bun.serve` accepts only Bun's own
    held = new HeldStores(new MemoryHeldBacking(), () => Date.now());
    await turnUnlockOffAtTheMachine(daemon);
    before = await openApp(daemon, { surfaces, appVersion }, { grants: 'full', held, passkey: true });
    await before.ready();
    // The ask list the device held while it was unlocked: the real client's own store and routes, the daemon's answer written
    // in by hand (the daemon of a fresh home has no ferret asking anything). The query is the Agenda page's own first read.
    const real = before.runtime.client(before.daemonId, 'agenda');
    if (real === undefined) throw new Error('no agenda client');
    const page = { v: 1, entity: 'ask', rows: [ROW], next: null, version: 1, indexedAt: ROW.at };
    await heldRead(
      {
        call: real.call,
        heldStore: real.heldStore,
        keeps: () => true,
        conditional: (async () => ({ status: 200, etag: '"seed"', body: page })) as typeof real.conditional,
      },
      'GET /v1/agenda/asks',
      {
        query: {
          limit: '25',
          requests: 'none',
          sort: '-urgency',
          state: 'open',
          type: 'task,yesno,permission,choice,review,notice,reply,form,input,agenda',
        },
      },
    );
    await turnUnlockOnAtTheMachine(daemon);
    after = await openApp(
      daemon,
      { surfaces, appVersion },
      { grants: 'full', held, continueFrom: before, passkey: true },
    );
    await after.ready();
  }, 90_000);

  afterAll(async () => {
    after?.close();
    before?.close();
    await daemon?.stop();
  });

  test('the shell says the machine is locked, and the page draws the held ask next to the one Unlock', async () => {
    window.history.replaceState({}, '', `/d/${after.daemonId}/agenda`);
    const view = await dom.mount(
      <App
        runtime={after.runtime}
        themes={new ThemePreferenceStore(after.storage)}
        layouts={new DeviceLayoutStore(after.storage)}
        browser={browser()}
        scroll={new ScrollMemory(null)}
      />,
    );
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !after.runtime.isLocked(after.daemonId))
      await dom.interact(() => new Promise<void>(resolve => nativeSetTimeout(resolve, 20)));
    expect(after.runtime.isLocked(after.daemonId)).toBe(true);
    // The held row is drawn once the page has read the held store: wait for it, not a fixed 1.5 s (a loaded CI runner was still
    // "Reading…" then). A page that never draws it still fails, on the assertions below.
    while (Date.now() < deadline && view.container.querySelector('[data-ask][data-held]') === null)
      await dom.interact(() => new Promise<void>(resolve => nativeSetTimeout(resolve, 20)));
    // Opened from a link, the Agenda lies over the machine's Home, and the open setup steps there hold its banners: only once they
    // stand is "the unlock line is there" an answer, else the row is green by the order two reads came back in.
    while (Date.now() < deadline && view.container.querySelector('[data-first-run-stepper="open"]') === null)
      await dom.interact(() => new Promise<void>(resolve => nativeSetTimeout(resolve, 20)));
    expect(view.container.querySelector('[data-first-run-stepper="open"]')).not.toBeNull();
    const text = view.container.textContent ?? '';
    expect(text).toContain('Rebase the held branch?');
    // Read-only: the held row carries no control of any kind, and the machine's one Unlock stands beside it.
    const row = view.container.querySelector('[data-ask][data-held]');
    // The held row itself says what is asked (a calm row: its title and one quiet line, never the summary, which its page shows).
    expect(row?.textContent).toContain('Rebase the held branch?');
    // A held row is one open-the-ask button and nothing that answers: no input, no field, no link.
    expect(row?.querySelectorAll('button')).toHaveLength(1);
    expect(row?.querySelector('input, textarea, a')).toBeNull();
    expect(view.container.querySelector('[data-asks-held]')).not.toBeNull();
    expect(text).toContain('This machine is locked');
    // The bar's own button: the setup step under the overlay says "Unlock" too, and nobody can press it there.
    expect(view.container.querySelector('[data-passkey-bar="unlock"] [data-passkey-bar-press]')?.textContent).toBe(
      'Unlock',
    );
    // A held ask is not "nothing needs you".
    expect(text).not.toContain('Nothing needs you');
    await view.unmount();
  });
});
