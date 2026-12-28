import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import { fakeConversation } from '../../../../../plugins/conversation/contract/testing/index.ts';
import { fakeLogins, sampleLogin } from '../../../../../plugins/logins/contract/testing/index.ts';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import {
  Harnesses,
  Runners,
  type FerretId,
  type TurnUsage,
  type UsageReader,
} from '../../../../ferrets/contract/index.ts';
import { FakeHarness, FakeRunner, T0 } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { ok } from '@ferretry/std';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { testHost } from '../../../testing/index.ts';

/**
 * M4 / audit A fix 1: `GET /v1/usage/insights` through the daemon, the REAL Ferrets and the REAL Usage halves as the
 * generated registry builds them. The index holds every stopped ferret's exact token figures. The owner (and a person)
 * keeps the whole fleet; a FERRET caller sees only its own lineage (itself and its descendants, Ferrets' `mayTouch`):
 * naming a ferret outside it is refused (403), and an unscoped query is narrowed to the lineage, so no aggregate or raw
 * row carries another ferret's tokens. The caller's standing is the Gate stand-in's `ferretStanding`, the same
 * `credential.tokenClass: 'ferret'` the production Gate admits a ferret bearer with
 * (`core/gate/tests/unit/daemon/usage-insights-caller.test.ts` runs the real `GateAdmission` over the shipped
 * `GET /v1/usage/insights` descriptor). Fixture values only.
 */

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

/** A harness whose usage reader answers the turns each ferret was given, by id. */
class SpendingHarness extends FakeHarness {
  readonly spent = new Map<string, readonly TurnUsage[]>();
  /** Ferrets whose usage reader fails: the index counts them pending, which is daemon-wide evidence. */
  readonly unreadable = new Set<string>();
  override readonly usage: UsageReader = {
    turns: async (ferret): Promise<readonly TurnUsage[]> => {
      if (this.unreadable.has(String(ferret))) throw new Error('transcript unreadable');
      return this.spent.get(String(ferret)) ?? [];
    },
  };
}

const turn = (inputTokens: number, outputTokens: number): TurnUsage => ({
  turn: 1,
  at: T0,
  model: 'claude-sonnet-4-5',
  inputTokens,
  outputTokens,
});

/**
 * Conversation's per-turn read over the turns a test handed each ferret: Usage builds a finished ferret's row from Context's
 * fold of exactly this read (one usage event per request). A ferret named in `unreadable` answers a refusal: it has no row figures.
 */
const conversationOver = (
  spentOf: (ferret: string) => readonly TurnUsage[] | undefined,
  unreadable: (ferret: string) => boolean = () => false,
) => ({
  ...fakeConversation(),
  events: async (ferret: string, options?: { readonly from?: number }) => {
    const turns = unreadable(ferret) ? undefined : spentOf(ferret);
    if (turns === undefined)
      return { ok: false as const, error: { code: 'unreadable', message: 'transcript unreadable' } };
    const from = options?.from ?? 0;
    return ok({
      v: 1,
      file: `transcript-${ferret}`,
      from,
      end: 100 * turns.length,
      size: 100 * turns.length,
      checkpoint: 'c',
      spendFromOffset: 0,
      events:
        from > 0
          ? []
          : turns.map((each, index) => ({
              kind: 'usage' as const,
              offset: 100 * index,
              length: 100,
              at: String(each.at),
              messageId: `m-${ferret}-${String(index)}`,
              cachePolicy: 'write-ttl' as const,
              model: each.model,
              input: each.inputTokens,
              output: each.outputTokens,
              cacheRead: 0,
              cacheWrite: 0,
              cacheWrite5m: 0,
              cacheWrite1h: 0,
              reasoning: 0,
              contextTokens: each.inputTokens,
              contextWindow: 200_000,
            })),
    });
  },
});

const CALLER_HEADER = 'x-test-caller';

