/**
 * HOW OFTEN THE DECK READS ITS LISTING: every five seconds while its tab is on screen, every fifteen behind another tab, and at once when
 * it comes on screen or something happened to a shell, so a shell the person is asked to type in has its tab no later for it.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import {
  ensureDom,
  installManualClock,
  interact,
  mount,
  WorkspaceInstances,
  WorkspaceInstancesProvider,
} from '@ferretry/app/testing';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { browserTerminalDeckHost, SessionTerminalDeck } from '../../../app/components/session-terminal-deck.tsx';
import { pluginTerminalDeckDependencies } from '../../../app/lib/plugin-client.ts';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';
import { fakeDeck, terminalListing, terminalView } from '../../support/app/terminal-deck.ts';

ensureDom();

const alpha = daemonConnection('alpha');
const scope = daemonSessionScope(alpha, 'shared');
const SHELL = 'a1b2c3d4e5f6';
const DECK = 'terminals.terminals';

let clock: ReturnType<typeof installManualClock>;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => {
  clock.restore();
  document.body.innerHTML = '';
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
};

type Told = (event: { readonly ferret: string; readonly terminal: string; readonly change: string }) => void;

/** The deck as a ferret's page mounts it, with the events the daemon tells its client; `reads` counts the listings asked for. */
const deckBeside = async (tab: string) => {
  let reads = 0;
  let shells: ReturnType<typeof terminalView>[] = [];
  const told = new Set<Told>();
  const client = {
    subscribe: (_event: unknown, listener: Told) => {
      told.add(listener);
      return () => told.delete(listener);
    },
  } as unknown as PluginClient;
  const wired = pluginTerminalDeckDependencies(client, browserTerminalDeckHost());
  const deck = fakeDeck(
    async () => {
      reads += 1;
      return terminalListing(shells);
    },
    {
      onTerminalOpened: wired.onTerminalOpened as NonNullable<typeof wired.onTerminalOpened>,
      onTerminalEnded: wired.onTerminalEnded as NonNullable<typeof wired.onTerminalEnded>,
      onTerminalHands: wired.onTerminalHands as NonNullable<typeof wired.onTerminalHands>,
    },
  );
  const store = new WorkspaceInstances();
  store.select(tab);
  const page = await mount(
    <WorkspaceInstancesProvider store={store}>
      <SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />
    </WorkspaceInstancesProvider>,
  );
  await settle();
  return {
    store,
    page,
    /** The listings read while `ms` pass. */
    during: async (ms: number): Promise<number> => {
      const before = reads;
      for (let gone = 0; gone < ms; gone += 1_000) {
        await interact(() => clock.advance(1_000));
        await settle();
      }
      return reads - before;
    },
    /** The listings read while `act` is answered and no time passes. */
    atOnce: async (act: () => void): Promise<number> => {
      const before = reads;
      await interact(act);
      await settle();
      return reads - before;
    },
    holds: (next: typeof shells) => {
      shells = next;
    },
    tell: (change: string, ferret = 'shared') => {
      for (const listener of told) listener({ ferret, terminal: SHELL, change });
    },
  };
};

describe('the terminal deck’s listing', () => {
  test('is read every 5 seconds on screen and every 15 behind another tab, and at once when it comes on screen', async () => {
    const deck = await deckBeside(DECK);
    expect(await deck.during(60_000)).toBe(12);
    await deck.atOnce(() => deck.store.select('chat'));
    expect(await deck.during(60_000)).toBe(4);
    expect(await deck.atOnce(() => deck.store.select(DECK))).toBe(1);
    expect(await deck.during(60_000)).toBe(12);
    await deck.page.unmount();
  });

  test('behind the chat, a shell a ferret opens and asks the person to type in has its tab with no second passing', async () => {
    const deck = await deckBeside('chat');
    expect(deck.store.list()).toEqual([]);
    deck.holds([terminalView(SHELL, { title: 'sudo' })]);
    await deck.atOnce(() => deck.tell('opened'));
    expect(deck.store.list().map(tab => tab.label)).toEqual(['sudo']);
    await deck.page.unmount();
  });

  test('behind the chat, a shell that is asked about or changes hands is read at once; another ferret’s is not', async () => {
    const deck = await deckBeside('chat');
    for (const change of ['asked', 'taken-over', 'handed-back', 'handed-over'])
      expect(await deck.atOnce(() => deck.tell(change))).toBe(1);
    expect(await deck.atOnce(() => deck.tell('asked', 'another'))).toBe(0);
    await deck.page.unmount();
  });
});
