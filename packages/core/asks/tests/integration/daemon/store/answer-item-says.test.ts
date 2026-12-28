import { afterEach, expect, test } from 'bun:test';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import { AskFerretGoneError, AskFerretStoppedError, type AskRef } from '../../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * What the ITEM says about an answer that waits: the real asks.sqlite, the real service and its three item lines, the real drainer with its hooks wired
 * as `daemon/index.ts` wires them (the call name resolved from the ferret's session id). The ferret has a session id (`my0abc-12`) AND a name (`wren`): a
 * sentence says the NAME, never the id, and with no name it says "The ferret". Each line is written at most once, read from the item's own messages (who =
 * 'asks'), by its fixed part: a rename between two looks never doubles a line.
 */
const T0 = Date.parse('2026-12-24T12:00:00.000Z');
const MINUTE = 60_000;
const ID = 'my0abc-12';
const WAITS = 'wren is stopped, so your answer waits. Start it and your answer arrives.';
const ARRIVED = 'wren has your answer now.';
const GONE = 'wren is gone, so your answer did not arrive.';
const WAITS_ANON = 'The ferret is stopped, so your answer waits. Start it and your answer arrives.';
const ARRIVED_ANON = 'The ferret has your answer now.';

const rigs: AsksRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function world() {
  let t = T0;
  const rig = await asksRig({ nowMs: () => t, now: () => new Date(t).toISOString() });
  rigs.push(rig);
  /** What Ferrets calls the ferret now (`addressOf`): a name, the id back, or nothing. The wiring turns the id and nothing into `undefined`. */
  const callsIt = { current: 'wren' as string };
  const state = {
    mode: 'stopped' as 'stopped' | 'start-fails' | 'gone' | 'ok',
    calls: 0,
    hooks: { waits: 0, arrived: 0 },
    /** What the delivery can prove about an accepted answer: absent = delivered. */
    receipt: undefined as { state: 'delivered' | 'pending' } | { state: 'failed'; reason: string } | undefined,
  };
  const typed: string[] = [];
  const delivery = {
    send: async (_ferret: string, _text: string, sendId: string): Promise<void> => {
      state.calls += 1;
      if (state.mode === 'gone') throw new AskFerretGoneError(`session not found: ${ID}`);
      if (state.mode === 'start-fails' && state.calls === 1)
        throw new Error('the ferret could not be revived: the start failed');
      if (state.mode !== 'ok')
        throw new AskFerretStoppedError('the ferret is stopped, so the answer waits until it runs');
      typed.push(sendId);
    },
    receipt: async () => state.receipt ?? { state: 'delivered' as const },
  };
  /** As `daemon/index.ts` does: the name, or `undefined` when there is none (empty, or the id itself). */
  const callName = async (ferret: string): Promise<string | undefined> => {
    const name = callsIt.current;
    return name === '' || name === ferret ? undefined : name;
  };
  const make = () =>
    new OutboxDrainer({
      get store() {
        return rig.store();
      },
      nowMs: () => t,
      warn: () => undefined,
      delivery: () => delivery,
      gone: async ({ effectId, ferret }) => await rig.service().answerNeverArrived(effectId, await callName(ferret)),
      waits: async ({ effectId, ferret }) => {
        state.hooks.waits += 1;
        await rig.service().answerWaits(effectId, await callName(ferret));
      },
      arrived: async ({ effectId, ferret }) => {
        state.hooks.arrived += 1;
        await rig.service().answerArrived(effectId, await callName(ferret));
      },
      lost: async ({ effectId, ferret }) => await rig.service().answerNotConfirmed(effectId, await callName(ferret)),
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
      .view(ID)
      .raise({ kind: 'yesno', title: 'Carry on?', why: 'why', raisedBy: 'agent', from: ID }, { requestId: 'r1' });
    await rig.service().view('agenda').answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' });
    return ref;
  };
  const say = async (who: string, text: string): Promise<void> => {
    const row = await rig.db().read<{ id: number }>('SELECT id FROM asks ORDER BY id LIMIT 1');
    const id = row.ok ? (row.value[0]?.id ?? 1) : 1;
    const wrote = await rig.db().mutate({
      request: { caller: SELF_CALLER, requestId: `say-${who}`, digest: requestDigest('say'), result: '{}' },
      statements: [
        {
          sql: 'INSERT INTO ask_messages (ask_id, seq, who, text, at) SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ? FROM ask_messages WHERE ask_id = ?',
          params: [id, who, text, new Date(t).toISOString(), id],
        },
      ],
    });
    if (!wrote.ok) throw new Error('could not write the message');
  };
  return { rig, state, callsIt, typed, passes, restart, lines, outbox, answered, say };
}

test('stopped just before the first try: ONE waits line with the NAME, the id nowhere; when it runs, the arrived line is the last, said once', async () => {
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
  const lines = await w.lines();
  expect(lines).toEqual([WAITS, ARRIVED]);
  expect(lines.join('\n')).not.toContain(ID);
  expect(await w.outbox()).toBe(0);
});

test('the ferret is RENAMED between two looks: still ONE waits line, and ONE arrived line (the fixed part decides, not the name)', async () => {
  const w = await world();
  await w.answered();
  await w.passes(5 * MINUTE);
  w.callsIt.current = 'otter';
  // A restart so that the drainer tells again with the new name: the item already says it, so nothing is added.
  await w.restart();
  await w.passes(30 * MINUTE);
  expect(w.state.hooks.waits).toBeGreaterThan(0);
  expect(await w.lines()).toEqual([WAITS]);
  w.state.mode = 'ok';
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(await w.lines()).toEqual([WAITS, 'otter has your answer now.']);
  // Told again (a replayed complete) under yet another name: still the one arrived line.
  w.callsIt.current = 'wren';
  const read = await w.rig.db().read<{ answer_id: string }>('SELECT answer_id FROM ask_acts');
  const id = read.ok ? read.value[0]?.answer_id : undefined;
  await w.rig.service().answerArrived(`deliver:${id ?? ''}`, 'wren');
  expect(await w.lines()).toEqual([WAITS, 'otter has your answer now.']);
});

test('no name (the id came back, or nothing): the sentences say "The ferret", never the id', async () => {
  const w = await world();
  w.callsIt.current = ID;
  await w.answered();
  await w.passes(10 * MINUTE);
  expect(await w.lines()).toEqual([WAITS_ANON]);
  w.state.mode = 'ok';
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  const lines = await w.lines();
  expect(lines).toEqual([WAITS_ANON, ARRIVED_ANON]);
  expect(lines.join('\n')).not.toContain(ID);
});

test("a person's message with the fixed words does not count: the item still writes its own waits line", async () => {
  const w = await world();
  await w.answered();
  await w.say('person', 'it is stopped, so your answer waits. is stopped, so your answer waits.');
  await w.passes(10 * MINUTE);
  const lines = await w.lines();
  expect(lines).toHaveLength(2);
  expect(lines[1]).toBe(WAITS);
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
    outbox: [
      {
        effectId: 'notice:held-1',
        kind: 'deliver',
        payload: JSON.stringify({ ferret: ID, text: 'a notice', hold: true }),
      },
    ],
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

test('the ferret is deleted while the answer waits: the gone line is the LAST (with the name), and no "has your answer now" follows it', async () => {
  const w = await world();
  await w.answered();
  await w.passes(10 * MINUTE);
  w.state.mode = 'gone';
  await w.passes(30 * MINUTE, MINUTE);
  expect(await w.lines()).toEqual([WAITS, GONE]);
  expect(await w.outbox()).toBe(0);
  expect(w.state.hooks.arrived).toBe(0);
  // Even asked directly, the arrived line is never written after the gone line.
  const read = await w.rig.db().read<{ answer_id: string }>('SELECT answer_id FROM ask_acts');
  const id = read.ok ? read.value[0]?.answer_id : undefined;
  await w.rig.service().answerArrived(`deliver:${id ?? ''}`, 'wren');
  expect(await w.lines()).toEqual([WAITS, GONE]);
}, 60_000);

const LOST = 'wren may not have your answer: it was typed, but not confirmed. Look in its chat.';

test('accepted is not arrived: while the receipt is pending the item says nothing new (no "has your answer now"); when it is delivered, it does, once', async () => {
  const w = await world();
  await w.answered();
  await w.passes(10 * MINUTE);
  expect(await w.lines()).toEqual([WAITS]);
  w.state.mode = 'ok';
  w.state.receipt = { state: 'pending' };
  await w.passes(30 * MINUTE);
  expect(await w.lines()).toEqual([WAITS]);
  expect(await w.outbox()).toBe(1);
  w.state.receipt = { state: 'delivered' };
  await w.passes(10 * MINUTE);
  expect(await w.lines()).toEqual([WAITS, ARRIVED]);
  expect(await w.outbox()).toBe(0);
});

test('the owner CANCELLED the waiting message: the row ends and the item says NOTHING (nothing was typed, so no "never confirmed" and no "has your answer")', async () => {
  const w = await world();
  await w.answered();
  w.state.mode = 'ok';
  w.state.receipt = { state: 'failed', reason: 'cancelled' };
  await w.passes(10 * MINUTE);
  expect(await w.lines()).toEqual([]);
  expect(await w.outbox()).toBe(0);
  expect(w.state.hooks.arrived).toBe(0);
});

test('typed and never confirmed (timed out): the row ends, the item says it MAY NOT have arrived, once, and never "has your answer now"', async () => {
  const w = await world();
  await w.answered();
  await w.passes(10 * MINUTE);
  w.state.mode = 'ok';
  w.state.receipt = { state: 'failed', reason: 'timed_out' };
  await w.passes(10 * MINUTE);
  const lines = await w.lines();
  expect(lines).toEqual([WAITS, LOST]);
  expect(lines.join('\n')).not.toContain(ID);
  expect(w.state.hooks.arrived).toBe(0);
  expect(await w.outbox()).toBe(0);
});
