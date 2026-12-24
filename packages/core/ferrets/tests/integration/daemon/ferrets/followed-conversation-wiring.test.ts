import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ApiRequest, CallStanding } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { type ConversationFollowProof, type FerretId, Harnesses, Runners } from '../../../../contract/index.ts';
import { ConversationLeaseFiles, FerretHistoryFiles } from '../../../../contract/state.ts';
import { FAKE_HARNESS_FACTS, FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';
import { runtimesPlugin } from './runtimes-plugin.ts';

/**
 * The follower as the daemon wires it (`daemon/features/hook-signal.feature.ts`): a REAL hook report over the route, the real
 * registry, service, lease store and runner lookup, and only the harness and the runner are stand-ins. Each wire has a test that
 * goes red without it: the registry's other holders, the lease port, the pane's pid.
 */
const REPORT = '/v1/ferrets/hook-event';
const NEW = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const callerHeader = 'x-test-caller';
const standingFor = (request: ApiRequest): CallStanding => {
  const raw = request.headers.get(callerHeader);
  return raw?.startsWith('ferret:') === true ? ferretStanding(raw.slice(7) as FerretId) : ownerStanding();
};

const harnessPlugin = (harness: FakeHarness) =>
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
  );
const runnerPlugin = (runner: FakeRunner) =>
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
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

const OLD = '0b7e4c1a-1d2f-4c3b-9a8e-7f6d5c4b3a21';
const SOURCE = '55555555-5555-4555-8555-555555555555';

/** A harness that writes a real conversation id on a start (the fake's own ids are no uuid, so nothing could hold a lease of them). */
class ConversationHarness extends FakeHarness {
  override async start(...args: Parameters<FakeHarness['start']>) {
    const started = await super.start(...args);
    return started.ok ? { ...started, value: { ...started.value, harnessConversation: OLD } } : started;
  }
}

async function boot() {
  const harness = new ConversationHarness('claude-code', '/home/agent-homes', {
    ...FAKE_HARNESS_FACTS,
    historyPool: 'claude',
  });
  const runner = new FakeRunner();
  const asked: { reported: string; bound: string }[] = [];
  const homes: string[] = [];
  const control = { proof: { proved: true, cleared: false, size: 10 } as ConversationFollowProof };
  harness.followedConversation = async ({ reported, bound }) => {
    asked.push({ reported, bound });
    return control.proof;
  };
  harness.followConversation = async (_ferret, conversation) => {
    homes.push(conversation);
    return true;
  };
  const host: TestHost = await testHost({
    plugins: [ferrets, harnessPlugin(harness), runnerPlugin(runner), runtimesPlugin()],
    gate: new StandInAdmission(standingFor),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
    everyDirectory: true,
  });
  const start = async (folder: string): Promise<FerretId> => {
    const started = await host.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': randomUUID() },
      body: { folder, prompt: 'Work.' },
    });
    expect(started.status).toBeLessThan(300);
    await host.settle();
    return started.json<{ id: FerretId }>().id;
  };
  const conversationOf = async (ferret: FerretId): Promise<string | undefined> =>
    (await host.request('GET', `/v1/ferrets/${ferret}`)).json<{ harnessConversation?: string }>().harnessConversation;
  const report = async (ferret: FerretId, conversation: string) =>
    await host.request('POST', REPORT, {
      headers: { [callerHeader]: `ferret:${ferret}` },
      body: { kind: 'conversation-seen', conversation },
    });
  /** Waits for a condition (the judge runs in the background after the route answered), never for a time. */
  const until = async (done: () => Promise<boolean>): Promise<void> => {
    for (let at = 0; at < 400 && !(await done()); at += 1) {
      await host.settle();
      await Bun.sleep(5);
    }
  };
  /** The kinds of the events in a ferret's own journal, in order. */
  const events = async (ferret: FerretId) =>
    (await host.request('GET', `/v1/ferrets/${ferret}/events`)).json<
      { type: string; data?: Record<string, unknown> }[]
    >();
  const journal = async (ferret: FerretId): Promise<string[]> => (await events(ferret)).map(event => event.type);
  const lease = (conversation: string): { holder: { pid: number; session: string } } | undefined => {
    // The test host keeps the files in memory (a lease is written as bytes); only the lock's folder is a real one.
    const bytes = host.state('ferrets').rawBytes(ConversationLeaseFiles, `claude/${conversation}.lease`);
    return bytes === undefined
      ? undefined
      : (JSON.parse(new TextDecoder().decode(bytes)) as { holder: { pid: number; session: string } });
  };
  return { host, harness, runner, control, asked, homes, start, conversationOf, report, until, lease, journal, events };
}