const world = async (unreadableVictim = false) => {
  const harness = new SpendingHarness();
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      real('ferrets'),
      real('usage'),
      real('packs'),
      implementDaemon(
        definePlugin({
          id: 'claude-code',
          title: 'Claude Code (fake)',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
        }),
        { build: () => ({ hooks: { 'harnesses:claude-code': harness } }) },
      ),
      implementDaemon(
        definePlugin({
          id: 'terminals',
          title: 'Terminals (fake)',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
        }),
        { build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }) },
      ),
    ],
    gate: new StandInAdmission(request => {
      const caller = request.headers.get(CALLER_HEADER);
      return caller === null ? ownerStanding() : ferretStanding(caller as FerretId);
    }),
    fakes: {
      gate: new FakeGate(),
      vault: new FakeVault(),
      asks: new StubAsksV2(),
      conversation: conversationOver(
        ferret => harness.spent.get(ferret),
        ferret => harness.unreadable.has(ferret),
      ),
      logins: fakeLogins([sampleLogin('work')]),
    },
  });
  const begin = async (parent?: string): Promise<string> => {
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder: '/work/project', ...(parent === undefined ? {} : { parent }) },
    });
    expect([started.status, JSON.stringify(started.json())]).toEqual([201, expect.anything()]);
    const { id } = started.json<{ id: string }>();
    expect((await host.request('POST', `/v1/ferrets/${id}/stop`)).status).toBe(200);
    return id;
  };
  // lead -> helper -> grandHelper is one lineage; victim is a stranger with its own tokens.
  const lead = await begin();
  const helper = await begin(lead);
  const grandHelper = await begin(helper);
  const victim = await begin();
  harness.spent.set(lead, [turn(100, 10)]);
  harness.spent.set(helper, [turn(200, 20)]);
  harness.spent.set(grandHelper, [turn(300, 30)]);
  harness.spent.set(victim, [turn(1200, 300)]);
  if (unreadableVictim) harness.unreadable.add(victim);
  await host.runJob('usage-ingest');
  const insights = async (caller: string | undefined, query: Record<string, string>) =>
    await host.request('GET', '/v1/usage/insights', {
      ...(caller === undefined ? {} : { headers: { [CALLER_HEADER]: caller } }),
      query,
    });
  return { host, lead, helper, grandHelper, victim, insights };
};

type Raw = { results: { id: string; inputTokens: number | null }[] };
type Aggregate = { results: { sessions: number; inputTokens: { value: number | null } }[] };

test('M4 owner keeps the whole fleet: a chosen session and the unscoped raw list', async () => {
  const { host, victim, lead, insights } = await world();
  try {
    const one = await insights(undefined, { q: '{}', session: victim });
    expect(one.status).toBe(200);
    expect(one.json<Raw>().results[0]).toMatchObject({ id: victim, inputTokens: 1200, outputTokens: 300 });
    const all = await insights(undefined, { q: '{}' });
    expect(all.status).toBe(200);
    expect(all.json<Raw>().results.map(row => row.id)).toContain(victim);
    expect(all.json<Raw>().results.map(row => row.id)).toContain(lead);
  } finally {
    await host.stop();
  }
});

test('M4 an unrelated ferret asking for a chosen victim session is refused and sees no victim figure', async () => {
  const { host, victim, lead, insights } = await world();
  try {
    const other = await insights(lead, { q: '{}', session: victim });
    expect(other.status).toBe(403);
    expect(JSON.stringify(other.json())).not.toContain('1200');
    // a ferret the registry has never heard of is a stranger to everything but itself
    const unknown = await insights('unrelated', { q: '{}', session: victim });
    expect(unknown.status).toBe(403);
  } finally {
    await host.stop();
  }
});

test('M4 an unscoped raw query by a ferret is narrowed to its own lineage (no victim row, no victim figure)', async () => {
  const { host, victim, lead, helper, grandHelper, insights } = await world();
  try {
    const mine = await insights(lead, { q: '{}' });
    expect(mine.status).toBe(200);
    const ids = mine
      .json<Raw>()
      .results.map(row => row.id)
      .sort();
    expect(ids).toEqual([lead, helper, grandHelper].sort());
    expect(mine.json<{ scope: { indexed: number; matched: number }; index: { sessions: number } }>()).toMatchObject({
      scope: { indexed: 3, matched: 3 },
      index: { sessions: 3 },
    });
    expect(JSON.stringify(mine.json())).not.toContain(victim);

    const stranger = await insights('unrelated', { q: '{}' });
    expect(stranger.status).toBe(200);
    expect(stranger.json<Raw>().results).toEqual([]);
    expect(stranger.json<{ scope: { indexed: number } }>().scope.indexed).toBe(0);
    expect(JSON.stringify(stranger.json())).not.toContain('1200');
  } finally {
    await host.stop();
  }
});

