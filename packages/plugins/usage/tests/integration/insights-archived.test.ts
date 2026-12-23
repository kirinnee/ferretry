import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import ferrets from '@ferretry/core-ferrets/daemon';
import { FakeHarness, FakeRunner } from '@ferretry/core-ferrets/contract/testing';
import {
  ArchiveKeeps,
  FerretFiles,
  FerretsPort,
  type ArchiveKeepSource,
  Harnesses,
  Runners,
  type FerretId,
} from '@ferretry/core-ferrets/contract';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import usage from '../../daemon/index.ts';

// docs/session-archive.md ("Analytics"): an autonomous ferret leaves the live list 72 h after it ended, and the rows
// Insights ingested when it ended must stay. Over the REAL Ferrets (its archive path and lineage index) and the real
// Usage wiring in one host; only the harness and the terminal runner are stood in.

const HOUR_MS = 3_600_000;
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
  { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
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

const world = async () =>
  await testHost({
    everyDirectory: true,
    plugins: [
      ferrets,
      usage,
      harnessPlugin,
      runnerPlugin,
      keeper('board', { kind: 'board', cards: async () => [] }),
      keeper('agenda', { kind: 'agenda', hasOpenItem: async () => false }),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: {
      gate: new FakeGate(),
      vault: new FakeVault(),
      asks: new StubAsksV2(),
      conversation: fakeConversation(),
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

/** How many rows Insights holds for this ferret, after one more ingestion pass. */
const rows = async (h: TestHost, id: string): Promise<number> => {
  await h.runJob('usage-ingest');
  const answer = await h.request('GET', '/v1/usage/insights', { query: { q: 'count by (status)', session: id } });
  return answer.json<{ results: { sessions: number }[] }>().results[0]?.sessions ?? 0;
};

/** The ferret ends, and 73 hours later the retention runner archives it. */
const archivedLater = async (h: TestHost, name: string, ingestFirst: boolean): Promise<FerretId> => {
  const id = await endedFerret(h, name);
  if (ingestFirst) expect(await rows(h, id)).toBe(1);
  await daysPass(h, 73 * HOUR_MS);
  await archiveOlderThan(h, 72);
  expect((await h.request('GET', '/v1/archived-sessions')).json<{ count: number }>().count).toBe(1);
  return id;
};

describe('Insights keep an archived ferret', () => {
  test('the row ingested when it ended is still there after the 72 h archive and a sweep', async () => {
    const h = await world();
    const id = await archivedLater(h, 'aniya', true);
    expect(await rows(h, id)).toBe(1);
    await h.stop();
  });

  test('a row that was never kept, or was swept before, comes back once, however many passes run', async () => {
    const h = await world();
    const id = await archivedLater(h, 'aniya', false);
    expect(await rows(h, id)).toBe(1);
    expect(await rows(h, id)).toBe(1);
    await h.stop();
  });

  test('a purged ferret’s row goes with its folder', async () => {
    const h = await world();
    const id = await archivedLater(h, 'aniya', true);
    expect(await h.retention.remove('ferret', id)).toEqual({ done: true });
    await settle(h);
    expect(await rows(h, id)).toBe(0);
    await h.stop();
  });

  test('a ferret whose record could not be loaded at boot keeps its row: it is in neither list, its folder is there', async () => {
    const h = await world();
    const id = await endedFerret(h, 'aniya');
    expect(await rows(h, id)).toBe(1);
    h.state('ferrets').plant(FerretFiles, '{not json', id);

    const again = await h.restart();
    expect((await again.request('GET', '/v1/ferrets')).json<{ id: string }[]>().map(each => each.id)).not.toContain(id);

    expect(await rows(again, id)).toBe(1);
    await again.stop();
  });

  test('its launch history is read as before the archive, and a purged or an unknown ferret has none', async () => {
    const h = await world();
    const id = await endedFerret(h, 'aniya');
    // Usage's port is the one Insights and the Context reader ask; `undefined` marks every figure of the ferret "at least".
    const timeline = (ferret: string) => h.provided(FerretsPort, 'usage').loginTimeline?.(ferret as FerretId);
    const live = await timeline(id);
    expect(live).toMatchObject({ transcripts: 1 });

    await daysPass(h, 73 * HOUR_MS);
    await archiveOlderThan(h, 72);
    expect(await timeline(id)).toEqual(live);
    expect(await timeline('mw0-unknown')).toBeUndefined();

    expect(await h.retention.remove('ferret', id)).toEqual({ done: true });
    await settle(h);
    expect(await timeline(id)).toBeUndefined();
    await h.stop();
  });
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
