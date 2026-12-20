/**
 * SWITCHING TERMINAL TABS KEEPS EVERY SHELL MOUNTED (T4c): inside the ferret workspace each terminal is a tab, and a tab switch
 * only shows the focused shell's panel and hides the others. It never rebuilds a canvas: a remount re-attaches the stream and
 * made a row below the stage blink for ~3 frames. A host that asks for ONE shell (`solo`) still shows just that shell.
 */
import { ensureDom, interact, mount, WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing';
import { describe, expect, test } from 'bun:test';
import { SessionTerminalDeck } from '../../../app/components/session-terminal-deck.tsx';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';
import { fakeDeck, terminalListing, terminalView } from '../../support/app/terminal-deck.ts';

ensureDom();

const alpha = daemonConnection('alpha');
const scope = daemonSessionScope(alpha, 'shared');
const FIRST = 'a1b2c3d4e5f6';
const SECOND = 'b2c3d4e5f6a1';

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
};
const panel = (id: string): HTMLElement | null => document.body.querySelector(`#web-terminal-panel-${id}`);

describe('SessionTerminalDeck tab switches', () => {
  test('a terminal → terminal switch keeps both canvases mounted and only swaps which one is shown', async () => {
    const deck = fakeDeck(async () =>
      terminalListing([terminalView(FIRST, { title: 'one' }), terminalView(SECOND, { title: 'two' })]),
    );
    const store = new WorkspaceInstances();
    const page = await mount(
      <WorkspaceInstancesProvider store={store}>
        <SessionTerminalDeck connection={alpha} dependencies={deck.dependencies} scope={scope} />
      </WorkspaceInstancesProvider>,
    );
    await settle();
    await interact(() => store.select(`terminals.terminals:${FIRST}`));
    await settle();
    const first = panel(FIRST);
    const second = panel(SECOND);
    expect(first, 'the focused shell is drawn').not.toBeNull();
    expect(second, 'the other shell stays mounted').not.toBeNull();
    expect(first?.hidden).toBe(false);
    expect(second?.hidden).toBe(true);

    await interact(() => store.select(`terminals.terminals:${SECOND}`));
    await settle();

    expect(panel(FIRST), 'the first canvas was not rebuilt').toBe(first);
    expect(panel(SECOND), 'the second canvas was not rebuilt').toBe(second);
    expect(first?.hidden).toBe(true);
    expect(second?.hidden).toBe(false);
    await page.unmount();
  });

  test('a host that asks for one shell draws only that shell', async () => {
    const deck = fakeDeck(async () =>
      terminalListing([terminalView(FIRST, { title: 'one' }), terminalView(SECOND, { title: 'two' })]),
    );
    const page = await mount(
      <SessionTerminalDeck
        connection={alpha}
        dependencies={deck.dependencies}
        focusTerminalId={SECOND}
        scope={scope}
        solo
      />,
    );
    await settle();
    expect(panel(FIRST)).toBeNull();
    expect(panel(SECOND)?.hidden).toBe(false);
    await page.unmount();
  });
});
