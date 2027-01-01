import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { type NeedsAnswer, useNeeds } from '@ferretry/app';
import {
  deviceViewHarness,
  ensureDom,
  forgetInstallAnswer,
  interact,
  mount,
  noteClientDaemon,
} from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonUpdateViewSchema, planUpdate, UpdateAvailable } from '../../../contract/index.ts';
import { createUpdatesHomeStore, updatesHomeStore } from '../../../app/lib/home-read.ts';
import { updatesFact, updatesNeed } from '../../../app/lib/home-words.ts';
import { createFootPanel, createNeedsPanel } from '../../../app/views/updates-home.tsx';

ensureDom();
const LATEST = { version: '5.0.1', url: 'https://github.com/kirinnee/ferretry/releases/tag/v5.0.1' };
const profile = { kind: 'nix-profile', element: 'ferretry' } as const;
const view = (overrides: Record<string, unknown> = {}) =>
  DaemonUpdateViewSchema.parse({
    current: '5.0.0',
    method: profile,
    plan: planUpdate(profile, { product: 'ferretry', clientName: 'fy' }),
    check: { state: 'ok', checkedAt: '2026-10-18T09:00:00.000Z', latest: LATEST },
    available: true,
    midTurn: 0,
    autoInstall: false,
    job: null,
    ...overrides,
  });
const current = () =>
  view({
    available: false,
    check: { state: 'ok', checkedAt: '2026-10-18T09:00:00.000Z', latest: { ...LATEST, version: '5.0.0' } },
  });

describe('the words', () => {
  test('a computer that is behind has a line, and its version at the foot', () => {
    expect(updatesNeed(view())).toMatchObject({ title: 'Update to 5.0.1 is ready' });
    expect(updatesFact(view())).toEqual({ tone: 'warn', words: 'Ferretry 5.0.0, update ready' });
  });
  test('a preview: behind is a line, and what nobody could see is not called up to date', () => {
    const preview = (previewBehind: boolean | null) =>
      view({ check: { state: 'never' }, available: false, previewBehind });
    expect(updatesNeed(preview(true))?.title).toBe('A newer version is there');
    expect(updatesFact(preview(true))).toEqual({ tone: 'warn', words: 'Ferretry 5.0.0, update ready' });
    expect(updatesNeed(preview(false))).toBeUndefined();
    expect(updatesFact(preview(false)).words).toBe('Ferretry 5.0.0, up to date');
    expect(updatesFact(preview(null)).words).toBe('Ferretry 5.0.0, not checked for updates yet');
  });
  test('a preview says which one runs and which one waits, by number and time', () => {
    const preview = (previewBehind: boolean) => view({ check: { state: 'never' }, available: false, previewBehind });
    const builds = { runs: { number: '69.12' }, newest: { number: '69.13', at: '2027-01-01T00:00:00.000Z' } };
    expect(updatesNeed(preview(true), builds)?.title).toBe('A newer version is there: 69.13');
    expect(updatesNeed(preview(true), builds)?.why).toMatch(/^Made .+\. One press puts it in\./u);
    expect(updatesFact(preview(true), builds).words).toBe('Ferretry 69.12, update ready');
    expect(updatesFact(preview(false), builds).words).toBe('Ferretry 69.12, up to date');
    // A release goes by its own number, whatever a door says.
    expect(updatesFact(current(), builds).words).toBe('Ferretry 5.0.0, up to date');
  });
  test('says what is happening while an update runs', () => {
    const need = updatesNeed(
      view({ job: { state: 'running', target: '5.0.1', startedAt: '2026-10-18T09:00:00.000Z' } }),
    );
    expect(need?.why).toBe('Updating to 5.0.1.');
  });
  test('says nothing when current, never checked, or the check failed with nothing known', () => {
    expect(updatesNeed(current())).toBeUndefined();
    expect(updatesNeed(view({ available: true, check: { state: 'never' } }))).toBeUndefined();
    expect(updatesFact(current())).toEqual({ tone: 'ok', words: 'Ferretry 5.0.0, up to date' });
    expect(updatesFact(view({ available: false, check: { state: 'never' } }))).toEqual({
      tone: 'ok',
      words: 'Ferretry 5.0.0, not checked for updates yet',
    });
    expect(
      updatesFact(
        view({
          available: false,
          check: { state: 'failed', checkedAt: '2026-10-18T09:00:00.000Z', reason: 'offline' },
        }),
      ),
    ).toEqual({ tone: 'warn', words: 'Ferretry 5.0.0, could not check for updates' });
  });
});

