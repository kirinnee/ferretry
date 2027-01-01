import { afterEach, describe, expect, it } from 'bun:test';
import { useLayoutEffect } from 'react';
import {
  type DaemonlessPorts,
  type DaemonlessScreenProps,
  type PairDirectInput,
  type PairedDaemon,
  type PairedOver,
  RelayPairingRefusedError,
} from '@ferretry/app';
import { deviceViewHarness } from '@ferretry/app/testing';
import half from '../../../app/index.ts';
import { OPENING_LINK, type PairPageEnvironment, pairPage } from '../../../app/pair-page.tsx';
import type { StepUpClient } from '../../../app/lib/step-up-client.ts';
import { toBase64Url } from '../../../app/shell-grants.ts';
import { MemoryDeviceKeyStore, testDeviceKeyCrypto } from '../../support/app/device-keys.ts';
import { interact, type Mounted, mount, must } from '../../support/app/dom.ts';

/**
 * ACCESS'S DAEMON-LESS `/pair` PAGE (D2 #26): the QR link a machine shows lands here on a device with no daemon yet,
 * and the exchange rides the `pair` carriers the shell hands it. The code is a FIXED FAKE; a real one is never used.
 *
 * The link arrives through the shell's REAL fragment taker (`deviceViewHarness`, over Access's own declaration): the
 * shell takes it off the address before the page draws (shell contract S3), and the page takes it from the shell.
 */

const FAKE_CODE = '7F3K-Q2ND';
const DAEMON = `fy_daemon_${'d'.repeat(43)}`;
const DEVICE = `fy_device_id_${'b'.repeat(22)}`;
const FRAGMENT = `#v1;url=${encodeURIComponent('https://daemon.example.test')};code=${FAKE_CODE};fp=${DAEMON}`;
const PAGE = 'https://pwa.example.test/pair';

/** The shell's fragment taker over Access's own declaration, with the app opened at `href`. */
const shellAt = (href: string) =>
  deviceViewHarness({
    plugin: 'access',
    fragments: half.shell.fragments ?? [],
    screens: [{ id: 'pair', path: '/pair' }],
    href,
  });

const answer = {
  deviceId: DEVICE,
  idleExpiryDays: 30,
  daemonId: DAEMON,
  daemonName: 'workstation',
  capabilities: ['daemon-api'],
  carriers: [{ kind: 'direct', url: 'https://daemon.example.test' }],
};

/** A paired list that behaves like the shell's (`add` selects, `remove` forgets). */
function fakeDaemons(initial: readonly PairedDaemon[] = []) {
  let snapshot = { daemons: initial, selected: initial[0]?.daemon ?? (null as string | null) };
  const listeners = new Set<() => void>();
  const set = (next: typeof snapshot): void => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return {
    snapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add: (input: Record<string, unknown>) => {
      const added = { ...input, pairedAt: 1, lastSelectedAt: 1 } as unknown as PairedDaemon;
      set({ daemons: [added], selected: added.daemon });
      return added;
    },
    select: (daemon: string) => set({ ...snapshot, selected: daemon }),
    remove: (daemon: string) =>
      set({ daemons: snapshot.daemons.filter(entry => entry.daemon !== daemon), selected: null }),
  };
}

/** Every document load a finished pairing asked for (V-B20: a real load, never a router move). */
let loads: string[] = [];

function setup(
  carrier: (input: PairDirectInput) => Promise<PairedOver>,
  initial: readonly PairedDaemon[] = [],
  environment: Partial<PairPageEnvironment> = {},
) {
  const store = new MemoryDeviceKeyStore();
  const daemons = fakeDaemons(initial);
  const ports = {
    crypto: testDeviceKeyCrypto as never,
    indexedDB: null,
    daemons: daemons as never,
    pairDirect: async () => {
      throw new Error('pairing is never direct-only here: the walk is the shell’s `pair`');
    },
    pair: carrier,
  } as unknown as DaemonlessPorts;
  const Page = pairPage(ports, {
    store,
    scanHost: () => null,
    defaultName: () => 'My phone',
    openDocument: href => {
      loads.push(href);
    },
    ...environment,
  });
  return { Page, store, daemons };
}

