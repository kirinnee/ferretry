/** "Seen by" names follow new runtimes: a runtime that appears after the first read is named once the machine says so. */
import { describe, expect, it } from 'bun:test';
import { interact, keepsAnswers, mount, settleUntil } from '@ferretry/app/testing';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { RuntimeCatalogSchema, RuntimesChanged, type RuntimeView } from '@ferretry/plugin-runtimes/contract';
import { useRuntimeNames } from '../../../app/lib/runtime-names.ts';

const runtime = (wrapper: string): RuntimeView => ({
  id: `rt-${wrapper}`,
  name: wrapper,
  wrapper,
  harness: 'claude-code',
  credential: { id: `login-${wrapper}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: {
    harness: 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
});
const catalog = (...runtimes: RuntimeView[]) => RuntimeCatalogSchema.parse({ format: 'present', runtimes });

it('the names read before stand at once when the page is opened again, and the machine is asked behind them', async () => {
  const asked: string[] = [];
  let isAway = false;
  const client = {
    call: (async (route: string) => {
      asked.push(route);
      if (isAway) return await new Promise(() => undefined);
      return route === 'GET /v1/runtimes' ? catalog(runtime('box')) : { logins: [] };
    }) as never,
    subscribe: (() => () => undefined) as never,
  };
  keepsAnswers(client);
  function Probe() {
    return <p data-probe="">{[...useRuntimeNames(client).keys()].join(',') || 'none'}</p>;
  }
  const names = (): string | null | undefined => document.querySelector('[data-probe]')?.textContent;
  const first = await mount(<Probe />);
  await settleUntil(() => names() === 'box', 'the first names', interact);
  await first.unmount();
  const before = asked.length;
  isAway = true;
  const again = await mount(<Probe />);
  await settleUntil(() => names() === 'box', 'the names read before', interact);
  expect(asked.length).toBeGreaterThan(before);
  await again.unmount();
});

describe('useRuntimeNames: an event during the first read', () => {
  const held = (later: () => unknown) => {
    let release: () => void = () => undefined;
    const open = new Promise<void>(resolve => (release = resolve));
    let asked = 0;
    const heard = new Map<string, (payload: unknown) => void>();
    const client = {
      call: (async (route: string) => {
        if (route !== 'GET /v1/runtimes') throw new Error('no logins');
        asked += 1;
        if (asked === 1) {
          await open;
          return catalog(runtime('box'));
        }
        const answer = later();
        if (answer instanceof Error) throw answer;
        return answer;
      }) as never,
      subscribe: ((event: { name: string }, listener: (payload: unknown) => void) => {
        heard.set(event.name, listener);
        return () => undefined;
      }) as never,
    };
    return {
      client,
      moved: () =>
        interact(async () => heard.get(RuntimesChanged.name)?.({ runtimes: ['desk'], profiles: [], modelSets: [] })),
      releaseFirst: () =>
        interact(async () => {
          release();
          await new Promise(resolve => setTimeout(resolve, 10));
        }),
      asked: () => asked,
    };
  };
  const shown = (): string | null | undefined => document.querySelector('[data-probe]')?.textContent;

  it('the event read FAILS while the first is on its way: the first names are still drawn (red before: they were thrown away)', async () => {
    const run = held(() => new Error('relay dropped'));
    function Probe() {
      return <p data-probe="">{[...useRuntimeNames(run.client).keys()].join(',') || 'none'}</p>;
    }
    const view = await mount(<Probe />);
    await settleUntil(() => run.asked() === 1, 'the first read is asked', interact);
    await run.moved();
    await settleUntil(() => run.asked() === 2, 'the event read is asked', interact);
    await run.releaseFirst();
    await settleUntil(() => shown() === 'box', 'the first names', interact);
    await view.unmount();
  });

  it('the event read answers FIRST: its names stand, and the older first answer never lands over them', async () => {
    const run = held(() => catalog(runtime('box'), runtime('desk')));
    function Probe() {
      return <p data-probe="">{[...useRuntimeNames(run.client).keys()].join(',') || 'none'}</p>;
    }
    const view = await mount(<Probe />);
    await settleUntil(() => run.asked() === 1, 'the first read is asked', interact);
    await run.moved();
    await settleUntil(() => shown() === 'box,desk', 'the event names', interact);
    await run.releaseFirst();
    expect(shown()).toBe('box,desk');
    await view.unmount();
  });
});

describe('useRuntimeNames follows the machine', () => {
  it('names a runtime that appears later, on a runtimes event or a login event, but not on a login status', async () => {
    let now = catalog(runtime('box'));
    const heard = new Map<string, (payload: unknown) => void>();
    const calls: { route: string; init: unknown }[] = [];
    const client = {
      call: (async (route: string, init?: unknown) => {
        calls.push({ route, init });
        if (route === 'GET /v1/runtimes') return now;
        throw new Error('no logins');
      }) as never,
      subscribe: ((event: { name: string }, listener: (payload: unknown) => void) => {
        heard.set(event.name, listener);
        return () => undefined;
      }) as never,
    };
    function Probe() {
      return <p data-probe="">{[...useRuntimeNames(client).keys()].join(',') || 'none'}</p>;
    }
    const view = await mount(<Probe />);
    await settleUntil(() => document.querySelector('[data-probe]')?.textContent === 'box', 'the first read', interact);
    const reads = () => calls.filter(call => call.route === 'GET /v1/runtimes').length;
    expect(reads()).toBe(1);
    now = catalog(runtime('box'), runtime('desk'));
    // A login's status comes often and changes no word here.
    await interact(async () => heard.get(LoginChanged.name)?.({ loginId: 'login-desk', change: 'status' }));
    expect(reads()).toBe(1);
    await interact(async () => heard.get(RuntimesChanged.name)?.({ runtimes: ['desk'], profiles: [], modelSets: [] }));
    await settleUntil(
      () => document.querySelector('[data-probe]')?.textContent === 'box,desk',
      'the new runtime',
      interact,
    );
    expect(reads()).toBe(2);
    // The background read is quiet.
    expect(calls.filter(call => call.route === 'GET /v1/runtimes')[1]?.init).toMatchObject({ quiet: true });
    await view.unmount();
  });
});
