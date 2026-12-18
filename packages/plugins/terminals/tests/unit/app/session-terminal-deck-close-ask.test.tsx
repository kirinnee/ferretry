/**
 * CLOSING A TERMINAL IN USE (owner ruling, 18 Dec 2026): asks ONCE, only when a ferret or a job is using the shell;
 * everything else closes at once. A DOM mount, because the ask is the shared Dialog, drawn in `document.body`.
 */
import { writeAskBeforeClosing } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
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

const open = async (inUse?: { by: 'ferret' | 'job'; name: string }, told: string[] = []) => {
  const deck = fakeDeck(
    async () => terminalListing([terminalView(FIRST, { title: 'build', ...(inUse ? { inUse } : {}) })]),
    {
      closedByYou: async (_daemon, _scope, terminal) => {
        told.push(terminal.id);
      },
    },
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
    const told: string[] = [];
    const { deck, page } = await open({ by: 'ferret', name: 'Kit' }, told);
    await closeToolbar();
    expect(dialog()?.textContent).toContain('Kit is using this terminal. Closing stops its command.');
    await pressSelector('[data-close-ask-keep]');
    expect(dialog()).toBeNull();
    expect(deck.closed).toEqual([]);
    expect(told).toEqual([]);
    expect(document.body.textContent).toContain('build');
    await page.unmount();
  });

  test('Close calls DELETE once and tells the seam', async () => {
    const told: string[] = [];
    const { deck, page } = await open({ by: 'job', name: 'vim' }, told);
    await closeToolbar();
    expect(dialog()?.textContent).toContain('vim is running in this terminal. Closing stops it.');
    await pressSelector('[data-close-ask-close]');
    expect(deck.closed).toEqual([FIRST]);
    expect(told).toEqual([FIRST]);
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
});