interface Navigation {
  readonly to: string;
  readonly replace: boolean | undefined;
}

function props(href: string, moves: Navigation[]): DaemonlessScreenProps {
  return {
    params: {},
    location: () => href,
    navigate: (to, options) => {
      moves.push({ to, replace: options?.replace });
    },
    // The pairing page never asks for a machine: a pairing is the way one gets chosen.
    chooseDaemon: async () => undefined,
  };
}

const paired = (): PairDirectInput[] => [];

let view: Mounted | null = null;
afterEach(async () => {
  loads = [];
  await view?.unmount();
  view = null;
});

const button = (text: string): HTMLButtonElement =>
  must([...(view?.container.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes(text)) ?? null, text);

/** Everything the code could leak through, watched while `run` happens: console, storage, IndexedDB and history. */
async function watching(run: () => Promise<void>): Promise<{ readonly leaks: string[] }> {
  const leaks: string[] = [];
  const consoleKeys = ['log', 'debug', 'info', 'warn', 'error', 'trace'] as const;
  const originals = consoleKeys.map(key => console[key]);
  for (const key of consoleKeys) {
    console[key] = (...args: unknown[]) => {
      if (JSON.stringify(args).includes(FAKE_CODE)) leaks.push(`console.${key}`);
    };
  }
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key: string, value: string) {
    if (`${key}${value}`.includes(FAKE_CODE)) leaks.push('storage');
    return setItem.call(this, key, value);
  };
  // IndexedDB: every write a store takes (where this DOM has one).
  const idb = (globalThis as unknown as { IDBObjectStore?: { prototype: Record<string, unknown> } }).IDBObjectStore
    ?.prototype;
  const restoreIdb: (() => void)[] = [];
  for (const method of ['put', 'add'] as const) {
    const original = idb?.[method];
    if (idb === undefined || typeof original !== 'function') continue;
    idb[method] = function (this: unknown, ...args: unknown[]) {
      if (
        JSON.stringify(args, (_key, value) => (typeof value === 'object' ? value : String(value))).includes(FAKE_CODE)
      )
        leaks.push(`indexedDB.${method}`);
      return (original as (...rest: unknown[]) => unknown).apply(this, args);
    };
    restoreIdb.push(() => {
      idb[method] = original;
    });
  }
  // History: nothing pushed or replaced may carry the code in its state or address, and the state left behind holds none.
  const history = window.history;
  const pushState = history.pushState.bind(history);
  const replaceState = history.replaceState.bind(history);
  const seen = (state: unknown, url: unknown): void => {
    if (`${JSON.stringify(state ?? null)}${String(url ?? '')}`.includes(FAKE_CODE)) leaks.push('history');
  };
  history.pushState = (state: unknown, title: string, url?: string | URL | null) => {
    seen(state, url);
    pushState(state, title, url);
  };
  history.replaceState = (state: unknown, title: string, url?: string | URL | null) => {
    seen(state, url);
    replaceState(state, title, url);
  };
  try {
    await run();
    seen(history.state, window.location.href);
  } finally {
    consoleKeys.forEach((key, index) => {
      console[key] = originals[index] as never;
    });
    Storage.prototype.setItem = setItem;
    for (const restore of restoreIdb) restore();
    history.pushState = pushState;
    history.replaceState = replaceState;
  }
  return { leaks };
}

