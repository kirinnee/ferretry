/**
 * THE PANEL'S WORLD, for a suite: this machine and the machines it could copy to, drawn as the shell draws a per-machine view.
 * The shell is a stand-in that gives exactly what the panel reads (the paired list and the app hooks); each machine is a scripted
 * client, and a test says what each route answers.
 */
import { afterEach, beforeEach, spyOn } from 'bun:test';
import type { DaemonReach, PairedDaemon } from '@ferretry/app';
import {
  deviceViewHarness,
  fakeReachRow,
  interact,
  mount,
  noteClientDaemon,
  ShellContext,
} from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { CopyPanel, CopyToAnotherMachine } from '../../../app/features/copy/copy-panel.tsx';
import type { SecretList } from '../../../contract/index.ts';
import { DESK, HERE, LIST, listOf, NOW, scripted } from './copy-fixtures.ts';

export const paired = (daemon: string, machine: string, patch: Partial<PairedDaemon> = {}): PairedDaemon =>
  ({
    daemon,
    machine,
    deviceId: `d-${daemon}`,
    address: 'https://box.test',
    carriers: [],
    pairedAt: 10,
    ...patch,
  }) as PairedDaemon;

interface World {
  readonly here: ReturnType<typeof scripted>;
  readonly target: ReturnType<typeof scripted>;
  readonly hooks: Record<string, Record<string, unknown>>;
  readonly unlocked: string[];
  readonly closed: { count: number };
}

export interface WorldOptions {
  readonly pairs?: readonly PairedDaemon[];
  readonly rows?: (client: {
    here: ReturnType<typeof scripted>;
    target: ReturnType<typeof scripted>;
  }) => readonly DaemonReach[];
  readonly here?: Record<string, unknown>;
  readonly target?: Record<string, unknown>;
  readonly hooks?: Record<string, Record<string, unknown>>;
  readonly secrets?: readonly string[];
  /** Draw the Secrets page's own button (and open the panel through it) instead of the panel alone. */
  readonly viaButton?: boolean;
}

export const SECRETS = ['API_KEY', 'DB_PASSWORD', 'MCP_GITHUB_0123456789ABCDEF_ACCESS'];

export async function openPanel(options: WorldOptions = {}) {
  const here = scripted({ [LIST]: listOf(...(options.secrets ?? SECRETS)), ...options.here });
  const target = scripted({ [LIST]: listOf('DB_PASSWORD'), ...options.target });
  noteClientDaemon(here, HERE);
  noteClientDaemon(target, DESK);
  const harness = deviceViewHarness({ plugin: 'vault', fragments: [] });
  const unlocked: string[] = [];
  const rows =
    options.rows?.({ here, target }) ??
    ([
      fakeReachRow({ daemon: HERE, machine: 'This laptop', client: here }),
      {
        ...fakeReachRow({ daemon: DESK, machine: 'Home Desk', client: target }),
        unlock: async () => {
          unlocked.push(DESK);
          return true;
        },
      },
    ] as readonly DaemonReach[]);
  harness.setRows(rows);
  const hooks = options.hooks ?? {};
  const listeners = new Set<() => void>();
  const daemons = options.pairs ?? [paired(HERE, 'This laptop'), paired(DESK, 'Home Desk')];
  const shell = {
    runtime: {
      daemons: {
        subscribe: (l: () => void) => {
          listeners.add(l);
          return () => void listeners.delete(l);
        },
        snapshot: () => ({ daemons }),
      },
      appHook: (daemon: string, name: string) => hooks[daemon]?.[name],
      subscribe: () => () => undefined,
      version: () => 0,
      surfaces: [],
    },
  } as never;
  const list = {
    v: 1,
    health: 'ready',
    secrets: (options.secrets ?? SECRETS).map(name => ({
      name,
      createdAt: '2026-08-01T10:00:00.000Z',
      updatedAt: '2026-08-05T10:00:00.000Z',
    })),
    references: [],
  } as unknown as SecretList;
  const closed = { count: 0 };
  const body: ReactNode =
    options.viaButton === true ? (
      <CopyToAnotherMachine client={here} list={list} />
    ) : (
      <CopyPanel
        client={here}
        list={list}
        onClose={() => {
          closed.count += 1;
        }}
      />
    );
  const mounted = await mount(
    <harness.Harness place="daemon">
      <ShellContext.Provider value={shell}>{body}</ShellContext.Provider>
    </harness.Harness>,
  );
  await settle();
  return { world: { here, target, hooks, unlocked, closed } as World, mounted, harness };
}

/** The timer as it was when this file loaded: a suite that moves the page clock by hand still lets its turns run in real (zero) time. */
const turnTimer = globalThis.setTimeout;

/** Lets promises and state updates run, a few times over (a hook's read, then the list it set). */
export async function settle(times = 4): Promise<void> {
  for (let i = 0; i < times; i += 1)
    await interact(async () => {
      await new Promise<void>(resolve => turnTimer(resolve, 0));
    });
}

export const q = (selector: string): HTMLElement | null => document.body.querySelector<HTMLElement>(selector);
export const qa = (selector: string): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>(selector)];
export const text = (): string => document.body.textContent ?? '';

export const click = async (element: Element | null): Promise<void> => {
  if (element === null) throw new Error('nothing to click');
  await interact(() => (element as HTMLElement).click());
  await settle();
};

export const buttonByText = (label: string | RegExp): HTMLButtonElement | null =>
  (qa('button, a').find(node =>
    typeof label === 'string' ? (node.textContent ?? '').trim() === label : label.test((node.textContent ?? '').trim()),
  ) ?? null) as HTMLButtonElement | null;

/**
 * The panel reads the page's clock, and the fixtures' offer ends five minutes after `NOW`, a fixed day. Called once at the top of
 * a file: in every test the clock starts at `NOW` and runs on, so the file passes on any day.
 */
export function onFixtureClock(): void {
  const real = Date.now.bind(Date);
  let clock: { mockRestore(): void } | undefined;
  beforeEach(() => {
    const start = real();
    clock = spyOn(Date, 'now').mockImplementation(() => NOW + (real() - start));
  });
  afterEach(() => clock?.mockRestore());
}
