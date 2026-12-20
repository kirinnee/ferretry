import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { DurianWarmupHost, WARMUP_DEADLINE_MS, warmAtIdle } from '../../../../app/hypermedia/durian-warmup-host.ts';
import { warmDurianReader } from '../../../../app/hypermedia/use-durian-reading.ts';

ensureDom();

/**
 * THE DURIAN WORKER, WARMED AT IDLE (`durian-warmup-host.ts`): Work text is read in the chat's worker, so the app starts it in an
 * idle moment, never for a reader who asked to save data, and never more than once.
 */

describe('warming at idle', () => {
  it('asks the browser for an idle moment, with a deadline, and warms when it comes; cancelling takes the request back', () => {
    const asked: Array<{ timeout: number | undefined }> = [];
    const cancelled: number[] = [];
    let warmed = 0;
    let run: () => void = () => undefined;
    const stop = warmAtIdle(
      {
        requestIdleCallback: (callback, options) => {
          run = callback;
          asked.push({ timeout: options?.timeout });
          return 7;
        },
        cancelIdleCallback: handle => {
          cancelled.push(handle);
        },
      },
      () => {
        warmed += 1;
      },
    );
    expect(asked).toEqual([{ timeout: WARMUP_DEADLINE_MS }]);
    expect(warmed).toBe(0);
    run();
    expect(warmed).toBe(1);
    stop?.();
    expect(cancelled).toEqual([7]);
  });

  it('copes with a browser that cannot cancel an idle callback', () => {
    const stop = warmAtIdle({ requestIdleCallback: () => 1 }, () => undefined);
    expect(() => stop?.()).not.toThrow();
  });

  it('falls back to a timer where there is no idle callback, and a cancelled timer never warms', async () => {
    let warmed = 0;
    const stop = warmAtIdle({}, () => {
      warmed += 1;
    });
    stop?.();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(warmed).toBe(0);
  });

  it('warms nothing for a reader who asked to save data', () => {
    let warmed = 0;
    const stop = warmAtIdle(
      {
        navigator: { connection: { saveData: true } },
        requestIdleCallback: callback => {
          callback();
          return 1;
        },
      },
      () => {
        warmed += 1;
      },
    );
    expect(stop).toBeUndefined();
    expect(warmed).toBe(0);
  });

  it('warms when the reader did not ask to save data', () => {
    let warmed = 0;
    warmAtIdle(
      {
        navigator: { connection: { saveData: false } },
        requestIdleCallback: callback => {
          callback();
          return 1;
        },
      },
      () => {
        warmed += 1;
      },
    );
    expect(warmed).toBe(1);
  });
});

describe('the host', () => {
  let view: Mounted | null = null;
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  it('draws nothing, and starts the page’s worker reader at idle (a start that finds no worker is plain text, never an error)', async () => {
    view = await mount(<DurianWarmupHost />);
    expect(view.container.innerHTML).toBe('');
    await interact(async () => undefined);
    // The module-level warm-up is safe to call again: it is a no-op while a worker is starting or running.
    expect(() => warmDurianReader()).not.toThrow();
  });
});