describe('the /pair page', () => {
  it('lands on a link, takes the code out of the address, and pairs over the shell’s walk', async () => {
    const inputs = paired();
    const { Page, store } = setup(async input => {
      inputs.push(input);
      await input.key.save(answer as never);
      return {
        kind: 'paired',
        response: answer,
        via: { kind: 'direct', address: 'https://daemon.example.test' },
      } as PairedOver;
    });
    const moves: Navigation[] = [];
    const shell = shellAt(`/pair${FRAGMENT}`);
    // The address lost the fragment before the page was drawn: the shell took it.
    expect(shell.address()).toBe('/pair');
    const { leaks } = await watching(async () => {
      view = await mount(
        <shell.Harness place="daemonless" screen="pair">
          <Page {...props(PAGE, moves)} />
        </shell.Harness>,
      );
      // The arrival is a confirmation, not a form; the code is not on the screen.
      expect(view.container.textContent).toContain('daemon.example.test');
      expect(view.container.textContent).not.toContain(FAKE_CODE);
      expect(view.container.textContent).not.toContain(OPENING_LINK);
      expect(moves).toEqual([]);
      await interact(() => button('Connect').click());
      await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    });
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ address: 'https://daemon.example.test', daemonId: DAEMON, code: FAKE_CODE });
    expect(inputs[0]?.key.deviceName).toBe('My phone');
    expect(store.keys.has(DAEMON)).toBe(true);
    expect(loads.at(-1)).toEqual(`/d/${DAEMON}`);
    // V-B20: the router did not carry the person on in the link's own document
    expect(moves).toEqual([]);
    // R-pairing rules: the code reached no console, no storage, no live region, no address.
    expect(leaks).toEqual([]);
    expect(loads.some(href => href.includes(FAKE_CODE))).toBe(false);
    for (const region of must(view, 'the page').container.querySelectorAll(
      '[aria-live], [role="status"], [role="alert"]',
    )) {
      expect(region.textContent).not.toContain(FAKE_CODE);
    }
    expect(must(view, 'the page').container.innerHTML).not.toContain(FAKE_CODE);
  });

  it('after a sealed refusal says one sentence without the code, keeps no key, and never retries on its own', async () => {
    let attempts = 0;
    const { Page, store } = setup(async () => {
      attempts += 1;
      throw new RelayPairingRefusedError();
    });
    const moves: Navigation[] = [];
    const shell = shellAt(`/pair${FRAGMENT}`);
    const { leaks } = await watching(async () => {
      view = await mount(
        <shell.Harness place="daemonless" screen="pair">
          <Page {...props(PAGE, moves)} />
        </shell.Harness>,
      );
      await interact(() => button('Connect').click());
      await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    });
    expect(attempts).toBe(1);
    expect(store.keys.size).toBe(0);
    expect(must(view, 'the page').container.textContent).not.toContain(FAKE_CODE);
    expect(leaks).toEqual([]);
    // Nothing navigated to a machine: the refusal ends the attempt.
    expect(loads.every(href => !href.startsWith('/d/'))).toBe(true);
  });

  it('declares its fragment as a path fragment of its own daemon-less /pair screen', () => {
    expect(half.shell.fragments).toEqual([{ form: 'path', screen: 'pair' }]);
  });

  it('draws "Opening link…" while a link arrived and is not taken yet, never the code', async () => {
    const { Page } = setup(async () => {
      throw new Error('not used');
    });
    const shell = shellAt(`/pair${FRAGMENT}`);
    // What the first draw committed, read by a sibling's layout effect: after the DOM commit, before the page's own
    // effect took the code.
    const drawn: string[] = [];
    const FirstDraw = () => {
      useLayoutEffect(() => {
        drawn.push(document.querySelector('[data-pair-opening]')?.textContent ?? '');
      }, []);
      return null;
    };
    view = await mount(
      <shell.Harness place="daemonless" screen="pair">
        <Page {...props(PAGE, [])} />
        <FirstDraw />
      </shell.Harness>,
    );
    expect(drawn.some(text => text.includes(OPENING_LINK))).toBe(true);
    expect(drawn.every(text => !text.includes(FAKE_CODE))).toBe(true);
    expect(view.container.textContent).toContain('daemon.example.test');
  });

  it('a cold open offers the paste path and holds no code', async () => {
    const { Page } = setup(async () => {
      throw new Error('not used');
    });
    const moves: Navigation[] = [];
    view = await mount(<Page {...props('https://pwa.example.test/pair', moves)} />);
    expect(view.container.textContent).toContain('Connect to your computer');
    expect(moves).toEqual([]);
  });

  it('takes a SECOND link opened on the open page: shown for confirmation, and the fragment leaves the address again', async () => {
    const { Page } = setup(async () => {
      throw new Error('not used');
    });
    const moves: Navigation[] = [];
    const shell = shellAt('/pair');
    const { leaks } = await watching(async () => {
      view = await mount(
        <shell.Harness place="daemonless" screen="pair">
          <Page {...props(PAGE, moves)} />
        </shell.Harness>,
      );
      // A cold open: the paste path, no code, no navigation.
      expect(view.container.textContent).toContain('Connect to your computer');
      expect(moves).toEqual([]);
      // A fragment-only navigation (the OS hands the scanned link to the open window): the page is not reloaded.
      await interact(() => shell.arrive(`/pair${FRAGMENT}`));
    });
    expect(shell.address()).toBe('/pair');
    expect(must(view, 'the page').container.textContent).toContain('daemon.example.test');
    expect(must(view, 'the page').container.textContent).not.toContain(FAKE_CODE);
    // And a THIRD link restarts it for that one: the old code is not kept.
    await interact(() =>
      shell.arrive(`/pair#v1;url=${encodeURIComponent('https://other.example.test')};code=${FAKE_CODE};fp=${DAEMON}`),
    );
    expect(must(view, 'the page').container.textContent).toContain('other.example.test');
    expect(must(view, 'the page').container.textContent).not.toContain('daemon.example.test');
    expect(moves).toEqual([]);
    expect(moves.some(move => move.to.includes('#') || move.to.includes(FAKE_CODE))).toBe(false);
    expect(leaks).toEqual([]);
  });

  /** The page with a first link whose Connect is held open; `finish` ends that exchange as a success or a refusal. */
  async function exchangeHeldOpen() {
    let release: ((outcome: 'paired' | 'refused') => void) | undefined;
    const { Page } = setup(async input => {
      const outcome = await new Promise<'paired' | 'refused'>(resolve => {
        release = resolve;
      });
      if (outcome === 'refused') throw new RelayPairingRefusedError();
      await input.key.save(answer as never);
      return {
        kind: 'paired',
        response: answer,
        via: { kind: 'direct', address: 'https://daemon.example.test' },
      } as PairedOver;
    });
    const shell = shellAt(`/pair${FRAGMENT}`);
    view = await mount(
      <shell.Harness place="daemonless" screen="pair">
        <Page {...props(PAGE, [])} />
      </shell.Harness>,
    );
    await interact(() => button('Connect').click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    expect(release).toBeDefined(); // the exchange is running now
    const other = `/pair#v1;url=${encodeURIComponent('https://other.example.test')};code=${FAKE_CODE};fp=${DAEMON}`;
    await interact(() => shell.arrive(other));
    const text = (): string => must(view, 'the page').container.textContent ?? '';
    const finish = async (outcome: 'paired' | 'refused'): Promise<void> => {
      await interact(async () => release?.(outcome));
      await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
    };
    return { text, finish };
  }

  it('a link tapped while an exchange RUNS waits: the running screen is not torn down', async () => {
    const { text } = await exchangeHeldOpen();
    expect(text()).toContain('daemon.example.test');
    expect(text()).not.toContain('other.example.test');
  });

  it('a waiting link opens once the exchange was REFUSED', async () => {
    const { text, finish } = await exchangeHeldOpen();
    await finish('refused');
    expect(text()).toContain('other.example.test');
    expect(must(view, 'the page').container.innerHTML).not.toContain(FAKE_CODE);
  });

  it('after a SUCCESS a waiting link opens only when the screen goes on (here: no offer to make, so at once), never before', async () => {
    const { text, finish } = await exchangeHeldOpen();
    await finish('paired');
    // The screen went on by itself (no passkey offer was to be made): the waiting link opened INSTEAD of a reload.
    expect(loads).toEqual([]);
    expect(text()).toContain('other.example.test');
    expect(must(view, 'the page').container.innerHTML).not.toContain(FAKE_CODE);
  });

  it('a hashchange with no fragment changes nothing', async () => {
    const { Page } = setup(async () => {
      throw new Error('not used');
    });
    const moves: Navigation[] = [];
    const shell = shellAt('/pair');
    view = await mount(
      <shell.Harness place="daemonless" screen="pair">
        <Page {...props(PAGE, moves)} />
      </shell.Harness>,
    );
    await interact(() => shell.arrive('/pair'));
    expect(view.container.textContent).toContain('Connect to your computer');
    expect(moves).toEqual([]);
  });

  it('tells same-named daemons on one host apart on the list, never by the loopback address', async () => {
    const twin = (id: string, port: number, pairedAt: number): PairedDaemon =>
      ({
        daemon: `fy_daemon_${id.repeat(43)}`,
        machine: 'studio',
        deviceId: DEVICE,
        address: `http://127.0.0.1:${port}`,
        carriers: [],
        pairedAt,
        lastSelectedAt: pairedAt,
      }) as PairedDaemon;
    const { Page } = setup(async () => {
      throw new Error('not used');
    }, [twin('a', 7617, Date.UTC(2026, 10, 16, 12)), twin('b', 7618, Date.UTC(2026, 10, 17, 12))]);
    view = await mount(<Page {...props('https://pwa.example.test/pair', [])} />);
    const text = view.container.textContent ?? '';
    expect(text).toContain('studio (paired 16 Nov)');
    expect(text).toContain('studio (paired 17 Nov)');
    expect(text).not.toContain('127.0.0.1');
    expect(text).not.toContain('761');
  });

  it('says a machine no longer accepts this browser when the shell sends it here for that', async () => {
    const machine = {
      daemon: DAEMON,
      machine: 'workstation',
      deviceId: DEVICE,
      address: 'https://daemon.example.test',
      carriers: [],
      pairedAt: 1,
      lastSelectedAt: 1,
    } as PairedDaemon;
    const { Page } = setup(async () => {
      throw new Error('not used');
    }, [machine]);
    view = await mount(<Page {...props(`https://pwa.example.test/pair?refused=${DAEMON}`, [])} />);
    expect(view.container.querySelector('[data-device-refused]')?.textContent).toContain('workstation');
    expect(view.container.textContent).toContain('no longer accepts this browser');
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-device-refused-pair]') ?? null, 'pair again').click(),
    );
    expect(view.container.querySelector('[data-device-refused]')).toBeNull();
  });

  it('explains replacement on the pair page without claiming this browser was removed', async () => {
    const { Page } = setup(async () => {
      throw new Error('not used');
    }, [
      {
        daemon: DAEMON,
        machine: 'workstation',
        deviceId: DEVICE,
        address: 'https://daemon.example.test',
        carriers: [],
        pairedAt: 1,
        lastSelectedAt: 1,
      } as PairedDaemon,
    ]);
    view = await mount(<Page {...props(`https://pwa.example.test/pair?replaced=${DAEMON}`, [])} />);
    expect(view.container.textContent).toContain('Ferretry on this machine was reinstalled or replaced');
    expect(view.container.textContent).toContain('Pair again');
    expect(view.container.textContent).not.toContain('no longer accepts this browser');
  });

  it('C-80b names the machine on the pair page after a long outage, claiming neither removal nor replacement', async () => {
    const { Page } = setup(async () => {
      throw new Error('not used');
    }, [
      {
        daemon: DAEMON,
        machine: 'workstation',
        deviceId: DEVICE,
        address: 'https://daemon.example.test',
        carriers: [],
        pairedAt: 1,
        lastSelectedAt: 1,
      } as PairedDaemon,
    ]);
    view = await mount(<Page {...props(`https://pwa.example.test/pair?unreachable=${DAEMON}`, [])} />);
    expect(view.container.querySelector('[data-device-refused]')?.textContent).toContain('workstation');
    expect(view.container.textContent).toContain('If Ferretry was reinstalled there, pair this browser with it again.');
    expect(view.container.textContent).toContain('Pair again');
    expect(view.container.textContent).not.toContain('no longer accepts this browser');
    expect(view.container.textContent).not.toContain('was reinstalled or replaced');
  });

  // G2: the page is drawn without the shell's chrome (manifest.test.ts), so it carries its own way back.
  describe('has its own way back, because it draws no sidebar or bars', () => {
    const back = (): HTMLElement | null => view?.container.querySelector<HTMLElement>('[data-step-back]') ?? null;
    const machine = {
      daemon: DAEMON,
      machine: 'workstation',
      deviceId: DEVICE,
      address: 'https://daemon.example.test',
      carriers: [],
      pairedAt: 1,
      lastSelectedAt: 1,
    } as PairedDaemon;
    const idle = async () => {
      throw new Error('not used');
    };

    it('goes back to the machine this tab works on when pairing another device from Settings', async () => {
      const { Page } = setup(idle, [machine]);
      const moves: Navigation[] = [];
      view = await mount(<Page {...props(PAGE, moves)} />);
      expect(must(back(), 'Back').getAttribute('aria-label')).toBe('Back');
      await interact(() => must(back(), 'Back').click());
      expect(moves).toEqual([{ to: `/d/${DAEMON}`, replace: undefined }]);
    });

    it('draws none on a cold first visit with nowhere to go back to', async () => {
      const cold = setup(idle);
      view = await mount(<cold.Page {...props(PAGE, [])} />);
      expect(back()).toBeNull();
    });
  });
});