describe('no release yet', () => {
  test('the quiet fact says no 5.x release yet, in the ok tone, not "could not check"', () => {
    const none = view({
      available: false,
      check: {
        state: 'failed',
        checkedAt: '2026-10-18T09:00:00.000Z',
        reason: 'No 5.x release found yet. This looks like a test build.',
      },
    });
    expect(updatesFact(none)).toEqual({ tone: 'ok', words: 'Ferretry 5.0.0, no 5.x release yet' });
    expect(updatesNeed(none)).toBeUndefined();
  });
});

const clientOf = (answer: () => unknown) => {
  const calls: string[] = [];
  const listeners = new Set<() => void>();
  const client = {
    calls,
    emit: () => {
      for (const listener of listeners) listener();
    },
    call: async (route: string) => {
      calls.push(route);
      return answer();
    },
    subscribe: (event: { name: string }, listener: () => void) => {
      if (event.name === UpdateAvailable.name) listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return client as unknown as PluginClient & typeof client;
};
const settle = async (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 10)));

describe('the shared read', () => {
  test('reads once for two readers, again on an event, and stops with the last', async () => {
    const client = clientOf(() => view());
    const store = createUpdatesHomeStore(client);
    const first = store.subscribe(() => undefined);
    const second = store.subscribe(() => undefined);
    expect(store.snapshot()).toEqual({ kind: 'reading' });
    await settle();
    expect(client.calls).toHaveLength(1);
    client.emit();
    await settle();
    expect(client.calls).toHaveLength(2);
    first();
    second();
    client.emit();
    await settle();
    expect(client.calls).toHaveLength(2);
  });
  test('on the preview the numbers come from the door, a moment later, and a door that fails takes nothing away', async () => {
    let doors = true;
    const base = clientOf(() => undefined);
    const client = {
      ...base,
      call: async (route: string) => {
        if (route === 'GET /v1/daemon/update') return view({ available: false, previewBehind: false });
        if (!doors) throw new Error('down');
        return {
          door: 1,
          can: 'press',
          way: 'installer',
          behind: false,
          running: false,
          last: null,
          runs: { number: '69.12', at: '2027-01-01T00:00:00.000Z' },
          newest: 'unreadable',
        };
      },
    } as unknown as PluginClient & typeof base;
    const named = createUpdatesHomeStore(client);
    named.subscribe(() => undefined);
    await settle();
    const held = named.snapshot();
    expect(held.kind === 'ok' ? held.builds?.runs?.number : held.kind).toBe('69.12');
    doors = false;
    // Read again: the number stands until the door has failed, and then goes.
    const seen: unknown[] = [];
    named.subscribe(() => {
      const now = named.snapshot();
      seen.push(now.kind === 'ok' ? (now.builds?.runs?.number ?? 'no number') : now.kind);
    });
    client.emit();
    await settle();
    expect(seen).toEqual(['69.12', 'no number']);
    const silent = createUpdatesHomeStore(client);
    silent.subscribe(() => undefined);
    await settle();
    expect(silent.snapshot()).toMatchObject({ kind: 'ok' });
    expect(silent.snapshot()).not.toHaveProperty('builds');
  });
  test('an answer that is another one than before names no version until the door has answered it', async () => {
    let behind: boolean | null = true;
    let answer = Promise.resolve();
    const base = clientOf(() => undefined);
    const client = {
      ...base,
      call: async (route: string) => {
        if (route === 'GET /v1/daemon/update')
          return view({ check: { state: 'never' }, available: false, previewBehind: behind });
        await answer;
        const number = behind === true ? '69.12' : '69.13';
        return {
          door: 1,
          can: 'press',
          way: 'installer',
          behind,
          running: false,
          last: null,
          runs: { number, at: '2027-01-01T00:00:00.000Z' },
        };
      },
    } as unknown as PluginClient & typeof base;
    const store = createUpdatesHomeStore(client);
    store.subscribe(() => undefined);
    const number = () => {
      const now = store.snapshot();
      return now.kind === 'ok' ? (now.builds?.runs?.number ?? 'no number') : now.kind;
    };
    await settle();
    expect(number()).toBe('69.12');
    // The update is in, and the new program asks GitHub before its door answers.
    behind = null;
    let said = (): void => undefined;
    answer = new Promise(resolve => {
      said = resolve;
    });
    client.emit();
    await settle();
    expect(number()).toBe('no number');
    said();
    await settle();
    expect(number()).toBe('69.13');
  });
  test('is failed when the first read fails, and keeps a good read when a later one fails', async () => {
    let fail = true;
    const client = clientOf(() => {
      if (fail) throw new Error('down');
      return view();
    });
    const store = createUpdatesHomeStore(client);
    store.subscribe(() => undefined);
    await settle();
    expect(store.snapshot()).toEqual({ kind: 'failed' });
    fail = false;
    client.emit();
    await settle();
    expect(store.snapshot().kind).toBe('ok');
    fail = true;
    client.emit();
    await settle();
    expect(store.snapshot().kind).toBe('ok');
  });
  test('is one store per client', () => {
    const client = clientOf(() => view());
    expect(updatesHomeStore(client)).toBe(updatesHomeStore(client));
  });
});

