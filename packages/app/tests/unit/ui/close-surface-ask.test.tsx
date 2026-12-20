import { afterEach, describe, expect, it } from 'bun:test';
import { ASK_BEFORE_CLOSING_KEY, writeAskBeforeClosing } from '../../../src/ui/ask-before-closing.ts';
import { type CloseAskRequest, useCloseSurfaceAsk } from '../../../src/ui/close-surface-ask.tsx';
import { ensureDom, interact, mount } from '../../../src/testing/index.ts';

ensureDom();

const REQUEST: CloseAskRequest = {
  key: 'tab-1',
  title: 'Close build?',
  message: 'Kit is using this terminal. Closing stops its command.',
};

afterEach(() => {
  globalThis.localStorage?.removeItem(ASK_BEFORE_CLOSING_KEY);
  writeAskBeforeClosing('on');
  globalThis.localStorage?.removeItem(ASK_BEFORE_CLOSING_KEY);
});

/** A surface that asks on demand and draws the dialog once. */
function Probe({ asks }: { asks: { current: ((request: CloseAskRequest) => Promise<boolean>) | null } }) {
  const closeAsk = useCloseSurfaceAsk();
  asks.current = closeAsk.ask;
  return <>{closeAsk.element}</>;
}

const dialog = (): HTMLElement | null => document.body.querySelector('[role="dialog"]');
const press = async (selector: string): Promise<void> => {
  const button = document.body.querySelector<HTMLButtonElement>(selector);
  if (button === null) throw new Error(`no ${selector}`);
  await interact(() => button.click());
};

describe('useCloseSurfaceAsk', () => {
  it('should show the words and settle false when the person keeps it', async () => {
    const asks = { current: null as ((request: CloseAskRequest) => Promise<boolean>) | null };
    const page = await mount(<Probe asks={asks} />);
    let answer: boolean | undefined;
    await interact(() => {
      void asks.current?.(REQUEST).then(value => {
        answer = value;
      });
    });
    expect(dialog()?.textContent).toContain('Close build?');
    expect(dialog()?.textContent).toContain('Kit is using this terminal. Closing stops its command.');
    expect(answer).toBeUndefined();
    await press('[data-close-ask-keep]');
    expect(answer).toBe(false);
    expect(dialog()).toBeNull();
    await page.unmount();
  });

  it('should settle true when the person closes it', async () => {
    const asks = { current: null as ((request: CloseAskRequest) => Promise<boolean>) | null };
    const page = await mount(<Probe asks={asks} />);
    let answer: boolean | undefined;
    await interact(() => {
      void asks.current?.(REQUEST).then(value => {
        answer = value;
      });
    });
    await press('[data-close-ask-close]');
    expect(answer).toBe(true);
    expect(dialog()).toBeNull();
    await page.unmount();
  });

  it('should join a second close of the same tab to the one open ask', async () => {
    const asks = { current: null as ((request: CloseAskRequest) => Promise<boolean>) | null };
    const page = await mount(<Probe asks={asks} />);
    const answers: boolean[] = [];
    await interact(() => {
      void asks.current?.(REQUEST).then(value => answers.push(value));
      void asks.current?.(REQUEST).then(value => answers.push(value));
    });
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await press('[data-close-ask-close]');
    expect(answers).toEqual([true, true]);
    await page.unmount();
  });

  it('should close at once, with no dialog, when the device setting is off', async () => {
    writeAskBeforeClosing('off');
    const asks = { current: null as ((request: CloseAskRequest) => Promise<boolean>) | null };
    const page = await mount(<Probe asks={asks} />);
    let answer: boolean | undefined;
    await interact(() => {
      void asks.current?.(REQUEST).then(value => {
        answer = value;
      });
    });
    expect(answer).toBe(true);
    expect(dialog()).toBeNull();
    await page.unmount();
  });

  it('should keep it on Escape', async () => {
    const asks = { current: null as ((request: CloseAskRequest) => Promise<boolean>) | null };
    const page = await mount(<Probe asks={asks} />);
    let answer: boolean | undefined;
    await interact(() => {
      void asks.current?.(REQUEST).then(value => {
        answer = value;
      });
    });
    await interact(() => {
      dialog()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(answer).toBe(false);
    await page.unmount();
  });
});
