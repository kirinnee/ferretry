import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeHarness, FakeRunner } from '@ferretry/core-ferrets/contract/testing';
import {
  ArchiveKeeps,
  type ArchiveKeepSource,
  FerretFiles,
  Harnesses,
  Runners,
  type FerretId,
} from '@ferretry/core-ferrets/contract';
import ferrets from '@ferretry/core-ferrets/daemon';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import conversation from '@ferretry/plugin-conversation/daemon';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { ContextAnalysis } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';

// docs/session-archive.md: a READ of an archived ferret's transcript (Context, the chat, the commands filler) answers from the
// record on disk and brings nothing back to the live list. Over the REAL Ferrets (archive path, lineage index), the real
// Conversation reader and the real Usage wiring in one host; only the harness and the terminal runner are stood in.

const HOUR_MS = 3_600_000;
const HARNESS = new FakeHarness();
const harnessPlugin = implementDaemon(
  definePlugin({
    id: 'claude-code',
    title: 'Claude Code (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
  }),
  { build: () => ({ hooks: { 'harnesses:claude-code': HARNESS } }) },
);
const runnerPlugin = implementDaemon(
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
);

/** Board and Agenda each say what keeps a ferret live; the archive waits for both. Neither holds anything here. */
const keeper = (id: 'board' | 'agenda', item: ArchiveKeepSource) =>
  implementDaemon(
    definePlugin({
      id,
      title: id,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: ArchiveKeeps }] },
    }),
    { build: () => ({ hooks: { 'session.archive-keeps': () => [{ id, item }] } }) },
  );

const world = async (): Promise<TestHost> =>
  await testHost({
    everyDirectory: true,
    plugins: [
      ferrets,
      conversation,
      usage,
      harnessPlugin,
      runnerPlugin,
      keeper('board', { kind: 'board', cards: async () => [] }),
      keeper('agenda', { kind: 'agenda', hasOpenItem: async () => false }),
    ],
    config: { 'usage.yaml': { timeZone: 'UTC' } },
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gate: new FakeGate(),
      vault: new FakeVault(),
      asks: new StubAsksV2(),
      mailbox: new FakeMailbox(),
      logins: fakeLogins([sampleLogin('work')]),
    },
  });

const settle = async (h: TestHost): Promise<void> => {
  for (let turn = 0; turn < 40; turn += 1) {
    await h.clock.advance(0);
    await Bun.sleep(0);
  }
  await h.settle();
};

const endedFerret = async (h: TestHost, name: string): Promise<FerretId> => {
  const started = await h.request('POST', '/v1/ferrets', {
    body: { name, folder: `/work/${name}` },
    headers: { 'x-fy-request-id': randomUUID() },
  });
  const id = started.json<{ id: FerretId }>().id;
  await h.request('POST', `/v1/ferrets/${id}/stop`, { body: {} });
  await settle(h);
  return id;
};

/** What the kernel's retention runner does: archive what ended before the cutoff. */
const archiveOlderThan = async (h: TestHost, hours: number): Promise<void> => {
  const cutoff = instantFromEpochMs(h.clock.nowMs() - hours * HOUR_MS);
  for (const due of await h.retention.due('ferret', 'archive', cutoff, 100))
    await h.retention.archive('ferret', due.id);
  await settle(h);
};