function Count() {
  const { count, reading, failed } = useNeedsTotal();
  return <p data-count>{`${reading ? 'reading' : String(count)}|${failed.join(',')}`}</p>;
}

describe('the places', () => {
  const draw = async (client: PluginClient) => {
    const Needs = createNeedsPanel(client);
    const Foot = createFootPanel(client);
    return await mount(
      <NeedsBoard>
        <Count />
        <Needs />
        <Foot />
      </NeedsBoard>,
    );
  };
  const text = (v: Awaited<ReturnType<typeof mount>>): string =>
    v.container.querySelector('[data-count]')?.textContent ?? '';

  test('reading: no number yet', async () => {
    const v = await draw(clientOf(() => new Promise(() => undefined)));
    expect(text(v)).toBe('reading|');
    await v.unmount();
  });
  test('nothing: no line, "up to date" at the foot, one read', async () => {
    const client = clientOf(() => current());
    const v = await draw(client);
    await settle();
    expect(text(v)).toBe('0|');
    expect(v.container.querySelector('.fy-need')).toBeNull();
    expect(v.container.querySelector('.fy-quiet')?.textContent).toBe('Ferretry 5.0.0, up to date');
    expect(client.calls).toHaveLength(1);
    await v.unmount();
  });
  test('some: one line with a Look button, counted', async () => {
    const v = await draw(clientOf(() => view()));
    await settle();
    expect(text(v)).toBe('1|');
    expect(v.container.querySelector('.fy-need')?.textContent).toContain('Update to 5.0.1 is ready');
    expect(v.container.querySelector('.fy-need button')?.textContent).toBe('Look');
    await v.unmount();
  });
  test('failed: says what could not be checked, no foot fact', async () => {
    const v = await draw(
      clientOf(() => {
        throw new Error('down');
      }),
    );
    await settle();
    expect(text(v)).toBe('0|updates');
    expect(v.container.querySelector('.fy-quiet')).toBeNull();
    await v.unmount();
  });
});

/** Another place of "Needs you", saying what it says. */
function Says({ id, answer }: { readonly id: string; readonly answer: NeedsAnswer }) {
  useNeeds(id, answer);
  return null;
}

