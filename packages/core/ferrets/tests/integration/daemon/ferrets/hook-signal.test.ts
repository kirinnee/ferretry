import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ApiRequest, CallStanding } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  FerretFiles,
  type FerretId,
  type FerretRecord,
  FerretSignal,
  type FerretSignalPayload,
} from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';
import { HOOK_CONVERSATION_LIMIT, HOOK_SIGNAL_LIMIT } from '../../../../daemon/lib/hook-signal/limiter.ts';

const HOOK_SIGNAL_REPORTS_PER_WINDOW = HOOK_SIGNAL_LIMIT.reports;

/**
 * `POST /v1/ferrets/hook-event` over the real Ferrets daemon half: the ferret is the credential's, never the body's,
 * the report reaches a taker of `ferret.signal` with the daemon's own time, and one ferret is rate-limited.
 */
const REPORT = '/v1/ferrets/hook-event';
const callerHeader = 'x-test-caller';
const standingFor = (request: ApiRequest): CallStanding => {
  const raw = request.headers.get(callerHeader);
  return raw?.startsWith('ferret:') === true ? ferretStanding(raw.slice(7) as FerretId) : ownerStanding();
};
const as = (ferret: string) => ({ headers: { [callerHeader]: `ferret:${ferret}` } });

const record = (id: string): FerretRecord => ({
  format: 1,
  id: ferretId(id),
  name: id,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${id}`,
  state: 'working',
  createdAt: T0,
  stateAt: T0,
});

/** Warden's seat, as a fake: a taker of the hook that keeps what it heard. */
function world() {
  const heard: FerretSignalPayload[] = [];
  const taker = implementDaemon(
    definePlugin({
      id: 'warden',
      title: 'Warden (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: FerretSignal }] },
    }),
    { build: () => ({ hooks: { 'ferret.signal': (payload: FerretSignalPayload) => void heard.push(payload) } }) },
  );
  const start = async (): Promise<TestHost> => {
    const first = await testHost({
      everyDirectory: true,
      plugins: [ferrets, taker],
      gate: new StandInAdmission(standingFor),
      fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
    });
    for (const each of [record('f1'), record('f2')])
      first.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
    return await first.restart();
  };
  return { heard, start };
}

describe('POST /v1/ferrets/hook-event', () => {
  test('a ferret’s report reaches the hook about that ferret, with the daemon’s time and nothing else', async () => {
    const { heard, start } = world();
    const h = await start();

    const response = await h.request('POST', REPORT, { ...as('f1'), body: { kind: 'waiting-permission' } });
    await h.settle();

    expect(response.status).toBe(202);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toEqual({ ferret: ferretId('f1'), kind: 'waiting-permission', at: expect.any(String) });
    expect(Object.keys(heard[0] ?? {}).toSorted()).toEqual(['at', 'ferret', 'kind']);
  });

  test('a report about ANOTHER ferret is refused: a body that names one is invalid and tells nobody', async () => {
    const { heard, start } = world();
    const h = await start();

    for (const body of [
      { kind: 'turn-done', ferret: 'f2' },
      { kind: 'turn-done', ferretId: 'f2' },
    ]) {
      const refused = await h.request('POST', REPORT, { ...as('f1'), body });
      expect(refused.status).toBe(400);
    }
    // The path form is another route, which a ferret may use only for itself and its helpers.
    const sibling = await h.request('POST', '/v1/ferrets/f2/signal', { ...as('f1'), body: { kind: 'working' } });
    expect(sibling.status).toBe(403);
    await h.settle();
    expect(heard).toEqual([]);
  });

  test('a person’s call is refused: the owner has no ferret behind it', async () => {
    const { heard, start } = world();
    const h = await start();

    const refused = await h.request('POST', REPORT, { body: { kind: 'turn-done' } });
    await h.settle();

    expect(refused.status).toBe(403);
    expect(refused.json<{ code: string }>().code).toBe('not_a_ferret');
    expect(heard).toEqual([]);
  });

  test('a ferret the daemon does not hold is a 404', async () => {
    const { heard, start } = world();
    const h = await start();

    const refused = await h.request('POST', REPORT, { ...as('ghost'), body: { kind: 'turn-done' } });
    await h.settle();

    expect(refused.status).toBe(404);
    expect(heard).toEqual([]);
  });

  test('one ferret is rate-limited, another is not, and a minute later it may report again', async () => {
    const { heard, start } = world();
    const h = await start();

    const answers: number[] = [];
    for (let at = 0; at < HOOK_SIGNAL_REPORTS_PER_WINDOW + 5; at += 1)
      answers.push((await h.request('POST', REPORT, { ...as('f1'), body: { kind: 'turn-done' } })).status);
    const other = await h.request('POST', REPORT, { ...as('f2'), body: { kind: 'turn-done' } });
    await h.clock.advance?.(61_000);
    const later = await h.request('POST', REPORT, { ...as('f1'), body: { kind: 'turn-done' } });
    await h.settle();

    expect(answers.filter(status => status === 202)).toHaveLength(HOOK_SIGNAL_REPORTS_PER_WINDOW);
    expect(answers.filter(status => status === 429)).toHaveLength(5);
    expect(other.status).toBe(202);
    expect(later.status).toBe(202);
    expect(heard).toHaveLength(HOOK_SIGNAL_REPORTS_PER_WINDOW + 2);
  });

  test('a conversation report is no signal: the Warden’s hook hears nothing, and it never uses up the signal window', async () => {
    const { heard, start } = world();
    const h = await start();
    const body = { kind: 'conversation-seen', conversation: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f' };

    const answers: number[] = [];
    for (let at = 0; at < HOOK_CONVERSATION_LIMIT.reports + 3; at += 1)
      answers.push((await h.request('POST', REPORT, { ...as('f1'), body })).status);
    // Every prompt of a busy ferret has reported; its turn still ends and is heard at once.
    const turn = await h.request('POST', REPORT, { ...as('f1'), body: { kind: 'turn-done' } });
    await h.settle();

    expect(answers.filter(status => status === 202)).toHaveLength(HOOK_CONVERSATION_LIMIT.reports);
    expect(answers.filter(status => status === 429)).toHaveLength(3);
    expect(turn.status).toBe(202);
    expect(heard.map(payload => payload.kind)).toEqual(['turn-done']);
  });

  test('a signal report over its window never takes a conversation report with it', async () => {
    const { start } = world();
    const h = await start();

    for (let at = 0; at < HOOK_SIGNAL_REPORTS_PER_WINDOW + 1; at += 1)
      await h.request('POST', REPORT, { ...as('f1'), body: { kind: 'turn-done' } });
    const seen = await h.request('POST', REPORT, {
      ...as('f1'),
      body: { kind: 'conversation-seen', conversation: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f' },
    });

    expect(seen.status).toBe(202);
  });
});
