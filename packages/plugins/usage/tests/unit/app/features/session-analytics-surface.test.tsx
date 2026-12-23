import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { AnalyticsResponse } from '../../../../contract/index.ts';
import type { ReactElement } from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';

import type { AnalyticsRequest } from '../../../../app/features/analytics/analytics-custom-query.tsx';
import {
  type SessionAnalyticsRequest,
  SessionAnalyticsSurface,
  sessionAnalyticsLinkQuery,
} from '../../../../app/features/analytics/session-analytics-surface.tsx';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { InsightsChanged } from '../../../../contract/index.ts';
import { fakeClient } from '../support/client.ts';
import { ownDomAtAppOrigin } from '../support/dom.ts';
import { daemonConnection } from '../support/shell.ts';
import { daemonSessionScope } from '../support/shell.ts';
import { render, RouterProvider, run, runAsync } from '@ferretry/app/testing';
import { DaemonResponseError } from '../support/shell.ts';
import { rawResponse, rawRow } from '../support/analytics-rows.ts';

/** The reads these suites inject are their own; a call that reached this client is a failure. */
const noClient = fakeClient({});

const renderers: ReactTestRenderer[] = [];
beforeEach(ownDomAtAppOrigin);

afterEach(() => {
  act(() => {
    for (const renderer of renderers) renderer.unmount();
  });
  renderers.length = 0;
});
const mount = (element: ReactElement): ReactTestRenderer => {
  const renderer = render(element);
  renderers.push(renderer);
  return renderer;
};
const settle = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) await runAsync(async () => await Promise.resolve());
};
const textOf = (node: unknown): string => {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node !== null && typeof node === 'object' && 'children' in node)
    return textOf((node as { children: unknown }).children);
  return '';
};
const text = (renderer: ReactTestRenderer): string => textOf(renderer.toJSON());

const daemonA = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 'token-a' });
const daemonB = daemonConnection({ daemonId: 'daemon-b', baseUrl: 'https://b.example.test', deviceId: 'token-b' });
const scope = daemonSessionScope(daemonA, 'root');

const ROOT = rawRow({
  id: 'root',
  tree: 'root',
  equivalentApiCostUsdMicros: 43_510_000,
  tokens: 10_800_000,
  inputTokens: 840,
  cachedInputTokens: 160,
  contextEndPercent: 62,
  turns: 41,
});
const TREE = [
  ROOT,
  rawRow({ id: 'a', tree: 'root', parent: 'root', equivalentApiCostUsdMicros: 37_000_000 }),
  rawRow({ id: 'b', tree: 'root', parent: 'a', model: 'claude-sonnet-5-5', equivalentApiCostUsdMicros: 5_400_000 }),
  rawRow({ id: 'c', tree: 'root', parent: 'root', equivalentApiCostUsdMicros: null }),
];

const scoped =
  (rows: readonly (typeof ROOT)[], calls: string[] = []): SessionAnalyticsRequest =>
  async (_daemon, target, query) => {
    calls.push(`${target.sessionId}:${query}`);
    return rawResponse(
      rows.filter(row => row.id === target.sessionId),
      query,
    );
  };
const fleet =
  (rows: readonly (typeof ROOT)[], calls: string[] = [], truncated = false): AnalyticsRequest =>
  async (_daemon, query) => {
    calls.push(query ?? '');
    return rawResponse(rows, query, truncated);
  };

/** A client that hears events, and answers the registry from `registry()`. */
const hearingFor = (registry: () => { state: string }) => {
  const base = fakeClient({
    'GET /v1/ferrets/:ferretId': () => ({ id: 'root', name: 'Marin', ...registry() }),
    'GET /v1/usage/cost': { v: 1 },
  });
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const client = Object.assign(base, {
    subscribe: (event: { readonly name: string }, listener: (payload: unknown) => void) => {
      const set = listeners.get(event.name) ?? new Set();
      set.add(listener);
      listeners.set(event.name, set);
      return () => set.delete(listener);
    },
  });
  return {
    client,
    emit: (event: { readonly name: string }, payload: unknown) =>
      run(() => {
        for (const listener of [...(listeners.get(event.name) ?? [])]) listener(payload);
      }),
  };
};

