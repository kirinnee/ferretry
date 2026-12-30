/** How often the deck lists its shells: every 5 s on screen, once a minute behind another panel, never on a hidden page. */
import { ensureDom, installManualClock, interact, mount } from '@ferretry/app/testing';
import { expect, test } from 'bun:test';
import { SessionTerminalDeck } from '../../../app/components/session-terminal-deck.tsx';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';
import { fakeDeck, terminalListing } from '../../support/app/terminal-deck.ts';

const alpha = daemonConnection('alpha');
const scope = daemonSessionScope(alpha, 'shared');

const show = async (visible: boolean): Promise<void> => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visible ? 'visible' : 'hidden' });
  Object.defineProperty(document, 'hidden', { configurable: true, value: !visible });
  await interact(() => document.dispatchEvent(new Event('visibilitychange')));
};

ensureDom();

test('a deck behind another panel lists its shells once a minute, and at once when one opens or it is shown', async () => {
  const clock = installManualClock();
  const real = globalThis.IntersectionObserver;
  let drawn: (onShow: boolean) => void = () => undefined;
  globalThis.IntersectionObserver = class {
    constructor(heard: (entries: readonly { isIntersecting: boolean }[]) => void) {
      drawn = onShow => heard([{ isIntersecting: onShow }]);
    }
    observe(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver;
  try {
    let live = true;
    let reads = 0;
    let opened: (terminalId: string) => void = () => undefined;
    const deck = fakeDeck(
      async () => {
        reads += 1;
        return terminalListing([]);
      },
      {
        feed: { isLive: () => live, tellsAll: () => true },
        onTerminalOpened: (_daemon, _scope, listener) => {
          opened = listener;
          return () => undefined;
        },
      },
    );
    const at = (active: boolean) => (
      <SessionTerminalDeck active={active} connection={alpha} dependencies={deck.dependencies} scope={scope} />
    );
    const flush = async () =>
      await interact(async () => {
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      });
    const over = async (seconds: number): Promise<number> => {
      const before = reads;
      for (let gone = 0; gone < seconds; gone += 5) {
        await interact(() => clock.advance(5_000));
        await flush();
      }
      return reads - before;
    };
    await show(true);
    const page = await mount(at(true));
    await flush();
    await over(60);
    expect(await over(60)).toBe(12);

    // The phone keeps the panel mounted behind the chat: the browser says it is not drawn. Shown again it reads at once.
    await interact(() => drawn(false));
    await over(60);
    expect(await over(120)).toBe(2);
    const covered = reads;
    await interact(() => drawn(true));
    await flush();
    expect(reads - covered).toBe(1);
    await over(30);
    expect(await over(60)).toBe(12);

    await page.render(at(false));
    await flush();
    await over(60);
    expect(await over(120)).toBe(2);

    let before = reads;
    await interact(() => opened('a1b2c3d4e5f6'));
    await flush();
    expect(reads - before).toBe(1);

    live = false;
    expect(await over(60)).toBe(12);
    live = true;

    await show(false);
    expect(await over(300)).toBe(0);
    before = reads;
    await show(true);
    await flush();
    expect(reads - before).toBe(1);
    await page.unmount();
  } finally {
    globalThis.IntersectionObserver = real;
    await show(true);
    clock.restore();
  }
});