/** One Claude request line: 3 in, 1,000 out, nothing cached. */
const requestLine = (n: number, at: number): string =>
  JSON.stringify({
    type: 'assistant',
    uuid: `u${String(n)}`,
    sessionId: 's',
    timestamp: new Date(at).toISOString(),
    message: {
      id: `m${String(n)}`,
      model: 'claude-sonnet-5-5',
      role: 'assistant',
      type: 'message',
      content: [{ type: 'text', text: 'x' }],
      usage: { input_tokens: 3, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  });
const bytesOf = (...lines: string[]): Uint8Array => new TextEncoder().encode(`${lines.join('\n')}\n`);

const archivedCount = async (h: TestHost): Promise<number> =>
  (await h.request('GET', '/v1/archived-sessions')).json<{ count: number }>().count;
const liveIds = async (h: TestHost): Promise<string[]> =>
  (await h.request('GET', '/v1/ferrets')).json<{ id: string }[]>().map(each => each.id);

/** Five ferrets that each ran one request, ended, and were archived 73 h later. */
const archivedFive = async (h: TestHost): Promise<FerretId[]> => {
  const ids: FerretId[] = [];
  for (let each = 0; each < 5; each += 1) ids.push(await endedFerret(h, `five${String(each)}`));
  for (const id of ids) HARNESS.bytes.set(id, bytesOf(requestLine(1, h.clock.nowMs())));
  await daysPass(h, 73 * HOUR_MS);
  await archiveOlderThan(h, 72);
  expect(await archivedCount(h)).toBe(5);
  expect(await liveIds(h)).toEqual([]);
  return ids;
};

/** Asks every archived ferret through `ask`, then says what stands: the answers come last, so a refusal never hides what the reads did. */
const afterReading = async (
  h: TestHost,
  ids: readonly FerretId[],
  ask: (id: FerretId) => Promise<{ readonly status: number; json<T>(): T }>,
) => {
  const answers = [];
  for (const id of ids) answers.push(await ask(id));
  await settle(h);
  return { answers, archived: await archivedCount(h), live: await liveIds(h) };
};
const nothingBack = { archived: 5, live: [] };

describe('a read of an archived ferret’s transcript brings nothing back', () => {
  test('one Context read of each of five archived ferrets: still archived (not brought back to the live list), the figures right', async () => {
    const h = await world();
    try {
      const ids = await archivedFive(h);
      const seen = await afterReading(
        h,
        ids,
        async id => await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } }),
      );
      expect({ archived: seen.archived, live: seen.live }).toEqual(nothingBack);
      for (const answer of seen.answers) {
        // The answer's own words when it is not a 200.
        if (answer.status !== 200) throw new Error(`${String(answer.status)} ${JSON.stringify(answer.json())}`);
        const body = answer.json<ContextAnalysis>();
        expect(body.partial).toBeNull();
        expect(body.kpis).toMatchObject({ ferrets: 1, calls: 1 });
      }
    } finally {
      await h.stop();
    }
  }, 120_000);

  test('one chat read of each: still archived (not brought back to the live list), the messages there', async () => {
    const h = await world();
    try {
      const ids = await archivedFive(h);
      const seen = await afterReading(h, ids, async id => await h.request('GET', `/v1/ferrets/${id}/messages`));
      expect({ archived: seen.archived, live: seen.live }).toEqual(nothingBack);
      for (const answer of seen.answers) {
        if (answer.status !== 200) throw new Error(`${String(answer.status)} ${JSON.stringify(answer.json())}`);
        expect(JSON.stringify(answer.json())).toContain('x');
      }
    } finally {
      await h.stop();
    }
  }, 120_000);

  test('the commands filler over the five archived sessions: all counted, none brought back', async () => {
    const h = await world();
    try {
      const ids = await archivedFive(h);
      await h.runJob('usage-ingest');
      for (let pass = 0; pass < 6; pass += 1) {
        await h.runJob('usage-command-costs');
        await settle(h);
      }
      const day = (offsetDays: number): string =>
        new Date(h.clock.nowMs() + offsetDays * 86_400_000).toISOString().slice(0, 10);
      const answer = await h.request('GET', '/v1/usage/insights/commands', {
        query: { from: day(-6), to: day(1), tz: 'UTC' },
      });
      if (answer.status !== 200) throw new Error(`${String(answer.status)} ${JSON.stringify(answer.json())}`);
      expect({ archived: await archivedCount(h), live: await liveIds(h) }).toEqual(nothingBack);
      expect(answer.json<{ sessions: { counted: number; notCounted: number } }>().sessions).toEqual({
        counted: ids.length,
        notCounted: 0,
      });
    } finally {
      await h.stop();
    }
  }, 180_000);

  test('stored under OLDER rules and archived: the filler counts each again, none brought back', async () => {
    const h = await world();
    try {
      const ids = await archivedFive(h);
      const passes = async (): Promise<void> => {
        for (let pass = 0; pass < 6; pass += 1) {
          await h.runJob('usage-command-costs');
          await settle(h);
        }
      };
      const sessions = async (): Promise<{ counted: number; notCounted: number }> => {
        const day = (offsetDays: number): string =>
          new Date(h.clock.nowMs() + offsetDays * 86_400_000).toISOString().slice(0, 10);
        const answer = await h.request('GET', '/v1/usage/insights/commands', {
          query: { from: day(-6), to: day(1), tz: 'UTC' },
        });
        return answer.json<{ sessions: { counted: number; notCounted: number } }>().sessions;
      };
      await h.runJob('usage-ingest');
      await passes();
      expect(await sessions()).toEqual({ counted: 5, notCounted: 0 });

      // What an update to new counting rules finds: every stored answer was made under the old ones, and is not shown as right.
      let marked = 0;
      for (const database of h.state('usage').databases.values()) {
        try {
          marked += database.run('UPDATE analytics_command_sessions SET rules_version = 1').changes;
        } catch {
          // another store of Usage, without that table
        }
      }
      expect(marked).toBe(ids.length);
      expect(await sessions()).toEqual({ counted: 0, notCounted: 5 });

      await passes();
      expect(await sessions()).toEqual({ counted: 5, notCounted: 0 });
      expect({ archived: await archivedCount(h), live: await liveIds(h) }).toEqual(nothingBack);
    } finally {
      await h.stop();
    }
  }, 120_000);

  test('a purged ferret stays gone, and its read answers that it is', async () => {
    const h = await world();
    try {
      const ids = await archivedFive(h);
      const [gone, ...kept] = ids as [FerretId, ...FerretId[]];
      expect(await h.retention.remove('ferret', gone)).toEqual({ done: true });
      await settle(h);
      const answer = await h.request('GET', `/v1/ferrets/${gone}/context`, { query: { scope: 'self' } });
      expect([404, 410]).toContain(answer.status);
      const seen = await afterReading(
        h,
        kept,
        async id => await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } }),
      );
      expect({ archived: seen.archived, live: seen.live }).toEqual({
        archived: 4,
        live: [],
      });
    } finally {
      await h.stop();
    }
  }, 120_000);

  test('a WRITE to an archived ferret still brings it back', async () => {
    const h = await world();
    try {
      const [id] = (await archivedFive(h)) as [FerretId, ...FerretId[]];
      const renamed = await h.request('POST', `/v1/ferrets/${id}/rename`, { body: { name: 'back-again' } });
      expect(renamed.status).toBeLessThan(300);
      await settle(h);
      expect(await liveIds(h)).toEqual([id]);
      expect(await archivedCount(h)).toBe(4);
    } finally {
      await h.stop();
    }
  }, 120_000);

  test('the record on disk decides what counts: a ferret whose spend starts after its first request counts only the later one', async () => {
    const h = await world();
    try {
      const ids = await archivedFive(h);
      const [id] = ids as [FerretId, ...FerretId[]];
      const first = requestLine(1, h.clock.nowMs());
      HARNESS.bytes.set(id, bytesOf(first, requestLine(2, h.clock.nowMs() + 1_000)));
      const record = JSON.parse(h.state('ferrets').raw(FerretFiles, id) ?? '{}') as { harnessConversation?: string };
      const conversation = record.harnessConversation ?? `conv-${id}`;
      h.state('ferrets').plant(
        FerretFiles,
        JSON.stringify({
          ...record,
          harnessConversation: conversation,
          spendFrom: { conversation, offset: new TextEncoder().encode(`${first}\n`).length },
        }),
        id,
      );
      const answer = await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } });
      if (answer.status !== 200) throw new Error(`${String(answer.status)} ${JSON.stringify(answer.json())}`);
      expect(answer.json<ContextAnalysis>().kpis).toMatchObject({ calls: 1 });
      expect(await archivedCount(h)).toBe(5);
    } finally {
      await h.stop();
    }
  }, 120_000);

  test('a HELD ferret reads as before (and is still held)', async () => {
    const h = await world();
    try {
      const id = await endedFerret(h, 'held');
      HARNESS.bytes.set(id, bytesOf(requestLine(1, h.clock.nowMs())));
      const body = (
        await h.request('GET', `/v1/ferrets/${id}/context`, { query: { scope: 'self' } })
      ).json<ContextAnalysis>();
      expect(body.kpis).toMatchObject({ ferrets: 1, calls: 1 });
      expect(await liveIds(h)).toEqual([id]);
      expect(await archivedCount(h)).toBe(0);
    } finally {
      await h.stop();
    }
  }, 120_000);
});

/**
 * Days pass. What the daemon wrote down for "in a moment" (the lineage index, 1 to 2 s) is written FIRST: a leap fires every timer without
 * a real turn of the loop, so a database call that starts inside it can never be answered, its database is taken for stuck and opened
 * again and again, and what asks it next waits on a clock nobody turns.
 */
async function daysPass(h: TestHost, by: number): Promise<void> {
  for (let second = 0; second < 5; second += 1) {
    await h.clock.advance(1_000);
    for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setImmediate(resolve));
  }
  await h.clock.advance(by);
}
