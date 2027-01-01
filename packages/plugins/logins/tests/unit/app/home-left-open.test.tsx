import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { noteClientDaemon } from '@ferretry/app/testing';
import { HomeLeftPanel } from '../../../app/home/home-left-panel.tsx';
import { HomePausedPanel } from '../../../app/home/home-paused-panel.tsx';
import { HomeSignedOutPanel } from '../../../app/home/home-signed-out-panel.tsx';
import { HomeLogins } from '../../../app/lib/home-logins-store.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';

// HOME'S STATUS CARD, left open: it follows the computer by the same rule as Status and the pages of Logins.

const MIN = 60_000;
const START = Date.parse('2026-10-13T08:00:00.000Z');
const real = globalThis.setInterval;
let looks: (() => void)[] = [];
beforeEach(() => {
  looks = [];
  globalThis.setInterval = ((look: () => void, every: number) => {
    if (every !== 30_000) return real(look, every);
    looks.push(look);
    return 0;
  }) as never;
});
afterEach(() => {
  globalThis.setInterval = real;
  Reflect.deleteProperty(document, 'visibilityState');
});

const settle = () => interact(() => new Promise(resolve => setTimeout(resolve, 15)));

/** The whole of Home's places of Logins over one store; `used` is what the computer holds of the week. */
const home = async (only: 'all' | 'needs' = 'all') => {
  const world = { at: START, used: 40, reads: 0, down: false };
  const client = scripted({
    'GET /v1/logins': () => {
      world.reads += 1;
      if (world.down) throw new Error('down');
      return loginList(
        login({
          id: 'a',
          store: 'ferretry',
          usage: {
            fiveHour: {},
            weekly: { usedPercent: world.used, resetsAt: new Date(START + 2_880 * MIN).toISOString() as never },
          },
        }),
      );
    },
  }) as never;
  noteClientDaemon(client, 'alpha');
  const environment = {
    now: () => world.at,
    schedule: (run: () => void) => {
      const handle = setTimeout(run, 0);
      return () => clearTimeout(handle);
    },
  };
  const store = new HomeLogins(client, environment, undefined);
  const view = await mount(
    <>
      {only === 'all' ? <HomeLeftPanel client={client} now={() => world.at} store={store} /> : null}
      <HomeSignedOutPanel client={client} store={store} />
      <HomePausedPanel client={client} store={store} />
    </>,
  );
  await settle();
  return {
    world,
    text: () => view.container.textContent ?? '',
    pass: async (ms: number) => {
      world.at += ms;
      await interact(() => {
        for (const look of looks) look();
      });
      await settle();
      return world.reads;
    },
    tab: async (state: 'visible' | 'hidden') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
      await settle();
      return world.reads;
    },
    unmount: () => view.unmount(),
  };
};

describe('Home’s Status card, left open', () => {
  it('shows a new number two minutes later with no reload, by one request for all of Home', async () => {
    const page = await home();
    expect(page.text()).toContain('60%');
    page.world.used = 75;
    expect(await page.pass(2 * MIN - 1)).toBe(1);
    expect(await page.pass(1)).toBe(2);
    expect(page.text()).toContain('25%');
    expect(page.text()).not.toContain('60%');
    await page.unmount();
  });

  it('with the computer away keeps the number and asks once a minute', async () => {
    const page = await home();
    page.world.down = true;
    expect(await page.pass(2 * MIN)).toBe(2);
    expect(page.text()).toContain('60%');
    expect(await page.pass(30_000)).toBe(2);
    expect(await page.pass(30_000)).toBe(3);
    page.world.down = false;
    page.world.used = 75;
    expect(await page.pass(MIN)).toBe(4);
    expect(page.text()).toContain('25%');
    await page.unmount();
  });

  it('asks nothing while the tab is hidden, and once, not twice, when it is shown again', async () => {
    const page = await home();
    await page.tab('hidden');
    expect(await page.pass(20 * MIN)).toBe(1);
    expect(await page.tab('visible')).toBe(2);
    await page.unmount();
  });

  it('only the card with numbers has a timer: whoever else holds the store, a chat too, asks nothing by itself', async () => {
    const page = await home('needs');
    expect(looks).toHaveLength(0);
    expect(await page.pass(20 * MIN)).toBe(1);
    await page.unmount();
  });
});