describe('the install line, only when nothing else waits', () => {
  const KEY = 'fy-install-dismissed-v1';
  const widthOf = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  const setWidth = (width: number): void => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  };
  const held = (
    platform: 'browser' | 'ios' | 'installed',
    canPrompt: boolean,
    outcome: 'accepted' | 'dismissed' = 'accepted',
  ) => {
    const calls = { prompted: 0 };
    const state = { platform, canPrompt };
    return {
      calls,
      holder: {
        subscribe: () => () => {},
        snapshot: () => state,
        prompt: async () => {
          calls.prompted += 1;
          return outcome;
        },
      },
    };
  };
  afterEach(() => {
    if (widthOf !== undefined) Object.defineProperty(window, 'innerWidth', widthOf);
    globalThis.localStorage?.removeItem(KEY);
    forgetInstallAnswer();
  });

  /** A computer's first page: this plugin's panels on a device with these paired computers and this browser. */
  const page = async (
    install: ReturnType<typeof held>['holder'],
    options: {
      readonly daemon: string;
      readonly update?: boolean;
      readonly read?: () => unknown;
      /** The other places of "Needs you", as they said it. */
      readonly others?: Readonly<Record<string, NeedsAnswer>>;
      /** Places the page waits for that have not spoken. */
      readonly expected?: ReadonlyMap<string, NeedsAnswer>;
    } = {
      daemon: 'fy_daemon_a',
    },
  ) => {
    const { Harness, setPaired } = deviceViewHarness({ plugin: 'updates', fragments: [], install });
    setPaired(['fy_daemon_a', 'fy_daemon_b']);
    const client = clientOf(options.read ?? (() => (options.update === true ? view() : current())));
    noteClientDaemon(client, options.daemon);
    const Needs = createNeedsPanel(client);
    return await mount(
      <Harness>
        <NeedsBoard {...(options.expected === undefined ? {} : { expected: options.expected })}>
          <Count />
          {Object.entries(options.others ?? {}).map(([id, answer]) => (
            <Says key={id} id={id} answer={answer} />
          ))}
          <Needs />
        </NeedsBoard>
      </Harness>,
    );
  };
  const lines = (v: Awaited<ReturnType<typeof mount>>): string[] =>
    [...v.container.querySelectorAll('.fy-need')].map(line => line.querySelector('.fy-need__title')?.textContent ?? '');
  const total = (v: Awaited<ReturnType<typeof mount>>): string =>
    v.container.querySelector('[data-count]')?.textContent ?? '';
  const press = async (v: Awaited<ReturnType<typeof mount>>, attribute: string): Promise<void> => {
    await interact(() => (v.container.querySelector(`button[${attribute}]`) as HTMLElement).click());
    await settle();
  };

  test('a phone that is set up already: one quiet line with Install and Not now, counted, on the first computer', async () => {
    setWidth(390);
    const v = await page(held('browser', true).holder);
    await settle();
    expect(lines(v)).toEqual(['Install Ferretry as an app']);
    expect(v.container.querySelector('.fy-need')?.getAttribute('data-tone')).toBe('quiet');
    expect([...v.container.querySelectorAll('.fy-need button')].map(b => b.textContent)).toEqual([
      'Install',
      'Not now',
    ]);
    expect(total(v)).toBe('1|');
    await v.unmount();
  });

  test('an update line standing: no install line, the update is the one thing', async () => {
    setWidth(390);
    const v = await page(held('browser', true).holder, { daemon: 'fy_daemon_a', update: true });
    await settle();
    expect(lines(v)).toEqual(['Update to 5.0.1 is ready']);
    expect(total(v)).toBe('1|');
    await v.unmount();
  });

  test('a failed or a still-out update read: no line, and the page does not say all clear', async () => {
    setWidth(390);
    let v = await page(held('browser', true).holder, {
      daemon: 'fy_daemon_a',
      read: () => {
        throw new Error('down');
      },
    });
    await settle();
    expect(lines(v)).toEqual([]);
    expect(total(v)).toBe('0|updates');
    await v.unmount();
    v = await page(held('browser', true).holder, { daemon: 'fy_daemon_a', read: () => new Promise(() => undefined) });
    await settle();
    expect(lines(v)).toEqual([]);
    expect(total(v)).toBe('reading|');
    await v.unmount();
  });

  test('a question stands in another place: no line; the question answered: the line', async () => {
    setWidth(390);
    const holder = held('browser', true).holder;
    let v = await page(holder, { daemon: 'fy_daemon_a', others: { 'asks.home-needs': 1 } });
    await settle();
    expect(lines(v)).toEqual([]);
    await v.unmount();
    v = await page(holder, { daemon: 'fy_daemon_a', others: { 'asks.home-needs': 0, 'warden.warden': { drawn: 0 } } });
    await settle();
    expect(lines(v)).toEqual(['Install Ferretry as an app']);
    expect(total(v)).toBe('1|');
    await v.unmount();
  });

  test('a place still reading, one that failed, one that is held, or one the page waits for and has not heard: no line', async () => {
    setWidth(390);
    const holder = held('browser', true).holder;
    const cases: readonly NonNullable<Parameters<typeof page>[1]>[] = [
      { daemon: 'fy_daemon_a', others: { 'asks.home-needs': undefined } },
      { daemon: 'fy_daemon_a', others: { 'asks.home-needs': { reading: true } } },
      { daemon: 'fy_daemon_a', others: { 'logins.logins-needs': { failed: 'sign-ins' } } },
      { daemon: 'fy_daemon_a', others: { 'ferrets.home-parked': { reading: true, held: true } } },
      { daemon: 'fy_daemon_a', others: { 'asks.home-needs': { asks: 2 } } },
      { daemon: 'fy_daemon_a', expected: new Map<string, NeedsAnswer>([['warden.warden-needs', undefined]]) },
    ];
    for (const options of cases) {
      const v = await page(holder, options);
      await settle();
      expect(lines(v), JSON.stringify(options.others ?? [...(options.expected ?? [])])).toEqual([]);
      await v.unmount();
    }
  });

  test('it goes away when something comes, and comes back when that is answered', async () => {
    setWidth(390);
    const holder = held('browser', true).holder;
    const { Harness, setPaired } = deviceViewHarness({ plugin: 'updates', fragments: [], install: holder });
    setPaired(['fy_daemon_a']);
    const client = clientOf(() => current());
    noteClientDaemon(client, 'fy_daemon_a');
    const Needs = createNeedsPanel(client);
    const tree = (answer: NeedsAnswer) => (
      <Harness>
        <NeedsBoard>
          <Says id="asks.home-needs" answer={answer} />
          <Needs />
        </NeedsBoard>
      </Harness>
    );
    const v = await mount(tree(0));
    await settle();
    expect(lines(v)).toEqual(['Install Ferretry as an app']);
    await v.render(tree(1));
    await settle();
    expect(lines(v)).toEqual([]);
    await v.render(tree(0));
    await settle();
    expect(lines(v)).toEqual(['Install Ferretry as an app']);
    await v.unmount();
  });

  test('only the first paired computer draws it', async () => {
    setWidth(390);
    const v = await page(held('browser', true).holder, { daemon: 'fy_daemon_b' });
    await settle();
    expect(lines(v)).toEqual([]);
    expect(total(v)).toBe('0|');
    await v.unmount();
  });

  test('iOS: where to tap, and one "Got it"', async () => {
    setWidth(390);
    const v = await page(held('ios', false).holder);
    await settle();
    expect(v.container.querySelector('.fy-need')?.textContent).toContain('Tap Share, then Add to Home Screen.');
    expect([...v.container.querySelectorAll('.fy-need button')].map(b => b.textContent)).toEqual(['Got it']);
    await press(v, 'data-install-dismiss');
    expect(lines(v)).toEqual([]);
    expect(total(v)).toBe('0|');
    await v.unmount();
  });

  test('nothing on a desktop, an installed app, a browser that cannot do it, or a device that answered before', async () => {
    setWidth(1280);
    let v = await page(held('browser', true).holder);
    await settle();
    expect(lines(v)).toEqual([]);
    await v.unmount();
    setWidth(390);
    for (const holder of [held('installed', false).holder, held('browser', false).holder]) {
      v = await page(holder);
      await settle();
      expect(lines(v)).toEqual([]);
      await v.unmount();
    }
    globalThis.localStorage.setItem(KEY, '1');
    forgetInstallAnswer();
    v = await page(held('browser', true).holder);
    await settle();
    expect(lines(v)).toEqual([]);
    await v.unmount();
  });

  test('Not now puts it away for good, with the key the old line used; Install opens the browser dialog once and puts it away', async () => {
    setWidth(390);
    let v = await page(held('browser', true).holder);
    await settle();
    await press(v, 'data-install-dismiss');
    expect(lines(v)).toEqual([]);
    expect(globalThis.localStorage.getItem(KEY)).toBe('1');
    await v.unmount();
    globalThis.localStorage.removeItem(KEY);
    forgetInstallAnswer();
    const browser = held('browser', true, 'dismissed');
    v = await page(browser.holder);
    await settle();
    await press(v, 'data-install-accept');
    expect(browser.calls.prompted).toBe(1);
    // A "No" in the browser's own dialog is never again.
    expect(lines(v)).toEqual([]);
    expect(globalThis.localStorage.getItem(KEY)).toBe('1');
    await v.unmount();
  });
});
