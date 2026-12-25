import { afterEach, expect, test } from 'bun:test';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import { AskFerretGoneError, AskFerretStoppedError, type AskRef } from '../../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * What the ITEM says about an answer that waits: the real asks.sqlite, the real service and its three item lines, the real drainer with its hooks wired
 * as `daemon/index.ts` wires them. "s1 is stopped, so your answer waits. It arrives when s1 runs again." at the FIRST refusal of that kind; "s1 has your
 * answer now." when it arrived; "s1 is gone, so your answer did not arrive." when the ferret is gone. Each at most once, read from the item's own messages.
 */
const T0 = Date.parse('2026-12-24T12:00:00.000Z');
const MINUTE = 60_000;
const WAITS = 's1 is stopped, so your answer waits. It arrives when s1 runs again.';
const ARRIVED = 's1 has your answer now.';
const GONE = 's1 is gone, so your answer did not arrive.';

const rigs: AsksRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function world() {
  let t = T0;
  const rig = await asksRig({ nowMs: () => t, now: () => new Date(t).toISOString() });
  rigs.push(rig);
  const state = { mode: 'stopped' as 'stopped' | 'start-fails' | 'gone' | 'ok', calls: 0, hooks: { waits: 0, arrived: 0 } };
  const typed: string[] = [];
  const delivery = {
    send: async (_ferret: string, _text: string, sendId: string): Promise<void> => {
      state.calls += 1;
      if (state.mode === 'gone') throw new AskFerretGoneError('session not found: s1');
      if (state.mode === 'start-fails' && state.calls === 1) throw new Error('the ferret could not be revived: the start failed');
      if (state.mode !== 'ok') throw new AskFerretStoppedError('the ferret is stopped, so the answer waits until it runs');
      typed.push(sendId);
    },
  };
  const make = () =>
    new OutboxDrainer({
      get store() {
        return rig.store();
      },
      nowMs: () => t,
      warn: () => undefined,
      delivery: () => delivery,
      gone: async ({ effectId, ferret }) => await rig.service().answerNeverArrived(effectId, ferret),
      waits: async ({ effectId, ferret }) => {
        state.hooks.waits += 1;
        await rig.service().answerWaits(effectId, ferret);
      },
      arrived: async ({ effectId, ferret }) => {
        state.hooks.arrived += 1;
        await rig.service().answerArrived(effectId, ferret);
      },
    });
  let drainer = make();
  const passes = async (ms: number, step = 5 * MINUTE): Promise<void> => {
    for (let spent = 0; spent < ms; spent += step) {
      t += step;
      await drainer.drain();
    }
  };
  /** A restart of the daemon: the database opens again and the drainer's memory is gone. */
  const restart = async (): Promise<void> => {
    await rig.restart();
    drainer = make();
  };
  const lines = async (): Promise<readonly string[]> => {
    const read = await rig.db().read<{ text: string }>('SELECT text FROM ask_messages ORDER BY ask_id, seq');
    if (!read.ok) throw new Error(`read failed: ${read.error.kind}`);
    return read.value.map(row => row.text);
  };
  const outbox = async (): Promise<number> => {
    const read = await rig.db().read<{ n: number }>('SELECT count(*) AS n FROM outbox');
    return read.ok ? (read.value[0]?.n ?? -1) : -1;
  };
  const answered = async (): Promise<AskRef> => {
    const ref = await rig
      .service()
      .view('s1')
      .raise({ kind: 'yesno', title: 'Carry on?', why: 'why', raisedBy: 'agent', from: 's1' }, { requestId: 'r1' });
    await rig.service().view('agenda').answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' });
    return ref;
  };
  return { rig, state, typed, passes, restart, lines, outbox, answered, to: (next: number) => void (t = next) };
}

test('stopped just before the first try: ONE waits line at the first refusal; when it runs, the arrived line is the last, said once', async () => {
  const w = await world();
  await w.answered();
  await w.passes(5 * MINUTE);
  expect(await w.lines()).toEqual([WAITS]);
  await w.passes(2 * 60 * MINUTE);
  expect(await w.lines()).toEqual([WAITS]);
  expect(w.state.hooks.waits).toBe(1);
  w.state.mode = 'ok';
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toHaveLength(1);
  expect(await w.lines()).toEqual([WAITS, ARRIVED]);
  expect(await w.outbox()).toBe(0);
});

test('the first start fails for a moment, then the ferret only waits: still ONE waits line', async () => {
  const w = await world();
  w.state.mode = 'start-fails';
  await w.answered();
  await w.passes(30 * MINUTE);
  expect(w.state.calls).toBeGreaterThan(2);
  expect(await w.lines()).toEqual([WAITS]);
});

test('a restart of the daemon AND the requests row gone (swept): still ONE waits line, read from the item itself', async () => {
  const w = await world();
  await w.answered();
  await w.passes(10 * MINUTE);
  expect(await w.lines()).toEqual([WAITS]);
  await w.restart();
  const swept = await w.rig.db().mutate({
    request: { caller: SELF_CALLER, requestId: 'sweep-1', digest: requestDigest('sweep-1'), result: '{}' },
    statements: [{ sql: "DELETE FROM requests WHERE request_id LIKE 'waits:%'" }],
  });
  expect(swept.ok).toBe(true);
  await w.passes(30 * MINUTE);
  expect(w.state.hooks.waits).toBeGreaterThan(0);
  expect(await w.lines()).toEqual([WAITS]);
});

test('an ordinary answer (the ferret runs) writes NOTHING on the item, not even an arrived line', async () => {
  const w = await world();
  w.state.mode = 'ok';
  await w.answered();
  await w.passes(10 * MINUTE);
  expect(w.typed).toHaveLength(1);
  expect(await w.lines()).toEqual([]);
  expect(w.state.hooks.waits).toBe(0);
});

test('a held notice (hold: true): neither hook is called, nothing is written, it arrives when the ferret runs', async () => {
  const w = await world();
  const made = await w.rig.db().mutate({
    request: { caller: SELF_CALLER, requestId: 'hold-1', digest: requestDigest('hold-1'), result: '{}' },
    statements: [],
    outbox: [{ effectId: 'notice:held-1', kind: 'deliver', payload: JSON.stringify({ ferret: 's1', text: 'a notice', hold: true }) }],
  });
  expect(made.ok).toBe(true);
  await w.passes(30 * MINUTE);
  w.state.mode = 'ok';
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toEqual(['notice:held-1']);
  expect(w.state.hooks).toEqual({ waits: 0, arrived: 0 });
  expect(await w.lines()).toEqual([]);
});

test('the ferret is deleted while the answer waits: the gone line is the LAST, and no "has your answer now" follows it', async () => {
  const w = await world();
  await w.answered();
  await w.passes(10 * MINUTE);
  w.state.mode = 'gone';
  await w.passes(30 * MINUTE, MINUTE);
  expect(await w.lines()).toEqual([WAITS, GONE]);
  expect(await w.outbox()).toBe(0);
  expect(w.state.hooks.arrived).toBe(0);
  // Even asked directly, the arrived line is never written after the gone line.
  const rows = await w.rig.db().read<{ answer_id: string }>('SELECT answer_id FROM ask_acts');
  const id = rows.ok ? rows.value[0]?.answer_id : undefined;
  await w.rig.service().answerArrived(`deliver:${id ?? ''}`, 's1');
  expect(await w.lines()).toEqual([WAITS, GONE]);
}, 60_000);
