import { routeTable, ScreenHrefProvider } from '@ferretry/app';
import {
  deviceViewHarness,
  forgetInstallAnswer,
  interact,
  type Mounted,
  mount,
  RouterProvider,
} from '@ferretry/app/testing';
import { afterEach, describe, expect, it } from 'bun:test';
import { EndPage } from '../../../app/features/setup-flow/end-page.tsx';

/**
 * "INSTALL FERRETRY" on the setup's last page: one small section, no page of its own. Only on a phone, and only where the browser can
 * do it (Install and Skip) or on iOS (where to tap, and Got it); never when installed or put away before. Any answer puts it away for good.
 */

const KEY = 'fy-install-dismissed-v1';
const widthOf = Object.getOwnPropertyDescriptor(window, 'innerWidth');
const setWidth = (width: number): void => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
};

const held = (
  platform: 'browser' | 'ios' | 'installed',
  canPrompt: boolean,
  outcome: 'accepted' | 'dismissed' = 'accepted',
) => {
  const calls = { prompted: 0 };
  const state = { platform, canPrompt };
  return {
    calls,
    holder: {
      subscribe: () => () => {},
      snapshot: () => state,
      prompt: async () => {
        calls.prompted += 1;
        return outcome;
      },
    },
  };
};

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  if (widthOf !== undefined) Object.defineProperty(window, 'innerWidth', widthOf);
  globalThis.localStorage?.removeItem(KEY);
  forgetInstallAnswer();
});

const draw = async (install: ReturnType<typeof held>['holder']) => {
  const { Harness } = deviceViewHarness({ plugin: 'onboarding', fragments: [], install });
  view = await mount(
    <Harness>
      <ScreenHrefProvider href={(daemon, plugin, id) => `/d/${daemon}/${plugin}/${id}`}>
        <RouterProvider>
          <EndPage daemon="fy_daemon_a" onBack={undefined} summary={[]} />
        </RouterProvider>
      </ScreenHrefProvider>
    </Harness>,
  );
};
const offer = (): HTMLElement | null => view?.container.querySelector('[data-flow-end-offer="install"]') ?? null;
const buttons = (): string[] => [...(offer()?.querySelectorAll('button') ?? [])].map(b => b.textContent ?? '');
const press = async (attribute: string): Promise<void> => {
  const target = offer()?.querySelector<HTMLElement>(`button[${attribute}]`);
  if (target === null || target === undefined) throw new Error(`no button ${attribute}`);
  await interact(() => target.click());
};

describe('the install section of the last page', () => {
  it('on a phone where the browser can do it: the heading, one line, Install and Skip', async () => {
    setWidth(390);
    await draw(held('browser', true).holder);
    expect(offer()?.querySelector('h2')?.textContent).toBe('Install Ferretry');
    expect(offer()?.textContent).toContain('Open it from your home screen, full screen.');
    expect(buttons()).toEqual(['Install', 'Skip']);
  });

  it('on an iPhone or iPad: where to tap and one Got it, no Install button', async () => {
    setWidth(390);
    await draw(held('ios', false).holder);
    expect(offer()?.textContent).toContain('Tap Share, then Add to Home Screen.');
    expect(buttons()).toEqual(['Got it']);
  });

  it('never on a desktop, an installed app, a browser that cannot do it, or a device that put it away before', async () => {
    setWidth(1280);
    await draw(held('browser', true).holder);
    expect(offer()).toBeNull();
    await view?.unmount();
    setWidth(390);
    for (const holder of [held('installed', false).holder, held('browser', false).holder]) {
      await draw(holder);
      expect(offer()).toBeNull();
      await view?.unmount();
    }
    globalThis.localStorage.setItem(KEY, '1');
    forgetInstallAnswer();
    await draw(held('browser', true).holder);
    expect(offer()).toBeNull();
  });

  it('Skip puts it away for good, under the key the old floating line used', async () => {
    setWidth(390);
    await draw(held('browser', true).holder);
    await press('data-install-dismiss');
    expect(offer()).toBeNull();
    expect(globalThis.localStorage.getItem(KEY)).toBe('1');
  });

  it('Install opens the browser’s own dialog once; a No there is never again', async () => {
    setWidth(390);
    const browser = held('browser', true, 'dismissed');
    await draw(browser.holder);
    await press('data-install-accept');
    expect(browser.calls.prompted).toBe(1);
    expect(offer()).toBeNull();
    expect(globalThis.localStorage.getItem(KEY)).toBe('1');
  });

  it('Got it on iOS puts it away for good', async () => {
    setWidth(390);
    await draw(held('ios', false).holder);
    await press('data-install-dismiss');
    expect(offer()).toBeNull();
    expect(globalThis.localStorage.getItem(KEY)).toBe('1');
  });
});

describe('the one plain line about automatic moves on the last page', () => {
  it('stands with no press, says ferrets may move to the logins by themselves and links the login page, and holds no switch or question', async () => {
    setWidth(1280);
    await draw(held('installed', false).holder);
    const line = view?.container.querySelector('[data-flow-end-moves]');
    expect(line?.textContent).toBe("Ferrets may move to your logins by themselves. Turn it off on the login's page.");
    expect(line?.querySelector('a')?.getAttribute('href')).toBe('/d/fy_daemon_a/settings/logins/logins');
    expect(line?.querySelectorAll('button, input, [role="switch"]').length).toBe(0);
    expect(view?.container.querySelectorAll('[data-flow-end-moves]').length).toBe(1);
  });

  it("leads to a route the app has: the link's target, read by the app's own route table, is the Logins tab of Settings on this machine", async () => {
    setWidth(1280);
    await draw(held('installed', false).holder);
    const target = view?.container.querySelector('[data-flow-end-moves-link]')?.getAttribute('href');
    expect(target).toBeString();
    // The same address the Agenda's ways use, and the one the app's own walks open (Settings › Logins, tab "logins").
    expect(routeTable([]).parse(target ?? '')).toEqual({
      kind: 'daemon-settings',
      daemon: 'fy_daemon_a',
      tab: 'logins',
      tabId: 'logins',
    });
  });
});