test('M4 questions that come together share one read of the index, and each caller still sees its own rows only', async () => {
  const { host, victim, lead, helper, grandHelper, insights } = await world();
  try {
    const idsOf = (response: { json<T>(): T }) =>
      response
        .json<Raw>()
        .results.map(row => row.id)
        .toSorted();
    const everyone = [lead, helper, grandHelper, victim].toSorted();
    for (const order of [0, 1]) {
      const callers = order === 0 ? [undefined, lead, 'unrelated', victim] : [victim, 'unrelated', lead, undefined];
      const seen = new Map<string | undefined, readonly string[]>();
      await Promise.all(callers.map(async caller => seen.set(caller, idsOf(await insights(caller, { q: '{}' })))));
      expect(seen.get(undefined)).toEqual(everyone);
      expect(seen.get(lead)).toEqual([lead, helper, grandHelper].toSorted());
      expect(seen.get(victim)).toEqual([victim]);
      expect(seen.get('unrelated')).toEqual([]);
    }
  } finally {
    await host.stop();
  }
});

test('M4 an aggregate by a ferret sums only its own lineage; a helper never sees its lead', async () => {
  const { host, lead, helper, insights } = await world();
  try {
    const owner = await insights(undefined, { q: 'sum(tokens_input)' });
    const sums = (response: { json<T>(): T }) => {
      const row = response.json<Aggregate>().results[0];
      return row === undefined ? undefined : { sessions: row.sessions, input: row.inputTokens.value };
    };
    expect(sums(owner)).toEqual({ sessions: 4, input: 1800 }); // 100 + 200 + 300 + 1200
    const asLead = await insights(lead, { q: 'sum(tokens_input)' });
    expect(sums(asLead)).toEqual({ sessions: 3, input: 600 }); // 100 + 200 + 300
    const asHelper = await insights(helper, { q: '{}' });
    expect(asHelper.json<Raw>().results.map(row => row.id)).not.toContain(lead);
    expect((await insights(helper, { q: '{}', session: lead })).status).toBe(403);
    expect((await insights(helper, { q: '{}', session: helper })).status).toBe(200);
  } finally {
    await host.stop();
  }
});

test('audit A fix 2 the index evidence a ferret reads is the same whether or not an unrelated ferret transcript is readable', async () => {
  const normal = await world(false);
  const broken = await world(true);
  try {
    const ok = (await normal.insights(normal.lead, { q: '{}' })).json<{
      index: Record<string, unknown>;
      scope: unknown;
    }>();
    const bad = (await broken.insights(broken.lead, { q: '{}' })).json<{
      index: Record<string, unknown>;
      scope: unknown;
    }>();
    expect(bad.index).toEqual(ok.index);
    expect(bad.scope).toEqual(ok.scope);
    // Recomputed from the three authorized rows; the daemon-wide refresh state is not represented per lineage, so it is absent.
    expect(ok.index).toEqual({
      schemaVersion: expect.any(Number),
      sessions: 3,
      tokenSessions: 3,
      transcriptSources: 3,
      indexedTranscriptSources: 3,
    });
    // The owner still reads the daemon-wide state, and it does see the unreadable ferret.
    const owner = (await broken.insights(undefined, { q: '{}' })).json<{ index: Record<string, unknown> }>();
    expect(owner.index.pendingTranscriptSources).toBe(1);
    expect(owner.index.refreshing).toBe(false);
  } finally {
    await normal.host.stop();
    await broken.host.stop();
  }
});

test('audit A fix 2 a ferret index counts its own lineage known tokens, not a global count capped by its size', async () => {
  const { host, lead, insights } = await world();
  try {
    // An unscoped query narrowed to the lead's lineage: three sessions, all with tokens.
    const answer = (await insights(lead, { q: '{}' })).json<{
      index: { indexedTranscriptSources: number; tokenSessions: number };
    }>();
    expect(answer.index.indexedTranscriptSources).toBe(answer.index.tokenSessions);
  } finally {
    await host.stop();
  }
});
