/**
 * GIT ACCOUNTS ON A COMPUTER'S FIRST PAGE (`home.needs`): one line per GitHub account GitHub no longer accepts, only while Agenda is off
 * (with it on, Agenda draws the notice), and the answer the page gets: reading, none, some, could not check, refused.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { DaemonCallError, NeedsBoard, useNeedsTotal, type ViewPlace } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { SignedOutPanel } from '../../../app/features/home/signed-out-panel.tsx';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const AT = '2026-12-22T10:00:00.000Z';
const account = (login: string, over = {}) => ({
  id: `github-${String(login.length)}`,
  provider: 'github',
  host: 'github.com',
  hostUserId: String(login.length),
  login,
  scopes: [],
  keys: {},
  createdAt: AT,
  ...over,
});
const Total = () => {
  const { count, reading, failed } = useNeedsTotal();
  return <output data-total={`${String(count)}|${reading ? 'reading' : 'read'}|${failed.join(',')}`} />;
};
const draw = async (answer: () => Promise<unknown>, provided: Record<string, unknown> = {}) => {
  const asked: string[] = [];
  const client = {
    call: (route: string) => {
      asked.push(route);
      return answer();
    },
  } as never as PluginClient;
  mounted = await mount(
    <WithAppHooks provided={provided}>
      <NeedsBoard>
        <Total />
        <SignedOutPanel client={client} />
      </NeedsBoard>
    </WithAppHooks>,
  );
  for (let turn = 0; turn < 4; turn += 1)
    await interact(async () => void (await new Promise(resolve => setImmediate(resolve))));
  const root = mounted.container;
  return {
    asked,
    total: root.querySelector('[data-total]')?.getAttribute('data-total'),
    titles: [...root.querySelectorAll('.fy-need__title')].map(each => each.textContent),
  };
};

describe('GitHub accounts on the first page', () => {
  it('is one line for the account GitHub refuses, and none for the others', async () => {
    const view = await draw(async () => [account('kirin', { signedOut: { at: AT, told: true } }), account('other')]);
    expect(view.titles).toEqual(['GitHub · kirin is signed out']);
    expect(view.total).toBe('1|read|');
  });

  it('is a sure none when every account works, and when this device may not read them', async () => {
    expect((await draw(async () => [account('kirin')])).total).toBe('0|read|');
    await mounted?.unmount();
    const no = new DaemonCallError(403, 'grant_denied', 'no');
    expect((await draw(async () => await Promise.reject(no))).total).toBe('0|read|');
  });

  it('says it could not check, never none, when the read broke', async () => {
    const broke = new DaemonCallError(500, 'internal', 'it broke');
    expect((await draw(async () => await Promise.reject(broke))).total).toBe('0|read|GitHub accounts');
  });
});

describe('a link that was down for a moment, and a change that was heard', () => {
  const place = (online: boolean): ViewPlace => ({
    daemon: 'd1',
    machine: 'laptop',
    online,
    authority: () => ({ kind: 'open' }),
    authorityOf: () => ({ kind: 'open' }),
    press: act => act(),
  });
  const opened = async () => {
    const waiting: ((answer: unknown) => void)[] = [];
    let changed: () => void = () => undefined;
    const client = {
      call: () => new Promise(resolve => void waiting.push(resolve)),
      subscribe: (_event: unknown, run: () => void) => {
        changed = run;
        return () => undefined;
      },
    } as never as PluginClient;
    let set: (online: boolean) => void = () => undefined;
    const Page = () => {
      const [online, setOnline] = useState(true);
      set = setOnline;
      return (
        <WithViewPlace place={place(online)}>
          <WithAppHooks provided={{}}>
            <NeedsBoard>
              <Total />
              <SignedOutPanel client={client} />
            </NeedsBoard>
          </WithAppHooks>
        </WithViewPlace>
      );
    };
    mounted = await mount(<Page />);
    const settle = async () => {
      for (let turn = 0; turn < 5; turn += 1)
        await interact(async () => void (await new Promise(resolve => setImmediate(resolve))));
    };
    await settle();
    return {
      waiting,
      hear: () => changed(),
      settle,
      answer: async (at: number, accounts: readonly unknown[]) => {
        await interact(async () => waiting[at]?.(accounts));
        await settle();
      },
      drop: async () => {
        await interact(async () => set(false));
        await interact(async () => new Promise(resolve => setTimeout(resolve, 5)));
        await interact(async () => set(true));
        await settle();
      },
      total: () => mounted?.container.querySelector('[data-total]')?.getAttribute('data-total'),
    };
  };

  it('reads again after the gap, though it answered a second ago', async () => {
    const page = await opened();
    await page.answer(0, []);
    expect(page.total()).toBe('0|read|');
    await page.drop();
    expect(page.waiting).toHaveLength(2);
    expect(page.total()).toBe('0|reading|');
    await page.answer(1, [account('kirin', { signedOut: { at: AT, told: true } })]);
    expect(page.total()).toBe('1|read|');
  });

  it('lets a read that was out through the gap land nowhere', async () => {
    const page = await opened();
    await page.drop();
    expect(page.waiting).toHaveLength(2);
    await page.answer(1, [account('kirin', { signedOut: { at: AT, told: true } })]);
    await page.answer(0, []);
    expect(page.total()).toBe('1|read|');
  });

  it('keeps a change it heard when the tab is shown again before the read that change asked for', async () => {
    const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
    const due = new Map<number, () => void>();
    const page = await opened();
    await page.answer(0, []);
    try {
      globalThis.setTimeout = ((run: () => void) => {
        due.set(due.size + 1, run);
        return due.size;
      }) as never;
      globalThis.clearTimeout = ((id: number) => void due.delete(id)) as never;
      page.hear();
      expect(due.size).toBe(1);
      await interact(async () => void document.dispatchEvent(new Event('visibilitychange')));
      await page.settle();
      expect(due.size).toBe(1);
    } finally {
      globalThis.setTimeout = real.set;
      globalThis.clearTimeout = real.clear;
    }
    for (const run of due.values()) run();
    await page.settle();
    expect(page.waiting).toHaveLength(2);
  });
});

describe('Agenda going on and off while the page is open', () => {
  it('reads again when Agenda goes off, though the read before it ended while Agenda was on', async () => {
    const waiting: ((answer: unknown) => void)[] = [];
    const client = { call: () => new Promise(resolve => void waiting.push(resolve)) } as never as PluginClient;
    let setOn: (on: boolean) => void = () => undefined;
    const Page = () => {
      const [on, set] = useState(false);
      setOn = set;
      return (
        <WithAppHooks provided={on ? { 'ferrets.needs-you': {} } : {}}>
          <NeedsBoard>
            <Total />
            <SignedOutPanel client={client} />
          </NeedsBoard>
        </WithAppHooks>
      );
    };
    mounted = await mount(<Page />);
    const settle = async () => {
      for (let turn = 0; turn < 5; turn += 1)
        await interact(async () => void (await new Promise(resolve => setImmediate(resolve))));
    };
    await interact(async () => setOn(true));
    await interact(async () => waiting.shift()?.([]));
    await interact(async () => setOn(false));
    await settle();
    waiting.shift()?.([]);
    await settle();
    expect(mounted.container.querySelector('[data-total]')?.getAttribute('data-total')).toBe('0|read|');
  });
});
