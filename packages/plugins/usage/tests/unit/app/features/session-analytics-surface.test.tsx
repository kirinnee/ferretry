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
import { sessionTreeMatcher } from '../../../../app/features/analytics/session-cost.ts';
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

/** A scripted client that also hears events: `emit` plays one. */
const hearingOver = (base: ReturnType<typeof fakeClient>) => {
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
    expect(output).toContain('With childrenAt least $85.91');
    expect(output).toContain('1 without a list price');
    expect(output).toContain('3+ children');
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
    expect(output).toContain('This sessionNo list price');
    expect(output).toContain('Tokens not counted');
    expect(output).not.toContain('0+ children');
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
    expect(text(renderer)).not.toContain('0+ children');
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
    expect(text(one)).toContain('1+ child');
  });

  it("opens a helper's own subtree, never the pack: the matcher names the session, not the root its row carries", () => {
    const helper = rawRow({ id: 'a', tree: 'root', parent: 'root' });

    expect(sessionAnalyticsLinkQuery(helper)).toBe('sum by (model) {tree=="a"}');
    expect(sessionTreeMatcher(helper)).toBe('{tree=="a"}');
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
        expect(client.calls.filter(call => call.route === FERRET).map(call => call.params)).toEqual([
          { ferretId: 'root' },
        ]);
        expect(client.calls.some(call => call.route.includes('insights') || call.route.includes('analytics'))).toBe(
          false,
        );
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
      expect(client.calls.filter(call => call.route === FERRET)).toEqual([]);
    });
  });

  describe('reading again', () => {
    const FERRET = 'GET /v1/ferrets/:ferretId';
    /** Real waits are short ones (the unit tier refuses any over 50 ms): a long wait is several of 40 ms. */
    const pause = async (ms = 40): Promise<void> => {
      for (let left = ms; left > 0; left -= 40)
        await runAsync(async () => await new Promise<void>(resolve => setTimeout(resolve, Math.min(40, left))));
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

  describe('the live count of a running ferret: one source per id, from the cost route', () => {
    const FERRET = 'GET /v1/ferrets/:ferretId';
    const COST = 'GET /v1/usage/cost';
    /** Real waits are short ones (the unit tier refuses any over 50 ms): a long wait is several of 40 ms. */
    const pause = async (ms = 40): Promise<void> => {
      for (let left = ms; left > 0; left -= 40)
        await runAsync(async () => await new Promise<void>(resolve => setTimeout(resolve, Math.min(40, left))));
    };
    /** Waits, in short real steps, until something happened (at most about a second): never a count of what a slow machine managed. */
    const until = async (done: () => boolean): Promise<void> => {
      for (let step = 0; step < 25 && !done(); step += 1) await pause();
    };
    const figure = { usdMicros: 0, calls: 0, unpricedCalls: 0 };
    const windows = { '1h': figure, '24h': figure, '7d': figure };
    interface Member {
      readonly id: string;
      readonly state: string;
      readonly status?: 'read' | 'partial' | 'pending' | 'unreadable';
      readonly micros: number | null;
      readonly calls?: number;
      readonly unpriced?: number;
    }
    /** What GET /v1/usage/cost?under=root answers: this ferret and everything the registry names below it. */
    const liveCost = (members: readonly Member[], coverage: Record<string, number> = {}) => ({
      v: 1,
      computedAt: '2026-12-23T05:00:00.000Z',
      estimate: true,
      note: 'An estimate.',
      windows,
      sessions: members.map(member => ({
        id: member.id,
        name: member.id,
        lead: 'root',
        login: null,
        state: member.state,
        status: member.status ?? (member.micros === null ? 'pending' : 'read'),
        windows,
        total:
          member.micros === null
            ? null
            : { usdMicros: member.micros, calls: member.calls ?? 3, unpricedCalls: member.unpriced ?? 0 },
      })),
      leads: [],
      logins: [],
      models: [],
      coverage: {
        sessions: members.length,
        read: members.filter(member => member.micros !== null).length,
        partial: 0,
        pending: members.filter(member => member.micros === null).length,
        unreadable: 0,
        omitted: 0,
        notAsked: 0,
        ...coverage,
      },
    });
    const RUNNING_ROW = rawRow({
      id: 'root',
      tree: null,
      state: 'running',
      equivalentApiCostUsdMicros: null,
      tokens: 4_000,
    });
    const ENDED_ROW = rawRow({
      id: 'root',
      tree: null,
      state: 'ended',
      equivalentApiCostUsdMicros: 2_700_000,
      tokens: 4_200,
    });
    const ENDING_ROW = rawRow({
      id: 'root',
      tree: null,
      state: 'ended',
      tokens: null,
      equivalentApiCostUsdMicros: null,
      costGap: 'transcript_incomplete',
    });
    const ROOT_WORKING: Member = { id: 'root', state: 'working', micros: 2_500_000 };
    const KID_WORKING: Member = { id: 'kid', state: 'working', micros: 1_000_000 };

    /** A page over scripted answers: the own row and the cost route move with \`world\`. */
    const live = (
      world: {
        row: ReturnType<typeof rawRow> | undefined;
        members: readonly Member[];
        coverage?: Record<string, number>;
        failCost?: boolean;
      },
      extra: Partial<Parameters<typeof SessionAnalyticsSurface>[0]> = {},
      connection = daemonA,
      target = scope,
    ) => {
      const asks: unknown[] = [];
      const base = fakeClient({
        [FERRET]: { id: 'root', name: 'Marin', state: 'working' },
        [COST]: () => {
          if (world.failCost === true) throw new DaemonResponseError(503, 'busy');
          return liveCost(world.members, world.coverage);
        },
      });
      const heard = hearingOver(base);
      const renderer = mount(
        <SessionAnalyticsSurface
          connection={connection}
          client={heard.client}
          scope={target}
          requestAnalytics={async (_daemon, _target, _query, ask) => {
            asks.push(ask);
            return world.row === undefined ? rawResponse([], undefined) : rawResponse([world.row], undefined);
          }}
          requestFleetAnalytics={fleet([])}
          timePlaced
          rereadMs={5}
          liveMs={1_000_000}
          {...extra}
        />,
      );
      return { renderer, asks, heard, calls: base.calls };
    };

    it('shows the money of the ferret AND its child from the cost route, so far, with the child counted', async () => {
      const page = live({ row: RUNNING_ROW, members: [ROOT_WORKING, KID_WORKING] });
      await settle();
      const shown = text(page.renderer);
      expect(shown).toContain('This session so far');
      expect(shown).toContain('$2.50');
      expect(shown).toContain('With children so far');
      expect(shown).toContain('$3.50');
      expect(shown).toContain('1 child');
      expect(shown).not.toContain('At least');
      expect(shown).toContain('tokens so far');
      expect(shown).toContain('This ferret is still running, so these figures grow.');
      expect(shown).not.toContain('archived earlier');
      expect(page.asks).toEqual([{ running: true }]);
      expect(page.calls.filter(call => call.route === COST).map(call => call.query)).toEqual([{ under: 'root' }]);
    });

    it('says AT LEAST when a child has no figure yet, and when a call had no price, running or not', async () => {
      const unread = live({ row: RUNNING_ROW, members: [ROOT_WORKING, { id: 'kid', state: 'working', micros: null }] });
      await settle();
      expect(text(unread.renderer)).toContain('At least $2.50');
      expect(text(unread.renderer)).toContain('1 not counted yet');
      const unpriced = live({
        row: ENDED_ROW,
        members: [
          { id: 'root', state: 'stopped', micros: 2_700_000 },
          { id: 'kid', state: 'stopped', micros: 400_000, unpriced: 1 },
        ],
      });
      await settle();
      expect(text(unpriced.renderer)).toContain('At least $3.10');
      expect(text(unpriced.renderer)).not.toContain('so far');
    });

    it('says AT LEAST on the ferret own page when its ended cost is only a floor, and the plain figure when it is exact', async () => {
      const floored = live({
        row: { ...ENDED_ROW, costFloor: 'long_prompt' },
        members: [{ id: 'root', state: 'stopped', micros: 2_700_000 }],
      });
      await settle();
      expect(text(floored.renderer)).toContain('At least $2.70');
      const exact = live({ row: ENDED_ROW, members: [{ id: 'root', state: 'stopped', micros: 2_700_000 }] });
      await settle();
      expect(text(exact.renderer)).not.toContain('At least');
    });

    it('shows the older count of a row that keeps it for good, with the reason, where the cost route has no price', async () => {
      const kept = live({
        row: { ...ENDED_ROW, countedOldWay: true, keepsOldPrice: true },
        members: [{ id: 'root', state: 'stopped', micros: 0, unpriced: 3 }],
      });
      await settle();
      expect(text(kept.renderer)).toContain('This session$2.70');
      expect(text(kept.renderer)).toContain(
        '1 session keeps an older count: its conversation cannot be read any more, or its model has no price now.',
      );
    });

    it('says WHICH model has no price under its "At least", also when the cost route cannot answer', async () => {
      const row = { ...ENDED_ROW, atLeast: true, unpricedModel: 'mystery-1' };
      for (const failCost of [false, true]) {
        const page = live({ row, members: [{ id: 'root', state: 'stopped', micros: 2_700_000 }], failCost });
        await settle();
        const shown = text(page.renderer);
        expect(shown).toContain('This sessionAt least $2.70');
        expect(shown).toContain('No list price for mystery-1, so its part is left out: at least this much');
      }
      const exact = live({ row: ENDED_ROW, members: [{ id: 'root', state: 'stopped', micros: 2_700_000 }] });
      await settle();
      expect(exact.renderer.root.findAllByProps({ 'data-cost-floor': '' })).toHaveLength(0);
    });

    it('takes the cost route’s figure while its own ended row is still the older, doubled count', async () => {
      const old = live({
        row: { ...ENDED_ROW, equivalentApiCostUsdMicros: 5_400_000, countedOldWay: true },
        members: [{ id: 'root', state: 'stopped', micros: 2_700_000 }],
      });
      await settle();
      const shown = text(old.renderer);
      expect(shown).toContain('$2.70');
      expect(shown).not.toContain('$5.40');
      expect(shown).not.toContain('At least');
    });

    it('says Not known yet when no member has a price, never At least $0.00 or $0', async () => {
      const page = live({
        row: RUNNING_ROW,
        members: [
          { id: 'root', state: 'working', micros: 0, calls: 2, unpriced: 2 },
          { id: 'kid', state: 'working', micros: null },
        ],
      });
      await settle();
      expect(text(page.renderer)).toContain('No price known');
      expect(text(page.renderer)).not.toContain('$0');
      expect(text(page.renderer)).not.toContain('At least');
    });

    it('treats a partial read with no counted call as no figure, not as a real zero', async () => {
      const page = live({
        row: RUNNING_ROW,
        members: [{ id: 'root', state: 'working', status: 'partial', micros: 0, calls: 0 }],
      });
      await settle();
      expect(text(page.renderer)).toContain('Not known yet');
      expect(text(page.renderer)).not.toContain('$0');
    });

    it('does not count the rest of the fleet: unread running ferrets elsewhere change nothing on this page', async () => {
      const page = live({ row: RUNNING_ROW, members: [ROOT_WORKING] });
      await settle();
      expect(text(page.renderer)).not.toContain('not counted yet');
      expect(text(page.renderer)).not.toContain('At least');
    });

    it('goes running, ended unknown, ended known without a gap and without a figure falling', async () => {
      const world: { row: ReturnType<typeof rawRow> | undefined; members: readonly Member[] } = {
        row: RUNNING_ROW,
        members: [ROOT_WORKING, KID_WORKING],
      };
      const page = live(world);
      await settle();
      expect(text(page.renderer)).toContain('$3.50');
      // The child ends and the daemon answers "ended, figures unknown" for a moment: nothing falls, and it says so.
      world.row = ENDING_ROW;
      world.members = [
        { id: 'root', state: 'stopped', micros: 2_500_000 },
        { id: 'kid', state: 'stopped', micros: 1_000_000 },
      ];
      page.heard.emit(FerretsChanged, { ferret: 'root', generation: 1, state: 'stopped' });
      await pause();
      expect(text(page.renderer)).toContain('At least $3.50');
      expect(text(page.renderer)).not.toContain('Not counted yet');
      // The final row is there: the exact figure replaces it.
      world.row = ENDED_ROW;
      page.heard.emit(InsightsChanged, {});
      await pause();
      expect(text(page.renderer)).toContain('$3.70');
      expect(text(page.renderer)).not.toContain('At least');
      expect(text(page.renderer)).not.toContain('so far');
      expect(page.renderer.root.findAll(node => node.props['data-cost-figure'] === 'This session')).toHaveLength(1);
    });

    it('keeps reading, "so far", when the parent ended and a child still runs', async () => {
      let reads = 0;
      const world = {
        row: ENDED_ROW as ReturnType<typeof rawRow> | undefined,
        members: [{ id: 'root', state: 'stopped', micros: 2_700_000 }, KID_WORKING] as readonly Member[],
      };
      const page = live(world, { liveMs: 15, requestFleetAnalytics: fleet([]) });
      await settle();
      await until(() => page.calls.filter(call => call.route === COST).length >= 3);
      reads = page.calls.filter(call => call.route === COST).length;
      expect(text(page.renderer)).toContain('With children so far');
      expect(text(page.renderer)).toContain('$3.70');
      expect(text(page.renderer)).toContain('A ferret under this one is still running');
      expect(reads).toBeGreaterThanOrEqual(3);
    });

    describe('the cache never says an old or a half total as whole', () => {
      const KID_ENDED: Member = { id: 'kid', state: 'stopped', micros: 1_000_000 };
      const ROOT_ENDED: Member = { id: 'root', state: 'stopped', micros: 2_700_000 };
      const kidRow = rawRow({ id: 'kid', tree: 'root', parent: 'root', equivalentApiCostUsdMicros: 1_800_000 });

      it('an index event that comes while the tree is being read is not lost: the next look asks again and says the new total', async () => {
        const asked: string[] = [];
        let release: ((answer: AnalyticsResponse) => void) | undefined;
        const page = live(
          { row: ENDED_ROW, members: [ROOT_ENDED, KID_ENDED] },
          {
            liveMs: 15,
            requestFleetAnalytics: async (_daemon, query) => {
              asked.push(query ?? '');
              if (asked.length === 2) return await new Promise<AnalyticsResponse>(resolve => (release = resolve));
              return rawResponse(asked.length === 1 ? [] : [kidRow], query);
            },
          },
        );
        await settle();
        page.heard.emit(InsightsChanged, {});
        await until(() => release !== undefined);
        page.heard.emit(InsightsChanged, {});
        await runAsync(async () => {
          release?.(rawResponse([], undefined));
          await Promise.resolve();
        });
        await until(() => asked.length >= 3);
        await pause(80);
        expect(asked.length).toBeGreaterThanOrEqual(3);
        expect(text(page.renderer)).toContain('$4.50');
      });

      it('the cost route and the tree both fail at the first read: the sum is not said as whole', async () => {
        const page = live(
          { row: ENDED_ROW, members: [], failCost: true },
          {
            requestFleetAnalytics: async () => {
              throw new DaemonResponseError(503, 'busy');
            },
          },
        );
        await settle();
        expect(text(page.renderer)).toMatch(/With children(At least|Not known)/);
      });

      it('the cost route fails at the first read of an ended lead with a running child: the page reads again and then says the real total', async () => {
        const world = {
          row: ENDED_ROW as ReturnType<typeof rawRow> | undefined,
          members: [ROOT_ENDED, KID_WORKING] as readonly Member[],
          failCost: true,
        };
        const page = live(world, { liveMs: 15 });
        await settle();
        expect(text(page.renderer)).not.toMatch(/With children \$/);
        world.failCost = false;
        await until(() => text(page.renderer).includes('$3.70'));
        expect(text(page.renderer)).toContain('$3.70');
      });

      const NO_PRICE = { ...ENDED_ROW, equivalentApiCostUsdMicros: null, costGap: 'unknown_pricing_model' };
      const costReads = (page: { readonly calls: readonly { readonly route: string }[] }) =>
        page.calls.filter(call => call.route === COST).length;

      it('K an archived ferret whose calls have no price is not "not counted yet" and is not read for ever', async () => {
        const page = live({ row: NO_PRICE, members: [] }, { liveMs: 15 });
        await settle();
        const then = costReads(page);
        await pause(300);
        expect(text(page.renderer)).not.toContain('not counted yet');
        expect(costReads(page)).toBe(then);
      });

      it('K2 the same with a priced archived child: at least its price, not counted yet nowhere, read once', async () => {
        const page = live({ row: NO_PRICE, members: [] }, { liveMs: 15, requestFleetAnalytics: fleet([kidRow]) });
        await settle();
        const then = costReads(page);
        await pause(300);
        expect(text(page.renderer)).toContain('At least $1.80');
        expect(text(page.renderer)).not.toContain('not counted yet');
        expect(costReads(page)).toBe(then);
      });

      it('L a refused right (403) takes the figures away and is not read again by itself', async () => {
        let reads = 0;
        live(
          { row: ENDED_ROW, members: [ROOT_ENDED] },
          {
            liveMs: 15,
            requestAnalytics: async () => {
              reads += 1;
              throw new DaemonResponseError(403, 'no grant', 'grant_denied');
            },
          },
        );
        await settle();
        const then = reads;
        await pause(300);
        expect(reads).toBe(then);
      });

      it('M the route fails after a sum was shown: the last sum stays as at least and the last number of children gets a +', async () => {
        const world = {
          row: ENDED_ROW as ReturnType<typeof rawRow> | undefined,
          members: [ROOT_ENDED, KID_ENDED] as readonly Member[],
          failCost: false,
        };
        const page = live(world, { requestFleetAnalytics: fleet([kidRow]) });
        await settle();
        world.failCost = true;
        page.heard.emit(InsightsChanged, {});
        await until(() => text(page.renderer).includes('At least $4.50'));
        expect(text(page.renderer)).toContain('At least $4.50');
        expect(text(page.renderer)).toContain('1+ child');
      });

      it('O a cut tree of an archived pack says at least and N+ children and is not read again', async () => {
        const page = live(
          { row: ENDED_ROW, members: [] },
          { liveMs: 15, requestFleetAnalytics: fleet([kidRow], [], true) },
        );
        await settle();
        const then = costReads(page);
        await pause(300);
        expect(text(page.renderer)).toContain('At least $4.50');
        expect(text(page.renderer)).toContain('1+ child');
        expect(costReads(page)).toBe(then);
      });

      it('G1 an archived ferret with a final row and no child is said exactly and is not read for ever', async () => {
        const page = live({ row: ENDED_ROW, members: [] }, { liveMs: 15 });
        await settle();
        const then = page.calls.filter(call => call.route === COST).length;
        await pause(300);
        expect(text(page.renderer)).toContain('With children$2.70');
        expect(text(page.renderer)).not.toMatch(/\d\+? child/);
        expect(page.calls.filter(call => call.route === COST).length).toBe(then);
      });

      it('G2 an archived ferret with an archived child, both with final rows, is exact', async () => {
        const page = live(
          { row: ENDED_ROW, members: [] },
          { liveMs: 15, requestFleetAnalytics: fleet([ENDED_ROW, kidRow]) },
        );
        await settle();
        expect(text(page.renderer)).toContain('With children$4.50');
        expect(text(page.renderer)).toContain('1 child');
      });

      it('H the own-row read fails once after an event while all have ended: the last sum stays as at least, then it is read again', async () => {
        let fail = false;
        const rows: ReturnType<typeof rawRow>[] = [];
        const page = live(
          { row: ENDED_ROW, members: [ROOT_ENDED, KID_ENDED] },
          {
            liveMs: 15,
            requestAnalytics: async () => {
              if (fail) throw new DaemonResponseError(503, 'busy');
              return rawResponse([ENDED_ROW], undefined);
            },
            requestFleetAnalytics: async () => rawResponse(rows, undefined),
          },
        );
        await settle();
        rows.push(kidRow);
        fail = true;
        page.heard.emit(InsightsChanged, {});
        await until(() => text(page.renderer).includes('At least $3.70'));
        // While the read fails the LAST sum stands, said as at least (never the rows alone, which can be lower).
        expect(text(page.renderer)).toContain('At least $3.70');
        fail = false;
        await until(() => text(page.renderer).includes('$4.50'));
        expect(text(page.renderer)).toContain('With children$4.50');
      });

      it('I the tree read fails once for an ended pack: it is read again and then says the exact sum', async () => {
        let fail = true;
        const page = live(
          { row: ENDED_ROW, members: [ROOT_ENDED, KID_ENDED] },
          {
            liveMs: 15,
            requestFleetAnalytics: async () => {
              if (fail) {
                fail = false;
                throw new DaemonResponseError(503, 'busy');
              }
              return rawResponse([kidRow], undefined);
            },
          },
        );
        await settle();
        await until(() => text(page.renderer).includes('With children$4.50'));
        expect(text(page.renderer)).toContain('With children$4.50');
      });

      it('J the route failed and no price is known: never At least $0.00', async () => {
        const page = live({ row: { ...ENDED_ROW, equivalentApiCostUsdMicros: null }, members: [], failCost: true });
        await settle();
        expect(text(page.renderer)).not.toContain('At least $0.00');
      });

      it('a cut tree says more children than it names', async () => {
        const page = live(
          { row: ENDED_ROW, members: [ROOT_ENDED] },
          { requestFleetAnalytics: fleet([kidRow], [], true) },
        );
        await settle();
        expect(text(page.renderer)).toContain('1+ child');
      });

      it('an archived helper with no price is not "not counted yet" and is not read for ever', async () => {
        const page = live(
          { row: ENDED_ROW, members: [ROOT_ENDED] },
          {
            liveMs: 15,
            requestFleetAnalytics: fleet([
              { ...kidRow, equivalentApiCostUsdMicros: null, tokens: 5_000, costGap: 'unknown_pricing_model' },
            ]),
          },
        );
        await settle();
        const readsThen = page.calls.filter(call => call.route === COST).length;
        await pause(300);
        expect(text(page.renderer)).not.toContain('not counted yet');
        expect(page.calls.filter(call => call.route === COST).length).toBe(readsThen);
      });

      it('a pack whose helpers only change between working and waiting asks the tree once', async () => {
        const asked: string[] = [];
        const world = {
          row: RUNNING_ROW as ReturnType<typeof rawRow> | undefined,
          members: [ROOT_WORKING, KID_WORKING] as readonly Member[],
        };
        live(world, { liveMs: 15, requestFleetAnalytics: fleet([], asked) });
        await settle();
        for (let n = 0; n < 6; n += 1) {
          world.members = [ROOT_WORKING, { ...KID_WORKING, state: n % 2 === 0 ? 'waiting' : 'working' }];
          await pause(120);
        }
        expect(asked).toHaveLength(1);
      });
    });

    it('asks for the ended rows below it once, not at every look, and again on an event or when a member changes', async () => {
      const treeCalls: string[] = [];
      const world = {
        row: RUNNING_ROW as ReturnType<typeof rawRow> | undefined,
        members: [ROOT_WORKING, KID_WORKING] as readonly Member[],
      };
      const page = live(world, { liveMs: 15, requestFleetAnalytics: fleet([], treeCalls) });
      await settle();
      await until(() => page.calls.filter(call => call.route === COST).length >= 4);
      // Several looks came and went, and the ended rows were asked for once.
      expect(page.calls.filter(call => call.route === COST).length).toBeGreaterThanOrEqual(4);
      expect(treeCalls).toHaveLength(1);

      // The index changed: the next look asks again.
      page.heard.emit(InsightsChanged, {});
      await until(() => treeCalls.length >= 2);
      expect(treeCalls.length).toBeGreaterThanOrEqual(2);

      // A child ended: its state differs from the last look, so the next look asks again.
      const before = treeCalls.length;
      world.members = [ROOT_WORKING, { ...KID_WORKING, state: 'stopped' }];
      await until(() => treeCalls.length > before);
      expect(treeCalls.length).toBeGreaterThan(before);
    });

    it("does not take a resumed ferret's old ended row for final while the route says it runs", async () => {
      const page = live({ row: ENDED_ROW, members: [{ id: 'root', state: 'working', micros: 3_100_000 }] });
      await settle();
      expect(text(page.renderer)).toContain('$3.10');
      expect(text(page.renderer)).not.toContain('$2.70');
      expect(text(page.renderer)).toContain('This session so far');
    });

    it('never lets a total fall while a ferret is read again from the start (partial)', async () => {
      const world = {
        row: RUNNING_ROW as ReturnType<typeof rawRow> | undefined,
        members: [ROOT_WORKING] as readonly Member[],
      };
      const page = live(world);
      await settle();
      expect(text(page.renderer)).toContain('$2.50');
      world.members = [{ id: 'root', state: 'working', status: 'partial', micros: 400_000 }];
      page.heard.emit(FerretsChanged, { ferret: 'root', generation: 2, state: 'working' });
      await pause();
      expect(text(page.renderer)).toContain('At least $2.50');
      expect(text(page.renderer)).not.toContain('$0.40');
      world.members = [{ id: 'root', state: 'working', status: 'read', micros: 400_000 }];
      page.heard.emit(FerretsChanged, { ferret: 'root', generation: 3, state: 'working' });
      await pause();
      expect(text(page.renderer)).toContain('$0.40');
    });

    it('says a ferret the route does not name or has not read is not counted yet, with the Time link', async () => {
      const page = live({ row: undefined, members: [{ id: 'root', state: 'working', micros: null }] });
      await settle();
      expect(text(page.renderer)).toContain('This ferret is still running. Its cost is being read.');
      expect(text(page.renderer)).not.toContain('comes here when it ends');
      expect(page.renderer.root.findAll(node => node.props['data-open-time'] === '')).toHaveLength(1);
    });

    it('keeps what it showed, as at least, when the cost route fails for one round (with a child, and with an ended parent)', async () => {
      const world: { row: ReturnType<typeof rawRow> | undefined; members: readonly Member[]; failCost?: boolean } = {
        row: RUNNING_ROW,
        members: [ROOT_WORKING, KID_WORKING],
      };
      const page = live(world);
      await settle();
      expect(text(page.renderer)).toContain('$3.50');
      world.failCost = true;
      page.heard.emit(FerretsChanged, { ferret: 'root', generation: 1 });
      await pause();
      expect(text(page.renderer)).toContain('At least $3.50');
      expect(text(page.renderer)).toContain('1+ child');
      expect(text(page.renderer)).toContain('With children so far');
      // The parent has ended and a child still runs: the page goes on saying so, and goes on reading.
      const ended: { row: ReturnType<typeof rawRow> | undefined; members: readonly Member[]; failCost?: boolean } = {
        row: ENDED_ROW,
        members: [{ id: 'root', state: 'stopped', micros: 2_700_000 }, KID_WORKING],
      };
      const second = live(ended, { liveMs: 15 });
      await settle();
      ended.failCost = true;
      const before = second.calls.filter(call => call.route === COST).length;
      await pause(120);
      expect(text(second.renderer)).toContain('With children so far');
      expect(second.calls.filter(call => call.route === COST).length).toBeGreaterThan(before);
    });

    it('keeps a child that the route no longer names (archived between two reads), as at least', async () => {
      const world = {
        row: RUNNING_ROW as ReturnType<typeof rawRow> | undefined,
        members: [ROOT_WORKING, KID_WORKING] as readonly Member[],
      };
      const page = live(world);
      await settle();
      expect(text(page.renderer)).toContain('$3.50');
      world.members = [ROOT_WORKING];
      page.heard.emit(InsightsChanged, {});
      await pause();
      expect(text(page.renderer)).toContain('At least $3.50');
      expect(text(page.renderer)).toContain('1 child');
    });

    it('never turns a zero into At least $0.00: a true 0 stays 0, a partial read after it is not known yet', async () => {
      const world = {
        row: RUNNING_ROW as ReturnType<typeof rawRow> | undefined,
        members: [{ id: 'root', state: 'working', micros: 0, calls: 0 }] as readonly Member[],
      };
      const page = live(world);
      await settle();
      expect(text(page.renderer)).toContain('$0.00');
      world.members = [{ id: 'root', state: 'working', status: 'partial', micros: 0, calls: 0 }];
      page.heard.emit(FerretsChanged, { ferret: 'root', generation: 2 });
      await pause();
      expect(text(page.renderer)).toContain('Not known yet');
      expect(text(page.renderer)).not.toContain('At least $0.00');
    });

    it('keeps reading an ended lead whose children are pending until they are read', async () => {
      const world = {
        row: ENDED_ROW as ReturnType<typeof rawRow> | undefined,
        members: [
          { id: 'root', state: 'stopped', micros: 2_700_000 },
          { id: 'kid-a', state: 'stopped', micros: null },
          { id: 'kid-b', state: 'stopped', micros: null },
        ] as readonly Member[],
      };
      const page = live(world, { liveMs: 15 });
      await settle();
      expect(text(page.renderer)).toContain('At least $2.70');
      expect(text(page.renderer)).toContain('2 not counted yet');
      world.members = [
        { id: 'root', state: 'stopped', micros: 2_700_000 },
        { id: 'kid-a', state: 'stopped', micros: 300_000 },
        { id: 'kid-b', state: 'stopped', micros: 200_000 },
      ];
      await pause(200);
      expect(text(page.renderer)).toContain('$3.20');
      expect(text(page.renderer)).not.toContain('At least');
    });

    it('says calls with no price are no price known, not not counted yet', async () => {
      const page = live({
        row: RUNNING_ROW,
        members: [{ id: 'root', state: 'working', micros: 0, calls: 3, unpriced: 3 }],
      });
      await settle();
      expect(text(page.renderer)).toContain('No price known');
      expect(text(page.renderer)).not.toContain('Not known yet');
    });

    it('does not call a child whose calls have no price "not counted yet", and does not keep reading for it', async () => {
      const page = live(
        {
          row: ENDED_ROW,
          members: [
            { id: 'root', state: 'stopped', micros: 2_700_000 },
            { id: 'kid', state: 'stopped', micros: 0, calls: 2, unpriced: 2 },
          ],
        },
        { liveMs: 15 },
      );
      await settle();
      const first = page.calls.filter(call => call.route === COST).length;
      await pause(150);
      expect(text(page.renderer)).not.toContain('not counted yet');
      // The child's money is missing from the sum, so the total is a floor.
      expect(text(page.renderer)).toContain('At least $2.70');
      expect(page.calls.filter(call => call.route === COST).length).toBe(first);
    });

    it('says a floor below one cent is not known yet, never a small number that could be far more', async () => {
      const page = live({
        row: RUNNING_ROW,
        members: [ROOT_WORKING, { id: 'kid', state: 'working', micros: null }],
      });
      await settle();
      const small = live({
        row: RUNNING_ROW,
        members: [
          { id: 'root', state: 'working', micros: 4_000 },
          { id: 'kid', state: 'working', micros: null },
        ],
      });
      await settle();
      expect(text(page.renderer)).toContain('At least $2.50');
      expect(text(small.renderer)).toContain('Not known yet');
      expect(text(small.renderer)).not.toContain('Less than');
      expect(text(small.renderer)).not.toContain('At least $0.00');
    });

    it('opens Insights on THIS ferret and what is below it, not the whole pack of a helper', async () => {
      const helper = rawRow({ id: 'root', tree: 'the-lead', state: 'running', equivalentApiCostUsdMicros: null });
      const page = live({ row: helper, members: [ROOT_WORKING] });
      await settle();
      const link = page.renderer.root.find(node => node.type === 'a' && node.props['data-open-analytics'] === '');
      expect(link.props.href).toContain(encodeURIComponent('{tree=="root"}'));
      expect(link.props.href).not.toContain('the-lead');
    });

    it('is one read at a time, and a slow read still updates: the timer counts from the END of a read', async () => {
      let open = 0;
      let most = 0;
      let reads = 0;
      const client = fakeClient({
        [FERRET]: { id: 'root', name: 'Marin', state: 'working' },
        [COST]: () => liveCost([ROOT_WORKING]),
      });
      mount(
        <SessionAnalyticsSurface
          connection={daemonA}
          client={client}
          scope={scope}
          requestAnalytics={async () => {
            open += 1;
            most = Math.max(most, open);
            reads += 1;
            await new Promise<void>(resolve => setTimeout(resolve, 40));
            open -= 1;
            return rawResponse([RUNNING_ROW], undefined);
          }}
          requestFleetAnalytics={fleet([])}
          timePlaced
          rereadMs={5}
          liveMs={10}
        />,
      );
      await settle();
      await until(() => reads >= 3);
      expect(most).toBe(1);
      expect(reads).toBeGreaterThanOrEqual(3);
    });

    it('remembers a daemon that refused the question for this page: it is not asked again every round', async () => {
      const connection = daemonConnection({
        daemonId: 'daemon-old',
        baseUrl: 'https://o.example.test',
        deviceId: 'token-o',
      });
      const target = daemonSessionScope(connection, 'root');
      const asks: unknown[] = [];
      const client = fakeClient({
        [FERRET]: { id: 'root', name: 'Marin', state: 'working' },
        [COST]: () => liveCost([ROOT_WORKING]),
      });
      mount(
        <SessionAnalyticsSurface
          connection={connection}
          client={client}
          scope={target}
          requestAnalytics={async (_daemon, _target, _query, ask) => {
            asks.push(ask);
            if (ask !== undefined) throw new DaemonResponseError(400, 'unknown insights parameter running');
            return rawResponse([RUNNING_ROW], undefined);
          }}
          requestFleetAnalytics={fleet([])}
          timePlaced
          rereadMs={5}
          liveMs={15}
        />,
      );
      await settle();
      await until(() => asks.filter(ask => ask === undefined).length >= 2);
      expect(asks.filter(ask => ask !== undefined)).toHaveLength(1);
      expect(asks.filter(ask => ask === undefined).length).toBeGreaterThanOrEqual(2);
    });

    it('takes the figures away when the right to read them is taken away', async () => {
      let revoked = false;
      const heard = hearingOver(
        fakeClient({ [FERRET]: { id: 'root', state: 'working' }, [COST]: () => liveCost([ROOT_WORKING]) }),
      );
      const renderer = mount(
        <SessionAnalyticsSurface
          connection={daemonA}
          client={heard.client}
          scope={scope}
          requestAnalytics={async () => {
            if (revoked) throw new DaemonResponseError(403, 'no grant', 'grant_denied');
            return rawResponse([RUNNING_ROW], undefined);
          }}
          requestFleetAnalytics={fleet([])}
          timePlaced
          rereadMs={5}
          liveMs={1_000_000}
        />,
      );
      await settle();
      expect(text(renderer)).toContain('$2.50');
      revoked = true;
      heard.emit(FerretsChanged, { ferret: 'root', generation: 1 });
      await pause();
      expect(text(renderer)).toContain('Cost could not load');
      expect(text(renderer)).not.toContain('$2.50');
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
