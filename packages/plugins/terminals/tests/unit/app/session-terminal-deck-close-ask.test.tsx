/**
 * CLOSING A TERMINAL IN USE (owner ruling, 18 Dec 2026): asks ONCE, only when a ferret or a job is using the shell;
 * everything else closes at once. A DOM mount, because the ask is the shared Dialog, drawn in `document.body`.
 */
import { writeAskBeforeClosing } from '@ferretry/app';
import { ensureDom, interact, mount, WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { SessionTerminalDeck } from '../../../app/components/session-terminal-deck.tsx';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';
import { TERMINAL_ENDED_CLOSE_CODE } from '../../../contract/index.ts';
import { fakeDeck, terminalListing, terminalView } from '../../support/app/terminal-deck.ts';

ensureDom();

const alpha = daemonConnection('alpha');
const scope = daemonSessionScope(alpha, 'shared');
const FIRST = 'a1b2c3d4e5f6';

afterEach(() => {
  globalThis.localStorage?.removeItem('fy:app:ask-before-closing');
  writeAskBeforeClosing('on');
  globalThis.localStorage?.removeItem('fy:app:ask-before-closing');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
};
const dialog = (): HTMLElement | null => document.body.querySelector('[role="dialog"]');
const pressSelector = async (selector: string): Promise<void> => {
  const button = document.body.querySelector<HTMLButtonElement>(selector);
  if (button === null) throw new Error(`no ${selector}`);
  await interact(() => button.click());
  await settle();
};
const closeToolbar = async (): Promise<void> => pressSelector('button[aria-label="Close terminal process"]');

const open = async (inUse?: { by: 'ferret' | 'job'; name: string }) => {
  const deck = fakeDeck(async () =>
    terminalListing([terminalView(FIRST, { title: 'build', ...(inUse ? { inUse } : {}) })]),
  );
  const page = await mount(<SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />);
  await settle();
  return { deck, page };
};

describe('SessionTerminalDeck close ask', () => {
  test('closes an idle shell at once, with no dialog', async () => {
    const { deck, page } = await open();
    await closeToolbar();
    expect(dialog()).toBeNull();
    expect(deck.closed).toEqual([FIRST]);
    await page.unmount();
  });

  test('asks when a ferret is using the shell, and Keep it changes nothing', async () => {
    const { deck, page } = await open({ by: 'ferret', name: 'Kit' });
    await closeToolbar();
    expect(dialog()?.textContent).toContain('Kit is using this terminal. Closing stops its command.');
    await pressSelector('[data-close-ask-keep]');
    expect(dialog()).toBeNull();
    expect(deck.closed).toEqual([]);
    expect(document.body.textContent).toContain('build');
    await page.unmount();
  });

  test('Close calls DELETE once (the daemon tells the ferret; the browser sends no notice of its own)', async () => {
    const { deck, page } = await open({ by: 'job', name: 'vim' });
    await closeToolbar();
    expect(dialog()?.textContent).toContain('vim is running in this terminal. Closing stops it.');
    await pressSelector('[data-close-ask-close]');
    expect(deck.closed).toEqual([FIRST]);
    await page.unmount();
  });

  test('closes without asking when the device setting is off', async () => {
    writeAskBeforeClosing('off');
    const { deck, page } = await open({ by: 'ferret', name: 'Kit' });
    await closeToolbar();
    expect(dialog()).toBeNull();
    expect(deck.closed).toEqual([FIRST]);
    await page.unmount();
  });

  test('shows an ended shell, and one tap clears it without a second DELETE', async () => {
    const { deck, page } = await open({ by: 'ferret', name: 'Kit' });
    await interact(() => deck.sockets[0]?.emit('close', { code: TERMINAL_ENDED_CLOSE_CODE }));
    await settle();
    expect(document.body.querySelector('[data-terminal-ended]')?.textContent).toContain('This terminal has ended');
    expect(deck.sockets).toHaveLength(1);
    await pressSelector('[data-terminal-ended] button');
    expect(document.body.querySelector('[data-terminal-ended]')).toBeNull();
    expect(dialog()).toBeNull();
    expect(deck.closed).toEqual([]);
    await page.unmount();
  });

  describe('a terminal tab × inside the ferret workspace', () => {
    const key = `terminals.terminals:${FIRST}`;
    const openTab = async (inUse?: { by: 'ferret' | 'job'; name: string }) => {
      const deck = fakeDeck(async () =>
        terminalListing([terminalView(FIRST, { title: 'build', ...(inUse ? { inUse } : {}) })]),
      );
      const store = new WorkspaceInstances();
      const page = await mount(
        <WorkspaceInstancesProvider store={store}>
          <SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />
        </WorkspaceInstancesProvider>,
      );
      await settle();
      return { deck, store, page };
    };

    test('closes an idle shell at once, with no dialog', async () => {
      const { deck, store, page } = await openTab();
      await interact(() => void store.close(key));
      await settle();
      expect(dialog()).toBeNull();
      expect(deck.closed).toEqual([FIRST]);
      expect(store.list()).toEqual([]);
      await page.unmount();
    });

    test('asks once when a ferret is using it; Keep it leaves the tab and the shell', async () => {
      const { deck, store, page } = await openTab({ by: 'ferret', name: 'Kit' });
      await interact(() => void store.close(key));
      await settle();
      expect(dialog()?.textContent).toContain('Kit is using this terminal. Closing stops its command.');
      await pressSelector('[data-close-ask-keep]');
      expect(deck.closed, 'the shell is not killed').toEqual([]);
      expect(store.list().map(tab => tab.key)).toEqual([key]);
      await page.unmount();
    });

    test('a close the host already asked about (one question for several tabs) skips this ask only', async () => {
      const { deck, store, page } = await openTab({ by: 'ferret', name: 'Kit' });
      await interact(() => void store.close(key, { asked: true }));
      await settle();
      expect(dialog()).toBeNull();
      expect(deck.closed).toEqual([FIRST]);
      await page.unmount();
    });

    test('Close ends the shell and drops the tab', async () => {
      const { deck, store, page } = await openTab({ by: 'job', name: 'vim' });
      await interact(() => void store.close(key));
      await settle();
      await pressSelector('[data-close-ask-close]');
      expect(deck.closed).toEqual([FIRST]);
      expect(store.list()).toEqual([]);
      await page.unmount();
    });

    test('a shell that ended stays as an ended tab, and its × clears it with no DELETE and no ask', async () => {
      const { deck, store, page } = await openTab({ by: 'ferret', name: 'Kit' });
      await interact(() => deck.sockets[0]?.emit('close', { code: TERMINAL_ENDED_CLOSE_CODE }));
      await settle();
      expect(store.list().map(tab => [tab.key, tab.state, tab.inUse])).toEqual([[key, 'ended', false]]);
      await interact(() => void store.close(key));
      await settle();
      expect(dialog()).toBeNull();
      expect(deck.closed).toEqual([]);
      expect(store.list()).toEqual([]);
      await page.unmount();
    });

    describe('a shell that ends while another tab is selected (the TerminalChanged event)', () => {
      const OTHER = 'f0e1d2c3b4a5';
      const otherKey = `terminals.terminals:${OTHER}`;
      // The deck re-reads the listing on a 5 s poll; the test runs that poll by hand so the shell can leave the listing.
      let poll: () => void = () => undefined;
      const realSetInterval = globalThis.setInterval;
      afterEach(() => {
        globalThis.setInterval = realSetInterval;
      });
      const openTwoTabs = async () => {
        let heard: (terminalId: string) => void = () => undefined;
        let shells = [terminalView(FIRST, { title: 'build' }), terminalView(OTHER, { title: 'other' })];
        globalThis.setInterval = ((handler: () => void, ms?: number) => {
          if (ms === 5_000) poll = handler;
          return realSetInterval(handler, ms);
        }) as typeof setInterval;
        const deck = fakeDeck(async () => terminalListing(shells), {
          onTerminalEnded: (_daemon, _scope, listener) => {
            heard = listener;
            return () => undefined;
          },
        });
        const store = new WorkspaceInstances();
        const page = await mount(
          <WorkspaceInstancesProvider store={store}>
            <SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />
          </WorkspaceInstancesProvider>,
        );
        await settle();
        await interact(() => store.select(key));
        await settle();
        // Switch away: the first shell's canvas is now detached, so its stream can never report the ended code.
        await interact(() => store.select(otherKey));
        await settle();
        return {
          deck,
          store,
          page,
          // The daemon's order: the shell exits, the listing stops naming it, and the event says so.
          end: async (id: string) => {
            shells = shells.filter(shell => shell.id !== id);
            heard(id);
            await interact(() => poll());
          },
        };
      };
      const panelOf = (id: string): HTMLElement | null => document.body.querySelector(`#web-terminal-panel-${id}`);

      test('keeps its ended tab and its canvas, and × clears it with no DELETE and no ask', async () => {
        const { deck, store, page, end } = await openTwoTabs();
        const canvas = panelOf(FIRST);
        expect(canvas, 'the hidden shell stays mounted').not.toBeNull();
        const attached = deck.sockets.length;

        await end(FIRST);
        await settle();

        expect(store.list().map(tab => [tab.key, tab.state, tab.inUse])).toEqual([
          [key, 'ended', false],
          [otherKey, 'running', false],
        ]);
        expect(panelOf(FIRST), 'its scrollback pane is still mounted').toBe(canvas);

        // Selecting the ended tab shows its last view and does not attach to a shell that is gone.
        await interact(() => store.select(key));
        await settle();
        expect(document.body.querySelector('[data-terminal-ended]')).not.toBeNull();
        expect(deck.sockets).toHaveLength(attached);

        await interact(() => void store.close(key));
        await settle();
        expect(dialog()).toBeNull();
        expect(deck.closed).toEqual([]);
        expect(store.list().map(tab => tab.key)).toEqual([otherKey]);
        expect(panelOf(FIRST), 'clearing unmounts the pane').toBeNull();
        await page.unmount();
      });

      test('an event for a shell the deck never listed, or one it is closing itself, is not an ended tab', async () => {
        const { store, page, end } = await openTwoTabs();
        await end('0123456789ab');
        await settle();
        expect(store.list().map(tab => tab.state)).toEqual(['running', 'running']);

        // The ask is not involved: closing the hidden shell itself is the person's close, and it leaves no ghost.
        await interact(() => void store.close(key));
        await end(FIRST);
        await settle();
        expect(store.list().map(tab => tab.key)).toEqual([otherKey]);
        await page.unmount();
      });
    });

    test('registers the shell with who opened it and whether a ferret is using it', async () => {
      const deck = fakeDeck(async () =>
        terminalListing([
          terminalView(FIRST, {
            title: 'build',
            openedBy: { by: 'agent', sessionId: 's1' },
            inUse: { by: 'ferret', name: 'Kit' },
          }),
        ]),
      );
      const store = new WorkspaceInstances();
      const page = await mount(
        <WorkspaceInstancesProvider store={store}>
          <SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />
        </WorkspaceInstancesProvider>,
      );
      await settle();
      expect(store.list()).toEqual([
        {
          key,
          panel: 'terminals.terminals',
          label: 'build',
          opener: 'Kit',
          state: 'running',
          inUse: true,
          status: 'working',
          glyph: 'terminal',
        },
      ]);
      await page.unmount();
    });
  });

  describe('closing a live terminal leaves no ended ghost', () => {
    const OTHER = 'f0e1d2c3b4a5';
    const openTwo = async (patch: Parameters<typeof fakeDeck>[1] = {}) => {
      const deck = fakeDeck(
        async () => terminalListing([terminalView(OTHER, { title: 'other' }), terminalView(FIRST, { title: 'build' })]),
        patch,
      );
      const page = await mount(
        <SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />,
      );
      await settle();
      // Make "build" the active tab.
      const tab = [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find(item =>
        item.textContent?.includes('build'),
      );
      if (tab === undefined) throw new Error('no build tab');
      await interact(() => tab.click());
      await settle();
      return { deck, page };
    };
    const tabs = (): string[] =>
      [...document.body.querySelectorAll('[role="tab"]')].map(item => item.textContent?.trim() ?? '');
    const socketOf = (deck: ReturnType<typeof fakeDeck>) => {
      const socket = deck.sockets.find(item => item.url.includes(FIRST));
      if (socket === undefined) throw new Error('no socket for build');
      return socket;
    };

    test('the ended close arriving BEFORE the DELETE reply leaves no tab and no ended panel', async () => {
      let emitEnded: () => void = () => undefined;
      const { deck, page } = await openTwo({
        close: async (_daemon, _scope, id) => {
          emitEnded();
          return { closed: true, id };
        },
      });
      emitEnded = () => socketOf(deck).emit('close', { code: TERMINAL_ENDED_CLOSE_CODE });
      await closeToolbar();
      expect(tabs().some(label => label.includes('build'))).toBe(false);
      expect(tabs().some(label => label.includes('other'))).toBe(true);
      expect(document.body.querySelector('[data-terminal-ended]')).toBeNull();
      await page.unmount();
    });

    test('the ended close arriving AFTER the DELETE reply leaves no tab and no ended panel', async () => {
      const { deck, page } = await openTwo();
      const socket = socketOf(deck);
      await closeToolbar();
      await interact(() => socket.emit('close', { code: TERMINAL_ENDED_CLOSE_CODE }));
      await settle();
      expect(tabs().some(label => label.includes('build'))).toBe(false);
      expect(document.body.querySelector('[data-terminal-ended]')).toBeNull();
      await page.unmount();
    });

    test('a failed DELETE keeps the tab live and says why', async () => {
      const { deck, page } = await openTwo({
        close: async () => {
          throw new Error('daemon said no');
        },
      });
      await closeToolbar();
      expect(tabs().some(label => label.includes('build'))).toBe(true);
      expect(document.body.querySelector('[data-terminal-ended]')).toBeNull();
      expect(document.body.textContent).toContain('daemon said no');
      // Still a live terminal: it can still end for real, and then shows as ended.
      await interact(() => socketOf(deck).emit('close', { code: TERMINAL_ENDED_CLOSE_CODE }));
      await settle();
      expect(document.body.querySelector('[data-terminal-ended]')).not.toBeNull();
      await page.unmount();
    });
  });
});

describe('SessionTerminalDeck: a shell opening (the TerminalChanged event, change opened)', () => {
  const OPENED = 'f6e5d4c3b2a1';
  test('lists again at once for a shell it has not seen, and not for one it already has', async () => {
    let heard: (terminalId: string) => void = () => undefined;
    let shells = [terminalView(FIRST, { title: 'build' })];
    let listings = 0;
    const deck = fakeDeck(
      async () => {
        listings += 1;
        return terminalListing(shells);
      },
      {
        onTerminalOpened: (_daemon, _scope, listener) => {
          heard = listener;
          return () => undefined;
        },
      },
    );
    const page = await mount(<SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />);
    await settle();
    const first = listings;
    heard(FIRST);
    await settle();
    expect(listings).toBe(first);
    shells = [...shells, terminalView(OPENED, { title: 'app' })];
    heard(OPENED);
    await settle();
    expect(listings).toBe(first + 1);
    expect(document.body.textContent).toContain('app');
    await page.unmount();
  });

  test('the listing answers before the create does: one tab for the shell, and the global count has it once', async () => {
    let heard: (terminalId: string) => void = () => undefined;
    let shells: ReturnType<typeof terminalView>[] = [];
    let answerCreate: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      answerCreate = resolve;
    });
    const deck = fakeDeck(async () => terminalListing(shells), {
      onTerminalOpened: (_daemon, _scope, listener) => {
        heard = listener;
        return () => undefined;
      },
      create: async () => {
        await gate;
        return terminalView(OPENED, { title: 'app' });
      },
    });
    const page = await mount(<SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />);
    await settle();
    const start = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      button => button.textContent?.trim() === 'New terminal',
    );
    if (start === undefined) throw new Error('no New terminal button');
    await interact(() => start.click());
    await settle();
    shells = [terminalView(OPENED, { title: 'app' })];
    heard(OPENED);
    await settle();
    answerCreate();
    await settle();
    expect(document.body.querySelectorAll('[role="tab"]').length).toBe(1);
    await page.unmount();
  });
});