/** The hosted page's first-passkey offer (P-H*): the success screen stays while the offer shows, and moves on as before when it does not. */
describe('the /pair page tells the person when this browser cannot keep the pairing', () => {
  const NOTE = 'This browser will not remember this connection: its site data is turned off here.';
  const pairOnce = async (environment: Partial<PairPageEnvironment>) => {
    const { Page } = setup(
      async input => {
        await input.key.save(answer as never);
        return {
          kind: 'paired',
          response: answer,
          via: { kind: 'direct', address: 'https://daemon.example.test' },
        } as PairedOver;
      },
      [],
      environment,
    );
    const shell = shellAt(`/pair${FRAGMENT}`);
    view = await mount(
      <shell.Harness place="daemonless" screen="pair">
        <Page {...props(PAGE, [])} />
      </shell.Harness>,
    );
    await interact(() => button('Connect').click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    return must(view, 'the page').container;
  };

  it('asks after the pairing and shows the one sentence when storage is unavailable', async () => {
    let asked = 0;
    const page = await pairOnce({
      storageWarning: async () => {
        asked += 1;
        return true;
      },
    });
    expect(asked).toBe(1);
    expect(page.querySelector('[data-storage-note]')?.textContent).toBe(NOTE);
  });

  it('shows nothing when this browser keeps storage', async () => {
    const page = await pairOnce({ storageWarning: async () => false });
    expect(page.textContent).not.toContain(NOTE);
  });
});

describe('the /pair page offers the first passkey on its success screen', () => {
  const NOW = Date.parse('2026-11-17T10:00:00.000Z');
  const CLOSES = '2026-11-17T10:07:00.000Z';
  const paired = async (input: PairDirectInput): Promise<PairedOver> => {
    await input.key.save(answer as never);
    return {
      kind: 'paired',
      response: answer,
      via: { kind: 'direct', address: 'https://daemon.example.test' },
    } as PairedOver;
  };
  const machine = (view: unknown, paths: string[] = []) => {
    const client: StepUpClient = {
      request: async <T,>(path: string, schema: { parse: (value: unknown) => T }): Promise<T> => {
        paths.push(path);
        const answers: Record<string, unknown> = {
          '/v1/passkeys':
            paths.filter(p => p === '/v1/passkeys').length > 1
              ? {
                  id: toBase64Url(Uint8Array.of(0xaa, 0xbb)),
                  createdAt: '2026-11-17T10:03:00.000Z',
                  origin: 'https://pwa.example.test',
                }
              : view,
          '/v1/passkeys/options': {
            challenge: toBase64Url(new Uint8Array(32).fill(9)),
            rp: { id: 'pwa.example.test', name: 'Ferretry' },
            user: { id: toBase64Url(Uint8Array.of(1)), name: 'd', displayName: 'd' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            timeout: 60_000,
            excludeCredentials: [],
          },
        };
        return schema.parse(answers[path]);
      },
    };
    return { client, paths };
  };
  const environmentFor = (client: StepUpClient): Partial<PairPageEnvironment> => ({
    passkeyClient: async () => client,
    passkeyOffer: { origin: () => 'https://pwa.example.test', supported: () => true, now: () => NOW },
  });
  const pairNow = async (Page: ReturnType<typeof setup>['Page'], moves: Navigation[]) => {
    const shell = shellAt(`/pair${FRAGMENT}`);
    view = await mount(
      <shell.Harness place="daemonless" screen="pair">
        <Page {...props(PAGE, moves)} />
      </shell.Harness>,
    );
    await interact(() => button('Connect').click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    return shell;
  };

  it('P-H1 should stay on "Connected" with the button and the minutes left while the first window is open, and not navigate', async () => {
    const { client } = machine({ passkeys: [], registration: 'first-window', registrationClosesAt: CLOSES });
    const { Page } = setup(paired, [], environmentFor(client));
    const moves: Navigation[] = [];
    await pairNow(Page, moves);
    const page = must(view, 'the page').container;
    expect(page.textContent).toContain('Connected');
    expect(must(page.querySelector('[data-first-passkey-offer]'), 'the offer').textContent).toContain(
      'about 7 minutes to add it, here or in Settings',
    );
    expect(page.textContent).toContain('Add a passkey now');
    expect(loads).toEqual([]);
    // One clear way on, and it moves on.
    await interact(() => button('Not now').click());
    expect(loads).toEqual([`/d/${DAEMON}`]);
  });

  it('a DIFFERENT link that waited behind the finished exchange opens when the person goes on, instead of vanishing with the reload', async () => {
    const { client } = machine({ passkeys: [], registration: 'first-window', registrationClosesAt: CLOSES });
    const { Page } = setup(paired, [], environmentFor(client));
    const shell = await pairNow(Page, []);
    const other = `/pair#v1;url=${encodeURIComponent('https://other.example.test')};code=${FAKE_CODE};fp=${DAEMON}`;
    await interact(() => shell.arrive(other)); // tapped on the "Connected" screen: it waits, the screen stays
    expect(must(view, 'the page').container.textContent).toContain('Connected');
    expect(must(view, 'the page').container.textContent).not.toContain('other.example.test');
    await interact(() => button('Not now').click());
    expect(loads).toEqual([]); // no new document: the waiting link opened first
    expect(must(view, 'the page').container.textContent).toContain('other.example.test');
  });

  it('the SAME link tapped again after the success is not opened again: going on loads the machine as usual', async () => {
    const { client } = machine({ passkeys: [], registration: 'first-window', registrationClosesAt: CLOSES });
    const { Page } = setup(paired, [], environmentFor(client));
    const shell = await pairNow(Page, []);
    await interact(() => shell.arrive(`/pair${FRAGMENT}`));
    await interact(() => button('Not now').click());
    expect(loads).toEqual([`/d/${DAEMON}`]);
  });

  it('P-H2 should start the existing ceremony when pressed, then offer "Continue" instead of navigating by itself', async () => {
    const { client, paths } = machine({ passkeys: [], registration: 'first-window', registrationClosesAt: CLOSES });
    const { Page } = setup(paired, [], {
      ...environmentFor(client),
      passkeyOffer: {
        origin: () => 'https://pwa.example.test',
        supported: () => true,
        now: () => NOW,
        credentials: () => ({
          create: async () =>
            ({
              type: 'public-key',
              rawId: Uint8Array.from([0xaa, 0xbb]).buffer,
              response: {
                clientDataJSON: Uint8Array.from([0x7b, 0x7d]).buffer,
                attestationObject: Uint8Array.of(1).buffer,
                getTransports: () => [],
              },
            }) as unknown as Credential,
          get: async () => null,
        }),
      },
    });
    const moves: Navigation[] = [];
    await pairNow(Page, moves);
    await interact(() => button('Add a passkey now').click());
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    expect(paths.slice(0, 2)).toEqual(['/v1/passkeys', '/v1/passkeys/options']);
    expect(loads).toEqual([]);
    await interact(() => button('Continue').click());
    expect(loads).toEqual([`/d/${DAEMON}`]);
  });

  it('P-H6 should show "Not now" while the machine is still being asked, and navigate once a read that never answers hits its deadline', async () => {
    const hung: StepUpClient = { request: async () => await new Promise<never>(() => {}) };
    const timers: (() => void)[] = [];
    const { Page } = setup(paired, [], {
      passkeyClient: async () => hung,
      passkeyOffer: {
        origin: () => 'https://pwa.example.test',
        supported: () => true,
        now: () => NOW,
        deadlineMs: 20_000,
        schedule: run => {
          timers.push(run);
          return () => {};
        },
      },
    });
    const moves: Navigation[] = [];
    await pairNow(Page, moves);
    // Asked, not answered: the screen waits, but the way on is already there.
    expect(must(view, 'the page').container.textContent).toContain('Connected');
    expect(must(view, 'the page').container.querySelector('[data-first-passkey-offer]')).toBeNull();
    expect(button('Not now')).toBeDefined();
    expect(loads).toEqual([]);
    expect(timers).toHaveLength(1);
    // The deadline passes: the read settles as "nothing to offer" and the page moves on, as it did before the offer.
    await interact(async () => {
      timers[0]?.();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(loads).toEqual([`/d/${DAEMON}`]);
  });

  it('P-H7 should move on at once when "Not now" is pressed while the machine is still being asked', async () => {
    const hung: StepUpClient = { request: async () => await new Promise<never>(() => {}) };
    const { Page } = setup(paired, [], { passkeyClient: async () => hung, passkeyOffer: { supported: () => true } });
    const moves: Navigation[] = [];
    await pairNow(Page, moves);
    await interact(() => button('Not now').click());
    expect(loads).toEqual([`/d/${DAEMON}`]);
  });

  it('P-H3 should show no button and navigate as before when the window is closed, a passkey is held or the machine cannot be reached', async () => {
    for (const environment of [
      environmentFor(machine({ passkeys: [], registration: 'closed' }).client),
      {
        passkeyClient: async () => {
          throw new Error('no client yet');
        },
      } satisfies Partial<PairPageEnvironment>,
    ]) {
      loads = [];
      const { Page } = setup(paired, [], environment);
      const moves: Navigation[] = [];
      await pairNow(Page, moves);
      expect(must(view, 'the page').container.querySelector('[data-first-passkey-offer]')).toBeNull();
      expect(loads).toEqual([`/d/${DAEMON}`]);
      await view?.unmount();
      view = null;
    }
  });
});

describe('the quiet install button on /pair', () => {
  it('opens /start at its FIRST step by its address, so a kept Pair step does not lead back here in a circle', async () => {
    const { Page } = setup(async () => {
      throw new Error('nothing is paired here');
    });
    const moves: Navigation[] = [];
    const shell = shellAt('/pair');
    view = await mount(
      <shell.Harness place="daemonless" screen="pair">
        <Page {...props(PAGE, moves)} />
      </shell.Harness>,
    );
    await interact(() => button("Ferretry isn't on that computer yet").click());
    expect(moves).toEqual([{ to: '/start?step=computer', replace: undefined }]);
  });
});
