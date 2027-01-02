import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import daemon, { CODEX_PASSIVE_USAGE_JOB } from '../../../daemon/index.ts';
import { LoginListSchema } from '../../../contract/index.ts';
import { CREDENTIAL_LIST_FRESH_MS } from '../../../daemon/lib/credentials/credentials-service.ts';
import { emptyVault } from '../../support/fake-vault.ts';

const event = (used: number, timestamp?: string) =>
  JSON.stringify({
    ...(timestamp === undefined ? {} : { timestamp }),
    type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { primary: { used_percent: used } } },
  }) + '\n';

/** When the ferret of every row was made. */
const MADE = '2026-11-01T00:00:00.000Z';

async function rig(text: string, login: string, stateAt: string, mtimeMs: number) {
  const ferrets = new FakeFerrets();
  const id = ferretId('review-only');
  const record = (login: string, stateAt: string) =>
    ferrets.add({
      id,
      harness: 'codex',
      runtime: 'work',
      login,
      state: 'idle',
      createdAt: MADE,
      stateAt,
    } as never);
  record(login, stateAt);
  const rollout = { text, mtimeMs, onOpen: () => {} };
  Object.assign(ferrets, {
    reading: async () => ({
      transcriptBytes: async () => {
        rollout.onOpen();
        const bytes = new TextEncoder().encode(rollout.text);
        return {
          file: 'synthetic-rollout',
          size: bytes.length,
          mtimeMs: rollout.mtimeMs,
          read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
          close: async () => undefined,
        };
      },
    }),
  });
  const host = await testHost({
    plugins: [daemon],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    uses: { ferrets },
    config: { logins: { a: { harness: 'codex', store: 'ferretry' }, b: { harness: 'codex', store: 'ferretry' } } },
    fetch: async () => {
      throw new Error('offline review');
    },
  });
  await host.settle();
  return {
    host,
    ferrets,
    id,
    rollout,
    record,
    pass: () => host.runJob(CODEX_PASSIVE_USAGE_JOB),
    usage: async (login: string) => {
      await host.clock.advance(CREDENTIAL_LIST_FRESH_MS + 1);
      const list = LoginListSchema.parse((await host.request('GET', '/v1/logins')).json());
      return list.logins.find(item => item.id === login)?.usage?.fiveHour?.usedPercent;
    },
  };
}

test('review: a pre-switch token_count without a timestamp must not become B usage after a later append', async () => {
  const taskStarted =
    JSON.stringify({ timestamp: '2026-10-13T08:31:00Z', type: 'event_msg', payload: { type: 'task_started' } }) + '\n';
  const r = await rig(event(99) + taskStarted, 'b', '2026-10-13T08:30:00Z', Date.parse('2026-10-13T08:31:00Z'));
  try {
    await r.pass();
    expect(await r.usage('b')).toBeUndefined();
  } finally {
    await r.host.stop();
  }
});

test('review: short completed turns must eventually publish the final quota on the unchanged login', async () => {
  const r = await rig(event(1, '2026-10-13T08:01:00Z'), 'a', '2026-10-13T08:00:00Z', 1);
  try {
    await r.pass();
    expect(await r.usage('a')).toBe(1);
    for (const [minute, used] of [
      [2, 20],
      [3, 50],
      [4, 99],
    ]) {
      r.rollout.text += event(used!, `2026-10-13T08:0${minute}:00Z`);
      // turnObserved writes idle AFTER the final token_count; the job next runs after that.
      r.record('a', `2026-10-13T08:0${minute}:00.001Z`);
      await r.pass();
    }
    for (let pass = 0; pass < 10; pass++) await r.pass();
    expect(await r.usage('a')).toBe(99);
  } finally {
    await r.host.stop();
  }
});

test('a first turn that is over before the first look still tells its login’s number, and a move’s old number tells the new login nothing', async () => {
  const r = await rig(event(96, '2026-11-01T00:00:05Z'), 'a', '2026-11-01T00:00:05.002Z', 1);
  try {
    r.ferrets.setLoginTimeline(r.id, { first: 'a', changes: [], transcripts: 1, launches: 1 });
    await r.pass();
    expect(await r.usage('a')).toBe(96);

    r.record('b', '2026-11-01T00:01:09Z');
    const at = '2026-11-01T00:01:00.000Z' as Instant;
    r.ferrets.setLoginTimeline(r.id, { first: 'a', changes: [{ at, login: 'b' }], transcripts: 1, launches: 2 });
    await r.pass();
    expect(await r.usage('b')).toBeUndefined();
    r.rollout.text += event(7, '2026-11-01T00:01:04Z');
    await r.pass();
    expect(await r.usage('b')).toBe(7);
  } finally {
    await r.host.stop();
  }
});

test('moved away and back: neither what the other login wrote nor what this one wrote before counts for it now', async () => {
  const before = event(96, '2026-11-01T00:00:05Z') + event(7, '2026-11-01T00:01:04Z');
  const r = await rig(before, 'a', '2026-11-01T00:02:00.500Z', 1);
  try {
    const at = (minute: number) => `2026-11-01T00:0${String(minute)}:00.000Z` as Instant;
    const changes = [
      { at: at(1), login: 'b' },
      { at: at(2), login: 'a' },
    ];
    r.ferrets.setLoginTimeline(r.id, { first: 'a', changes, transcripts: 1, launches: 3 });
    await r.pass();
    expect([await r.usage('a'), await r.usage('b')]).toEqual([undefined, undefined]);
    r.rollout.text += event(97, '2026-11-01T00:02:05Z');
    await r.pass();
    expect([await r.usage('a'), await r.usage('b')]).toEqual([97, undefined]);
  } finally {
    await r.host.stop();
  }
});

test('a ferret that records no launch, or whose launches name another login, is held to the first look', async () => {
  for (const timeline of [
    { first: 'a', changes: [], transcripts: 1, launches: 0 },
    { first: undefined, changes: [], transcripts: 1, launches: 3 },
    { first: 'b', changes: [], transcripts: 1, launches: 1 },
  ]) {
    const r = await rig(event(96, '2026-11-01T00:00:05Z'), 'a', '2026-11-01T00:00:05.002Z', 1);
    try {
      r.ferrets.setLoginTimeline(r.id, timeline);
      await r.pass();
      expect(await r.usage('a')).toBeUndefined();
    } finally {
      await r.host.stop();
    }
  }
});

test('review: a move between the Ferrets list snapshot and opening the transcript must not put B quota on A', async () => {
  const r = await rig(event(3, '2026-10-13T08:31:00Z'), 'a', '2026-10-13T08:00:00Z', 1);
  try {
    r.rollout.onOpen = () => {
      r.record('b', '2026-10-13T08:30:00Z');
    };
    await r.pass();
    expect(await r.usage('a')).toBeUndefined();
  } finally {
    await r.host.stop();
  }
});