describe('SessionAnalyticsSurface', () => {
  it('answers this session and with children first, then the model split and context facts', async () => {
    const calls: string[] = [];
    const renderer = mount(
      <SessionAnalyticsSurface
        connection={daemonA}
        client={noClient}
        scope={scope}
        requestAnalytics={scoped(TREE, calls)}
        requestFleetAnalytics={fleet(TREE, calls)}
      />,
    );
    expect(text(renderer)).toContain("Reading this session's cost");
    await settle();
    expect(calls).toEqual(['root:{id="root"}', '{tree=="root"}']);
    const output = text(renderer);
    expect(output).toContain('This session$43.51');
    expect(output).toContain('10.8M tokens');
    expect(output).toContain('With children$85.91');
    expect(output).toContain('1 unpriced');
    expect(output).toContain('3 children');
    expect(output).toContain('Context at 62% · 41 turns · cache reads 16%');
    expect(output).not.toContain('sum by');
    const rows = renderer.root.findAll(node => node.type === 'li' && node.props['data-cost-row'] !== undefined);
    expect(rows.map(row => row.props['data-cost-row'])).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'unpriced']);
    const link = renderer.root.find(node => node.type === 'a' && node.props['data-open-analytics'] === '');
    expect(link.props.href).toBe(`/d/daemon-a/insights/query?q=${encodeURIComponent('sum by (model) {tree=="root"}')}`);
    expect(renderer.root.findByProps({ 'aria-label': 'Session cost' }).props['data-session-cost']).toBe('ready');
  });

  it('says an unpriced, childless session is unpriced and marks a truncated tree', async () => {
    const lone = rawRow({
      id: 'root',
      equivalentApiCostUsdMicros: null,
      tokens: null,
      contextEndPercent: null,
      turns: null,
      inputTokens: null,
    });
    const renderer = mount(
      <SessionAnalyticsSurface
        connection={daemonA}
        client={noClient}
        scope={scope}
        requestAnalytics={scoped([lone])}
        requestFleetAnalytics={fleet([lone], [], true)}
      />,
    );
    await settle();
    const output = text(renderer);
    expect(output).toContain('This sessionUnpriced');
    expect(output).toContain('Tokens not counted');
    expect(output).toContain('0+ children');
    expect(output).not.toContain('Context at');
    expect(sessionAnalyticsLinkQuery(lone)).toBe('sum by (model) {tree=="root"}');
  });

  it('counts one child in the singular and survives a tree answer that is not rows', async () => {
    const renderer = mount(
      <SessionAnalyticsSurface
        connection={daemonA}
        client={noClient}
        scope={scope}
        requestAnalytics={scoped([ROOT])}
        requestFleetAnalytics={async (_daemon, query) =>
          ({
            ...rawResponse([], query),
            kind: 'aggregate',
            aggregation: 'sum',
            parsed: { aggregation: 'sum', groupBy: [], matchers: [] },
            results: [],
          }) as AnalyticsResponse
        }
      />,
    );
    await settle();
    expect(text(renderer)).toContain('0 children');
    const one = mount(
      <SessionAnalyticsSurface
        connection={daemonA}
        client={noClient}
        scope={scope}
        requestAnalytics={scoped([ROOT])}
        requestFleetAnalytics={fleet([ROOT, TREE[1]!])}
      />,
    );
    await settle();
    expect(text(one)).toContain('1 child');
  });

  it('says a session that is not indexed yet is not counted, and still links to Analytics', async () => {
    const renderer = mount(
      <SessionAnalyticsSurface
        connection={daemonA}
        client={noClient}
        scope={scope}
        requestAnalytics={scoped([])}
        requestFleetAnalytics={fleet([])}
      />,
    );
    await settle();
    expect(text(renderer)).toContain('Not counted yet');
    const link = renderer.root.find(node => node.type === 'a' && node.props['data-open-analytics'] === '');
    expect(link.props.href).toContain(encodeURIComponent('{tree=="root"}'));
  });

  describe('a ferret that is not in the index', () => {
    const FERRET = 'GET /v1/ferrets/:ferretId';
    const notCounted = (client: ReturnType<typeof fakeClient>, opened: unknown[] = []) =>
      mount(
        <SessionAnalyticsSurface
          connection={daemonA}
          client={client}
          scope={scope}
          requestAnalytics={scoped([])}
          requestFleetAnalytics={fleet([])}
          openTime={target => opened.push(target)}
          timePlaced
        />,
      );

    it('says a RUNNING ferret is still running, that its cost comes when it ends and that Time counts live', async () => {
      for (const state of ['starting', 'working', 'idle']) {
        const client = fakeClient({ [FERRET]: { id: 'root', name: 'Marin', state } });
        const renderer = notCounted(client);
        await settle();
        expect(text(renderer)).toContain(
          'This ferret is still running. Its cost comes here when it ends. Time counts live.',
        );
        expect(text(renderer)).not.toContain('Not counted yet');
        expect(client.calls.map(call => [call.route, call.params])).toEqual([[FERRET, { ferretId: 'root' }]]);
      }
    });

    it('opens the Time of the SAME ferret on the SAME machine from a link that is at least 44 px', async () => {
      const opened: unknown[] = [];
      const renderer = notCounted(fakeClient({ [FERRET]: { id: 'root', name: 'Marin', state: 'working' } }), opened);
      await settle();
      const link = renderer.root.find(node => node.type === 'button' && node.props['data-open-time'] === '');
      expect(link.props.className).toContain('min-h-[44px]');
      run(() => link.props.onClick());
      expect(opened).toEqual([{ daemon: 'daemon-a', ferret: 'root' }]);
    });

    it('says an ENDED ferret that is not indexed yet comes with the next read, and offers no Time link', async () => {
      const renderer = notCounted(fakeClient({ [FERRET]: { id: 'root', name: 'Marin', state: 'stopped' } }));
      await settle();
      expect(text(renderer)).toContain('Not counted yet. It comes with the next read.');
      expect(text(renderer)).not.toContain('still running');
      expect(renderer.root.findAll(node => node.props['data-open-time'] === '')).toHaveLength(0);
    });

    it('claims neither state when the registry cannot be read or answers a state it does not know', async () => {
      for (const client of [
        fakeClient({}),
        fakeClient({ [FERRET]: { id: 'root', state: 'dreaming' } }),
        fakeClient({ [FERRET]: {} }),
      ]) {
        const renderer = notCounted(client);
        await settle();
        expect(text(renderer)).toContain('Not counted yet. Whether this ferret is still running could not be read.');
        expect(text(renderer)).not.toContain('still running. Its cost');
        expect(text(renderer)).not.toContain('comes with the next read');
        expect(renderer.root.findAll(node => node.props['data-open-time'] === '')).toHaveLength(0);
      }
    });

    it('reads the registry only for a ferret the index does not have', async () => {
      const client = fakeClient({ [FERRET]: { id: 'root', state: 'working' } });
      mount(
        <SessionAnalyticsSurface
          connection={daemonA}
          client={client}
          scope={scope}
          requestAnalytics={scoped([ROOT])}
          requestFleetAnalytics={fleet([ROOT])}
        />,
      );
      await settle();
      expect(client.calls).toEqual([]);
    });
  });

  describe('reading again', () => {
    const FERRET = 'GET /v1/ferrets/:ferretId';
    const pause = async (ms = 40): Promise<void> => {
      await runAsync(async () => await new Promise<void>(resolve => setTimeout(resolve, ms)));
    };
    /** A client that hears events: `emit` plays one, `listening` counts the listeners left. */
    const hearing = (registry: { state: string }) => {
      const base = fakeClient({ [FERRET]: () => ({ id: 'root', name: 'Marin', state: registry.state }) });
      const listeners = new Map<string, Set<(payload: unknown) => void>>();
      const client = Object.assign(base, {
        subscribe: (event: { readonly name: string }, listener: (payload: unknown) => void) => {
          const set = listeners.get(event.name) ?? new Set();
          set.add(listener);
          listeners.set(event.name, set);
          return () => set.delete(listener);
        },
      });
      return {
        client,
        emit: (event: { readonly name: string }, payload: unknown) =>
          run(() => {
            for (const listener of [...(listeners.get(event.name) ?? [])]) listener(payload);
          }),
        listening: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
      };
    };
    const changed = (ferret: string) => ({ ferret, generation: 1 });
    const world = () => {
      const registry = { state: 'working' };
      let rows: (typeof ROOT)[] = [];
      const asked: string[] = [];
      const heard = hearing(registry);
      const element = (
        <SessionAnalyticsSurface
          connection={daemonA}
          client={heard.client}
          scope={scope}
          requestAnalytics={(daemon, target, query) => {
            asked.push(target.sessionId);
            return scoped(rows)(daemon, target, query);
          }}
          requestFleetAnalytics={fleet([ROOT])}
          timePlaced
          rereadMs={5}
        />
      );
      return {
        registry,
        asked,
        heard,
        element,
        index: (next: (typeof ROOT)[]) => {
          rows = next;
        },
      };
    };

    it('a running ferret that ends while the page is open gets its cost without a reload', async () => {
      const w = world();
      const renderer = mount(w.element);
      await settle();
      expect(text(renderer)).toContain('still running');
      w.registry.state = 'stopped';
      w.index([ROOT]);
      w.heard.emit(FerretsChanged, { ...changed('root'), state: 'stopped' });
      await pause();
      expect(text(renderer)).toContain('This session');
      expect(text(renderer)).not.toContain('still running');
    });

    it('an ended ferret that is resumed says it is running again', async () => {
      const w = world();
      w.registry.state = 'stopped';
      const renderer = mount(w.element);
      await settle();
      expect(text(renderer)).toContain('comes with the next read');
      w.registry.state = 'working';
      w.heard.emit(FerretsChanged, { ...changed('root'), state: 'working' });
      await pause();
      expect(text(renderer)).toContain('This ferret is still running.');
    });

    it('an index pass reads again too', async () => {
      const w = world();
      const renderer = mount(w.element);
      await settle();
      w.registry.state = 'stopped';
      w.index([ROOT]);
      w.heard.emit(InsightsChanged, {});
      await pause();
      expect(text(renderer)).toContain('This session');
    });

    it('an event for ANOTHER ferret reads nothing', async () => {
      const w = world();
      mount(w.element);
      await settle();
      const before = w.asked.length;
      w.heard.emit(FerretsChanged, changed('someone-else'));
      await pause();
      expect(w.asked.length).toBe(before);
    });

    it('a burst of events is one read', async () => {
      const w = world();
      mount(w.element);
      await settle();
      const before = w.asked.length;
      for (let n = 0; n < 6; n += 1) w.heard.emit(FerretsChanged, changed('root'));
      await pause();
      expect(w.asked.length).toBe(before + 1);
    });

    it('reads nothing while hidden, and once when shown again', async () => {
      const w = world();
      mount(w.element);
      await settle();
      const before = w.asked.length;
      const show = (state: 'hidden' | 'visible') =>
        run(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
          document.dispatchEvent(new Event('visibilitychange'));
        });
      try {
        show('hidden');
        for (let n = 0; n < 3; n += 1) w.heard.emit(FerretsChanged, changed('root'));
        await pause();
        expect(w.asked.length).toBe(before);
        show('visible');
        await pause();
        expect(w.asked.length).toBe(before + 1);
      } finally {
        Reflect.deleteProperty(document, 'visibilityState');
      }
    });

    it('keeps the old text on screen while it reads again, and when that read fails', async () => {
      const w = world();
      let fail = false;
      const heard = hearing(w.registry);
      const renderer = mount(
        <SessionAnalyticsSurface
          connection={daemonA}
          client={heard.client}
          scope={scope}
          requestAnalytics={async () => {
            if (fail) throw new DaemonResponseError(503, 'busy');
            return rawResponse([], undefined);
          }}
          requestFleetAnalytics={fleet([])}
          timePlaced
          rereadMs={5}
        />,
      );
      await settle();
      expect(text(renderer)).toContain('still running');
      fail = true;
      heard.emit(FerretsChanged, changed('root'));
      await pause();
      expect(text(renderer)).toContain('still running');
      expect(text(renderer)).not.toContain('could not load');
    });

    it('stops listening when the page goes away', async () => {
      const w = world();
      const renderer = mount(w.element);
      await settle();
      expect(w.heard.listening()).toBe(2);
      act(() => renderer.unmount());
      expect(w.heard.listening()).toBe(0);
    });

    it('offers no Time link where the layout places no Time', async () => {
      for (const placed of [false, undefined]) {
        const client = fakeClient({ [FERRET]: { id: 'root', name: 'Marin', state: 'working' } });
        const renderer = mount(
          <SessionAnalyticsSurface
            connection={daemonA}
            client={client}
            scope={scope}
            requestAnalytics={scoped([])}
            requestFleetAnalytics={fleet([])}
            {...(placed === undefined ? {} : { timePlaced: placed })}
          />,
        );
        await settle();
        expect(text(renderer)).toContain('This ferret is still running.');
        expect(renderer.root.findAll(node => node.props['data-open-time'] === '')).toHaveLength(0);
      }
    });
  });

  describe('the live count of a running ferret', () => {
    const FERRET = 'GET /v1/ferrets/:ferretId';
    const COST = 'GET /v1/usage/cost';
    const pause = async (ms = 40): Promise<void> => {
      await runAsync(async () => await new Promise<void>(resolve => setTimeout(resolve, ms)));
    };
    const RUNNING_ROW = rawRow({
      id: 'root',
      tree: 'root',
      state: 'running',
      equivalentApiCostUsdMicros: 2_500_000,
      tokens: 4_000,
    });
    const withRunning = (
      response: AnalyticsResponse,
      counts: Partial<NonNullable<AnalyticsResponse['running']>> = {},
    ) =>
      ({
        ...response,
        running: { running: 1, counted: 1, partlyRead: 0, notCounted: 0, ending: 0, ...counts },
      }) as AnalyticsResponse;
    const mountLive = (
      own: (call: number, ask: unknown) => AnalyticsResponse | Promise<AnalyticsResponse>,
      tree: (ask: unknown) => AnalyticsResponse = () => withRunning(rawResponse([RUNNING_ROW], undefined)),
      extra: Partial<Parameters<typeof SessionAnalyticsSurface>[0]> = {},
    ) => {
      const asks: unknown[] = [];
      const treeAsks: unknown[] = [];
      const client = fakeClient({
        [FERRET]: { id: 'root', name: 'Marin', state: 'working' },
        [COST]: { v: 1 },
      });
      const element = (
        <SessionAnalyticsSurface
          connection={daemonA}
          client={client}
          scope={scope}
          requestAnalytics={async (_daemon, _target, _query, ask) => {
            asks.push(ask);
            return await own(asks.length, ask);
          }}
          requestFleetAnalytics={async (_daemon, _query, ask) => {
            treeAsks.push(ask);
            return tree(ask);
          }}
          timePlaced
          rereadMs={5}
          liveMs={1_000_000}
          {...extra}
        />
      );
      return { renderer: mount(element), asks, treeAsks, client };
    };

    it('asks for the running ferrets and says every figure is so far', async () => {
      const live = mountLive(() => withRunning(rawResponse([RUNNING_ROW], undefined)));
      await settle();
      const shown = text(live.renderer);
      expect(shown).toContain('This session so far');
      expect(shown).toContain('With children so far');
      expect(shown).toContain('$2.50');
      expect(shown).toContain('tokens so far');
      expect(shown).toContain('This ferret is still running, so these figures grow.');
      expect(live.asks).toEqual([{ running: true }]);
      expect(live.treeAsks).toEqual([{ running: true }]);
    });

    it('says AT LEAST when a running child is not counted yet or has no price, never a smaller number as if it were whole', async () => {
      const unseen = mountLive(
        () => withRunning(rawResponse([RUNNING_ROW], undefined)),
        () => withRunning(rawResponse([RUNNING_ROW], undefined), { running: 2, notCounted: 1 }),
      );
      await settle();
      expect(text(unseen.renderer)).toContain('At least $2.50');
      expect(text(unseen.renderer)).toContain('1 running not counted yet');
      const unpriced = rawRow({
        id: 'kid',
        parent: 'root',
        tree: 'root',
        state: 'running',
        equivalentApiCostUsdMicros: null,
      });
      const kid = mountLive(
        () => withRunning(rawResponse([RUNNING_ROW], undefined)),
        () => withRunning(rawResponse([RUNNING_ROW, unpriced], undefined), { running: 2 }),
      );
      await settle();
      expect(text(kid.renderer)).toContain('At least $2.50');
    });

    it('says a cost that is not known yet is not known, never $0', async () => {
      const row = rawRow({
        id: 'root',
        tree: 'root',
        state: 'running',
        equivalentApiCostUsdMicros: null,
        tokens: null,
      });
      const live = mountLive(
        () => withRunning(rawResponse([row], undefined)),
        () => withRunning(rawResponse([row], undefined)),
      );
      await settle();
      expect(text(live.renderer)).toContain('Not known yet');
      expect(text(live.renderer)).toContain('Tokens not counted');
      expect(text(live.renderer)).not.toContain('$0.00');
    });

    it('reads the cost of a running ferret once when it is not counted, then asks again and shows it', async () => {
      const live = mountLive(call =>
        call === 1
          ? withRunning(rawResponse([], undefined), { counted: 0, notCounted: 1 })
          : withRunning(rawResponse([RUNNING_ROW], undefined)),
      );
      await settle();
      expect(live.client.calls.filter(call => call.route === COST).map(call => call.query)).toEqual([
        { under: 'root' },
      ]);
      expect(text(live.renderer)).toContain('This session so far');
    });

    it('falls back for a daemon that refuses the question, with the honest sentence for a running ferret', async () => {
      const live = mountLive(async (_call, ask) => {
        if (ask !== undefined) throw new DaemonResponseError(400, 'unknown insights parameter running');
        return rawResponse([], undefined);
      });
      await settle();
      expect(live.asks).toEqual([{ running: true }, undefined]);
      expect(text(live.renderer)).toContain('This ferret is still running. Its cost comes here when it ends.');
      expect(text(live.renderer)).not.toContain('so far');
    });

    it('says a ferret that ended and is not indexed yet comes with the next read, and gives no figures', async () => {
      const ending = rawRow({
        id: 'root',
        tree: 'root',
        state: 'ended',
        tokens: null,
        equivalentApiCostUsdMicros: null,
        costGap: 'transcript_incomplete',
      });
      const live = mountLive(() =>
        withRunning(rawResponse([ending], undefined), { running: 0, counted: 0, ending: 1 }),
      );
      await settle();
      expect(text(live.renderer)).toContain('Not counted yet. It comes with the next read.');
      expect(text(live.renderer)).not.toContain('so far');
    });

    it('turns into the ended row without a gap when the ferret ends, and counts it once', async () => {
      let ended = false;
      const endedRow = rawRow({
        id: 'root',
        tree: 'root',
        state: 'ended',
        equivalentApiCostUsdMicros: 2_700_000,
        tokens: 4_200,
      });
      const world = hearingFor(() => ({ state: ended ? 'stopped' : 'working' }));
      const renderer = mount(
        <SessionAnalyticsSurface
          connection={daemonA}
          client={world.client}
          scope={scope}
          requestAnalytics={async () =>
            ended ? rawResponse([endedRow], undefined) : withRunning(rawResponse([RUNNING_ROW], undefined))
          }
          requestFleetAnalytics={async () =>
            ended ? rawResponse([endedRow], undefined) : withRunning(rawResponse([RUNNING_ROW], undefined))
          }
          timePlaced
          rereadMs={5}
          liveMs={1_000_000}
        />,
      );
      await settle();
      expect(text(renderer)).toContain('$2.50');
      ended = true;
      world.emit(FerretsChanged, { ferret: 'root', generation: 1, state: 'stopped' });
      await pause();
      expect(text(renderer)).toContain('$2.70');
      expect(text(renderer)).not.toContain('$2.50');
      expect(text(renderer)).not.toContain('so far');
      expect(renderer.root.findAll(node => node.props['data-cost-figure'] === 'This session')).toHaveLength(1);
    });

    it('is read again while the ferret runs, and not once it has ended', async () => {
      let reads = 0;
      mountLive(
        () => {
          reads += 1;
          return withRunning(rawResponse([RUNNING_ROW], undefined));
        },
        undefined,
        { liveMs: 15 },
      );
      await settle();
      await pause(120);
      expect(reads).toBeGreaterThanOrEqual(3);
      let endedReads = 0;
      const endedRow = rawRow({ id: 'root', tree: 'root', state: 'ended' });
      mountLive(
        () => {
          endedReads += 1;
          return rawResponse([endedRow], undefined);
        },
        () => rawResponse([endedRow], undefined),
        { liveMs: 15 },
      );
      await settle();
      await pause(120);
      expect(endedReads).toBe(1);
    });
  });

  it('reports a failed read without inventing a zero', async () => {
    const renderer = mount(
      <SessionAnalyticsSurface
        connection={daemonA}
        client={noClient}
        scope={scope}
        requestAnalytics={async () => {
          throw new DaemonResponseError(503, 'busy');
        }}
      />,
    );
    await settle();
    expect(text(renderer)).toContain('Cost could not load: Insights index is unavailable');
    expect(text(renderer)).toContain('Nothing was assumed to be zero.');
  });

  it('drops a late answer for the previous daemon or session', async () => {
    let resolveA: ((response: AnalyticsResponse) => void) | undefined;
    const requestAnalytics: SessionAnalyticsRequest = (daemon, target, query) =>
      new Promise(resolve => {
        if (daemon.daemonId === 'daemon-a') resolveA = resolve;
        else resolve(rawResponse([rawRow({ id: target.sessionId, equivalentApiCostUsdMicros: 2_000_000 })], query));
      });
    const renderer = mount(
      <SessionAnalyticsSurface
        connection={daemonA}
        client={noClient}
        scope={scope}
        requestAnalytics={requestAnalytics}
        requestFleetAnalytics={fleet([])}
      />,
    );
    run(() =>
      renderer.update(
        <SessionAnalyticsSurface
          connection={daemonB}
          client={noClient}
          scope={daemonSessionScope(daemonB, 'root')}
          requestAnalytics={requestAnalytics}
          requestFleetAnalytics={fleet([])}
        />,
      ),
    );
    await settle();
    await runAsync(async () => {
      resolveA?.(rawResponse([rawRow({ id: 'root', equivalentApiCostUsdMicros: 99_000_000 })]));
      await Promise.resolve();
    });
    expect(text(renderer)).toContain('$2.00');
    expect(text(renderer)).not.toContain('$99.00');
  });

  it('opens Analytics in-app when a router is mounted', async () => {
    window.history.replaceState({}, '', '/d/daemon-a/ferrets/root/chat');
    const renderer = mount(
      <RouterProvider>
        <SessionAnalyticsSurface
          connection={daemonA}
          client={noClient}
          scope={scope}
          requestAnalytics={scoped(TREE)}
          requestFleetAnalytics={fleet(TREE)}
        />
      </RouterProvider>,
    );
    await settle();
    const link = renderer.root.find(node => node.type === 'a' && node.props['data-open-analytics'] === '');
    run(() => link.props.onClick({ button: 0, preventDefault() {} }));
    expect(window.location.pathname).toBe('/d/daemon-a/insights/query');
    expect(new URLSearchParams(window.location.search).get('q')).toBe('sum by (model) {tree=="root"}');
    window.history.replaceState({}, '', '/');
  });
});
