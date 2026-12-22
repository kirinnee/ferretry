/**
 * CLOSING A BROWSER PAGE IN USE (owner ruling, 18 Dec 2026): asks ONCE, only when a ferret is driving the page or opened it;
 * everything else closes at once; an ended page is only cleared. A DOM mount: the ask is the shared Dialog in `document.body`.
 */
import { writeAskBeforeClosing } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { browserPageCloseAsk } from '../../../../app/lib/browser-close-ask.ts';
import { useBrowserPageClose } from '../../../../app/features/browser/use-browser-page-close.tsx';
import type { BrowserPageSummary } from '../../../../contract/wire/browser.ts';

ensureDom();

const page = (id: string, extra: Partial<BrowserPageSummary> = {}): BrowserPageSummary => ({
  id,
  url: `https://example.test/${id}`,
  title: `Title ${id}`,
  ...extra,
});

afterEach(() => {
  globalThis.localStorage?.removeItem('fy:app:ask-before-closing');
  writeAskBeforeClosing('on');
  globalThis.localStorage?.removeItem('fy:app:ask-before-closing');
});

describe('browserPageCloseAsk', () => {
  test('asks when a ferret is driving the page, naming it', () => {
    expect(browserPageCloseAsk(page('P1', { name: 'app' }), { name: 'Kit' })).toEqual({
      key: 'browser:P1',
      title: 'Close app?',
      message: 'Kit is using this page. Closing it ends what Kit is doing there.',
    });
  });

  test('asks when the daemon says a ferret opened the page', () => {
    const opened = page('P2', { ownerSessionId: 'kit', ownerName: 'Kit', openedBy: { by: 'agent', sessionId: 'kit' } });
    expect(browserPageCloseAsk(opened, null)?.message).toBe(
      'Kit opened this page. Closing it ends what Kit is doing there.',
    );
  });

  test('never asks for a page the person opened, though the daemon stamps its owner session on every page', () => {
    // The daemon lists a session's pages with `ownerSessionId` set on ALL of them, the person's own included.
    const own = { ownerSessionId: 'kit', ownerName: 'Kit' };
    expect(
      browserPageCloseAsk(page('P3', { ...own, openedBy: { by: 'human', deviceId: 'phone' } }), null),
    ).toBeUndefined();
    expect(browserPageCloseAsk(page('P4', { ...own, openedBy: { by: 'local' } }), null)).toBeUndefined();
    expect(browserPageCloseAsk(page('P5', own), null)).toBeUndefined();
    expect(browserPageCloseAsk(page('P6'), null)).toBeUndefined();
  });
});

describe('useBrowserPageClose', () => {
  const settle = async (): Promise<void> => {
    await interact(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
  };
  const dialog = (): HTMLElement | null => document.body.querySelector('[role="dialog"]');
  const press = async (selector: string): Promise<void> => {
    const button = document.body.querySelector<HTMLButtonElement>(selector);
    if (button === null) throw new Error(`no ${selector}`);
    await interact(() => button.click());
    await settle();
  };

  const open = async (driver: { name: string } | null, ended: readonly BrowserPageSummary[] = []) => {
    const acted: unknown[] = [];
    const cleared: string[] = [];
    const answers: boolean[] = [];
    let close: ReturnType<typeof useBrowserPageClose> | undefined;
    function Probe() {
      close = useBrowserPageClose(
        {
          act: async action => {
            acted.push(action);
            return {} as never;
          },
          ended,
          clearEnded: id => cleared.push(id),
        },
        () => driver,
      );
      return <>{close.element}</>;
    }
    const view = await mount(<Probe />);
    const requestClose = async (target: BrowserPageSummary, asked = false): Promise<void> => {
      void close?.requestClose(target, asked).then(answer => answers.push(answer));
      await settle();
    };
    return { view, requestClose, acted, cleared, answers };
  };

  test('closes a page nobody is using at once, with no dialog', async () => {
    const { view, requestClose, acted } = await open(null);
    await requestClose(page('P3'));
    expect(dialog()).toBeNull();
    expect(acted).toEqual([{ action: 'close-page', pageId: 'P3' }]);
    await view.unmount();
  });

  test('closes an owner-opened idle page at once, with no dialog, though the daemon stamped its owner session', async () => {
    const { view, requestClose, acted } = await open(null);
    await requestClose(
      page('P3', { ownerSessionId: 'kit', ownerName: 'Kit', openedBy: { by: 'human', deviceId: 'phone' } }),
    );
    expect(dialog()).toBeNull();
    expect(acted).toEqual([{ action: 'close-page', pageId: 'P3' }]);
    await view.unmount();
  });

  test('asks once for an agent-opened page nobody is driving, then closes it once', async () => {
    const { view, requestClose, acted } = await open(null);
    await requestClose(
      page('P2', { ownerSessionId: 'kit', ownerName: 'Kit', openedBy: { by: 'agent', sessionId: 'kit' } }),
    );
    expect(dialog()?.textContent).toContain('Kit opened this page.');
    await press('[data-close-ask-close]');
    expect(acted).toEqual([{ action: 'close-page', pageId: 'P2' }]);
    await view.unmount();
  });

  test('asks once for a driven page: Keep it closes nothing, Close closes once', async () => {
    const { view, requestClose, acted, answers } = await open({ name: 'Kit' });
    await requestClose(page('P1', { name: 'app' }));
    expect(dialog()?.textContent).toContain('Kit is using this page.');
    await press('[data-close-ask-keep]');
    expect(acted).toEqual([]);
    expect(answers).toEqual([false]);
    await requestClose(page('P1', { name: 'app' }));
    await press('[data-close-ask-close]');
    expect(acted).toEqual([{ action: 'close-page', pageId: 'P1' }]);
    expect(answers).toEqual([false, true]);
    await view.unmount();
  });

  test('a close the host already asked about skips the ask and still closes the page', async () => {
    const { view, requestClose, acted } = await open({ name: 'Kit' });
    await requestClose(page('P1'), true);
    expect(dialog()).toBeNull();
    expect(acted).toEqual([{ action: 'close-page', pageId: 'P1' }]);
    await view.unmount();
  });

  test('closes a driven page at once when the device setting is off', async () => {
    writeAskBeforeClosing('off');
    const { view, requestClose, acted } = await open({ name: 'Kit' });
    await requestClose(page('P1'));
    expect(dialog()).toBeNull();
    expect(acted).toHaveLength(1);
    await view.unmount();
  });

  test('clears an ended page without asking and without a close call', async () => {
    const gone = page('P9', { ownerSessionId: 'kit' });
    const { view, requestClose, acted, cleared } = await open({ name: 'Kit' }, [gone]);
    await requestClose(gone);
    expect(dialog()).toBeNull();
    expect(acted).toEqual([]);
    expect(cleared).toEqual(['P9']);
    await view.unmount();
  });
});
