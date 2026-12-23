import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeHarness, FakeLoginKind, FakeRunner, FakeRuntimeStart } from '@ferretry/core-ferrets/contract/testing';
import {
  ArchiveKeeps,
  type ArchiveKeepSource,
  Harnesses,
  Logins,
  RUNTIME_START_KEY,
  RuntimeStart,
  Runners,
  type FerretId,
} from '@ferretry/core-ferrets/contract';
import ferrets from '@ferretry/core-ferrets/daemon';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import conversation from '@ferretry/plugin-conversation/daemon';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import usage from '../../../daemon/index.ts';

// A budget counts the ferrets the archive took out of the live list this week: after a restart it looks through the archive. Over the
// REAL Ferrets (archive path, lineage index and its read-only door), the real Conversation reader and the real Usage wiring in one host
// (rig as in archived-reads.test.ts): every archived ferret of the week is counted AND none is brought back to the live list.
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

/** A start that names a login is checked by Runtimes' `runtime.start`: a stand-in that lets the login `work` through. */
const loginsPlugin = implementDaemon(
  definePlugin({
    id: 'logins',
    title: 'Logins (fake kind)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Logins, key: 'api-key' }] },
  }),
  { build: () => ({ hooks: { 'logins:api-key': new FakeLoginKind('api-key', ['work']) } }) },
);
const runtimesPlugin = implementDaemon(
  definePlugin({
    id: 'runtimes',
    title: 'Runtimes (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: RuntimeStart, key: RUNTIME_START_KEY }] },
  }),
  { build: () => ({ hooks: { 'runtime.start:runtimes': new FakeRuntimeStart() } }) },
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

const world = async (): Promise<TestHost> => {
  const vault = new FakeVault();
  await vault.put('LOGIN_WORK' as SecretName, 'fixture-not-a-credential');
  return await testHost({
    everyDirectory: true,
    plugins: [
      ferrets,
      conversation,
      usage,
      harnessPlugin,
      runnerPlugin,
      loginsPlugin,
      runtimesPlugin,
      keeper('board', { kind: 'board', cards: async () => [] }),
      keeper('agenda', { kind: 'agenda', hasOpenItem: async () => false }),
    ],
    config: { 'usage.yaml': { budgets: { work: { weekly: { trigger: 1000, hard: 2000 } } }, timeZone: 'UTC' } },
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gate: new FakeGate(),
      vault,
      asks: new StubAsksV2(),
      mailbox: new FakeMailbox(),
      logins: fakeLogins([sampleLogin('work')]),
    },
  });
};

/** Awaits `work` while turning the test clock: the background reads sleep on it, so a restart or a stop would wait on them forever. */
const driven = async <T>(h: TestHost, work: Promise<T>): Promise<T> => {
  let done = false;
  const running = work.finally(() => {
    done = true;
  });
  for (let turn = 0; turn < 3_000 && !done; turn += 1) {
    await h.clock.advance(0);
    await Bun.sleep(1);
  }
  return await running;
};

const settle = async (h: TestHost): Promise<void> => {
  for (let turn = 0; turn < 40; turn += 1) {
    await h.clock.advance(0);
    await Bun.sleep(0);
  }
  // The background reads (the budget's and the Insights index's) sleep on the test clock: keep it turning until they have settled.
  let done = false;
  const settled = h.settle().finally(() => {
    done = true;
  });
  for (let turn = 0; turn < 3_000 && !done; turn += 1) {
    await h.clock.advance(0);
    await Bun.sleep(1);
  }
  await settled;
};

const endedFerret = async (h: TestHost, name: string): Promise<FerretId> => {
  const started = await h.request('POST', '/v1/ferrets', {
    body: { name, folder: `/work/${name}`, login: 'work' },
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

const nothingBack = { archived: 5, live: [] };

const driveJob = async (h: TestHost, job: string): Promise<void> => {
  let done = false;
  const run = h.runJob(job).finally(() => {
    done = true;
  });
  for (let turn = 0; turn < 3_000 && !done; turn += 1) {
    await h.clock.advance(0);
    await Bun.sleep(1);
  }
  await run;
};

/** Five ferrets on the budgeted login that each ran one request, ended, and were archived 73 h later: the request is dated then, inside the week. */
const archivedFiveThisWeek = async (h: TestHost): Promise<FerretId[]> => {
  const ids: FerretId[] = [];
  for (let each = 0; each < 5; each += 1) ids.push(await endedFerret(h, `five${String(each)}`));
  await daysPass(h, 73 * HOUR_MS);
  for (const id of ids) HARNESS.bytes.set(id, bytesOf(requestLine(1, h.clock.nowMs())));
  await archiveOlderThan(h, 72);
  expect(await archivedCount(h)).toBe(5);
  expect(await liveIds(h)).toEqual([]);
  return ids;
};

type BudgetView = { partial?: true; measured: boolean; requests?: number };
const budgetOf = async (h: TestHost): Promise<BudgetView | undefined> =>
  (await h.request('GET', '/v1/usage/budgets')).json<{ budgets: { budget: BudgetView }[] }>().budgets[0]?.budget;

describe('the budget looks through the archive after a restart', () => {
  test('five archived ferrets of this week: still archived AND counted (not brought back to the live list)', async () => {
    let h = await world();
    try {
      await archivedFiveThisWeek(h);
      // The restart empties the meter: the past is read again, the archived ferrets of the week too.
      h = await driven(h, h.restart());
      await settle(h);
      let view = await budgetOf(h);
      for (let round = 0; round < 40 && !(view?.measured === true && view.partial !== true); round += 1) {
        await driveJob(h, 'usage-budget');
        await settle(h);
        view = await budgetOf(h);
        await h.clock.advance(60_000);
      }

      expect(view?.partial).not.toBe(true);
      expect(view?.requests).toBe(5);
      expect({ archived: await archivedCount(h), live: await liveIds(h) }).toEqual(nothingBack);
    } finally {
      await driven(h, h.stop());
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