describe('a hook report of another conversation, over the daemon as wired', () => {
  test('a proved conversation is written into the record and the home, and its lease is the pane’s', async () => {
    const w = await boot();
    const ferret = await w.start('/work/a');
    expect(await w.conversationOf(ferret)).toBe(OLD);

    expect((await w.report(ferret, NEW)).status).toBe(202);
    await w.until(async () => (await w.journal(ferret)).includes('session.conversation_followed'));
    // The line is journalled while the lease still stands on the daemon's own pid (it moves to the pane right after): wait for the move.
    await w.until(async () => w.lease(NEW)?.holder.pid !== process.pid);

    expect(await w.conversationOf(ferret)).toBe(NEW);
    expect(w.asked).toEqual([{ reported: NEW, bound: OLD }]);
    expect(w.homes).toEqual([NEW]);
    // The lease port is the daemon's own (the wire gone: no lease of the new conversation), and the pid is the PANE's: the
    // runner's lookup gone, the lease would stay on the daemon's own pid.
    expect(w.lease(NEW)?.holder.session).toBe(ferret);
    expect(w.lease(NEW)?.holder.pid).not.toBe(process.pid);
    expect(w.lease(NEW)?.holder.pid).toBeGreaterThanOrEqual(1000);
  });

  test('the way back is taken onto a conversation the ferret’s own journal names, and never onto another ancestor', async () => {
    const w = await boot();
    const ferret = await w.start('/work/a');
    expect((await w.report(ferret, NEW)).status).toBe(202);
    await w.until(async () => (await w.journal(ferret)).includes('session.conversation_followed'));
    w.control.proof = { proved: true, cleared: true, back: true, size: 10 };

    // The source of a fork: the lineage names it, no record in the registry does, and this ferret was never in it.
    expect((await w.report(ferret, SOURCE)).status).toBe(202);
    await w.until(async () => (await w.journal(ferret)).includes('session.conversation_not_followed'));
    expect(await w.conversationOf(ferret)).toBe(NEW);
    expect(w.lease(SOURCE)).toBeUndefined();

    expect((await w.report(ferret, OLD)).status).toBe(202);
    await w.until(async () => (await w.conversationOf(ferret)) === OLD);
    expect(await w.conversationOf(ferret)).toBe(OLD);
  });

  test('a journal with a torn last line, or a line of another ferret, takes no ferret back, whatever its sound lines say', async () => {
    for (const planted of [
      (sound: string) => `${sound}{"schemaVersion":1,"sequen`,
      (sound: string, ferret: string) => sound.replaceAll(ferret, SOURCE),
    ]) {
      const w = await boot();
      const ferret = await w.start('/work/a');
      expect((await w.report(ferret, NEW)).status).toBe(202);
      const files = w.host.state('ferrets');
      const raw = () => files.raw(FerretHistoryFiles, ferret) ?? '';
      await w.until(async () => raw().includes('session.conversation_followed'));
      files.plant(FerretHistoryFiles, planted(raw(), ferret), ferret);
      expect(raw()).toContain('session.conversation_followed');
      w.control.proof = { proved: true, cleared: true, back: true, size: 10 };

      expect((await w.report(ferret, OLD)).status).toBe(202);
      await w.until(async () => raw().includes('session.conversation_not_followed'));
      expect(raw()).toContain('session.conversation_not_followed');
      expect(await w.conversationOf(ferret)).toBe(NEW);
    }
  });

  test('another ferret’s record that names the conversation refuses it, however well it is proved', async () => {
    const w = await boot();
    const mine = await w.start('/work/a');
    const other = await w.start('/work/b');
    // The other ferret goes on in NEW itself, so its record names it.
    expect((await w.report(other, NEW)).status).toBe(202);
    await w.until(async () => (await w.conversationOf(other)) === NEW);
    w.homes.length = 0;

    expect((await w.report(mine, NEW)).status).toBe(202);
    // The judge's own answer is in the ferret's journal: wait for it, not for a time.
    await w.until(async () => (await w.journal(mine)).some(type => type.startsWith('session.conversation_')));

    expect(await w.journal(mine)).toContain('session.conversation_not_followed');
    // The other ferret still runs and holds a lease too: only the REGISTRY's answer is this sentence, so a lease refusal (which
    // says something else) cannot make this test pass without the record check.
    expect((await w.events(mine)).find(event => event.type === 'session.conversation_not_followed')?.data?.why).toBe(
      'that conversation is another ferret’s',
    );
    expect(await w.conversationOf(mine)).toBe(OLD);
    expect(w.homes).toEqual([]);
    expect(w.lease(NEW)?.holder.session).toBe(other);
  });
});
