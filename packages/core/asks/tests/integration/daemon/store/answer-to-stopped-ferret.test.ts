import { afterEach, expect, test } from 'bun:test';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import {
  AskFerretGoneError,
  AskFerretStoppedError,
  type AskRef,
  type AskSendOptions,
} from '../../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { REVIVE_WINDOW_MS, START_TRIES } from '../../../../daemon/lib/store/outbox-tries.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * AN ANSWER OF THE OWNER IS NEVER GIVEN UP. The real asks.sqlite on its worker, the real drainer and the real service, with a clock the
 * test moves. A ferret that cannot be started (a money limit has stopped it, a person did) refuses every send the way the send path does
 * ("the ferret could not be revived: …"); the answer must still be there when it runs again, however long that is, and then arrive ONCE.
 * Before the cure the database gave up an effect after ten tries (about twenty minutes), moved it to `dead`, and nobody read it again.
 */
const T0 = Date.parse('2026-12-24T12:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const REFUSAL = 'the ferret could not be revived: the loop is over its money limit';

const rigs: AsksRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function world() {
  let t = T0;
  const warned: string[] = [];
  const rig = await asksRig({
    tellers: new Set(['board']),
    nowMs: () => t,
    now: () => new Date(t).toISOString(),
    warn: message => void warned.push(message),
  });
  rigs.push(rig);
  const state = {
    stopped: true,
    gone: false,
    calls: 0,
    resumes: 0,
    waits: [] as string[],
    ownerStoppedAt: undefined as number | undefined,
  };
  const typed: string[] = [];
  const delivery = {
    send: async (_ferret: string, _text: string, sendId: string, options?: AskSendOptions): Promise<void> => {
      state.calls += 1;
      if (state.gone) throw new AskFerretGoneError('session not found: s1');
      if (state.stopped) {
        // What Conversation's adapter does: a later try (mayStart false), and a try after the owner's own stop, are refused with the send path untouched.
        const stoppedAfter =
          state.ownerStoppedAt !== undefined &&
          options?.answeredAt !== undefined &&
          state.ownerStoppedAt > Date.parse(options.answeredAt);
        if (options?.mayStart === false)
          throw new AskFerretStoppedError('the ferret is stopped, so the answer waits until it runs');
        if (stoppedAfter) throw new AskFerretStoppedError('the ferret is stopped, so the answer waits until it runs');
        state.resumes += 1; // the send path takes the owner's message as "start it"
        throw new Error(REFUSAL);
      }
      typed.push(sendId);
    },
  };
  // ONE drainer for the whole run, as the daemon has: it keeps its looks at a gone ferret and its once-a-day warnings in memory.
  const drainer = new OutboxDrainer({
    // Read at each drain: a restart of the rig opens the database again, and the drainer must use the new one.
    get store() {
      return rig.store();
    },
    nowMs: () => t,
    warn: message => void warned.push(message),
    delivery: () => delivery,
    waits: async ({ effectId, ferret }) => void state.waits.push(`${effectId}|${ferret}`),
    gone: async ({ effectId, ferret }) => await rig.service().answerNeverArrived(effectId, ferret),
  });
  const drain = async (): Promise<number> => await drainer.drain();
  /** Moves the clock in steps of `step` and drains at each, `ms` in all: the daemon's drain job as the days go by. */
  const passes = async (ms: number, step = 5 * MINUTE): Promise<void> => {
    for (let spent = 0; spent < ms; spent += step) {
      t += step;
      await drain();
    }
  };
  const rows = async <Row>(sql: string): Promise<readonly Row[]> => {
    const read = await rig.db().read<Row>(sql);
    if (!read.ok) throw new Error(`read failed: ${read.error.kind}`);
    return read.value;
  };
  const outbox = async () =>
    await rows<{ effect_id: string; state: string; attempts: number }>(
      'SELECT effect_id, state, attempts FROM outbox ORDER BY effect_id',
    );
  /** The ferret's ask, answered by the owner: one outbox row for the answer. */
  const answered = async (n = 1): Promise<AskRef> => {
    const ref = await rig
      .service()
      .view('s1')
      .raise({ kind: 'yesno', title: `Ask ${n}`, why: 'why', raisedBy: 'agent', from: 's1' }, { requestId: `r${n}` });
    await rig
      .service()
      .view('agenda')
      .answer(ref, { effect: 'approve' }, { requestId: `a${n}`, by: 'host' });
    return ref;
  };
  /** A line the Board tells the ferret (a plan's item is no ask): the service's own `tell`, which only a plugin in the `tellers` set has. */
  const told = async (text: string, sendId: string): Promise<'queued' | 'known'> => {
    const tell = rig.service().view('board').tell;
    if (tell === undefined) throw new Error('the board may tell in this rig');
    return await tell('s1', text, sendId);
  };
  /** The item the loop raised when the money limit stopped the ferret: it stays open whatever happens to the answer. */
  const stopItem = async (): Promise<AskRef> =>
    await rig
      .service()
      .view('plugin-a')
      .raise(
        { kind: 'yesno', title: 's1 was stopped: over its limit', why: 'why', raisedBy: 'daemon' },
        { requestId: 'stop1' },
      );
  return {
    rig,
    state,
    typed,
    warned,
    drain,
    passes,
    rows,
    outbox,
    answered,
    told,
    stopItem,
    at: () => t,
    to: (next: number) => {
      t = next;
    },
  };
}

test('the start is refused for three days: the answer starts nothing, is still pending, the stop and its item stay, and after Go on it arrives ONCE', async () => {
  const w = await world();
  const stop = await w.stopItem();
  const ref = await w.answered();
  await w.passes(3 * DAY);
  // Three days of refusals (a try every five minutes): nothing typed, nothing started, and the row is NOT dead.
  expect(w.typed).toEqual([]);
  expect(w.state.calls).toBeGreaterThan(800);
  // Only the first ten tries (about twenty minutes) may START the ferret; the other 800 and more never touch the send path.
  expect(w.state.resumes).toBe(10);
  const held = await w.outbox();
  expect(held).toHaveLength(1);
  expect(held[0]?.state).toBe('pending');
  expect(held[0]?.attempts).toBeGreaterThan(800);
  expect((await w.rig.service().view('s1').show(ref))?.state).toBe('answered');
  expect((await w.rig.service().view('plugin-a').show(stop))?.state).toBe('open');
  // The owner stops it by hand (or takes it out of its run): an hour later still no start.
  await w.passes(60 * MINUTE);
  expect(w.state.resumes).toBe(10);
  // Go on: the ferret runs. The next try types the answer once, under the effect's own id.
  w.state.stopped = false;
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toHaveLength(1);
  expect(w.typed[0]).toMatch(/^deliver:an_/u);
  expect(await w.outbox()).toEqual([]);
  expect((await w.rig.service().view('plugin-a').show(stop))?.state).toBe('open');
}, 180_000);

test('a restart of the daemon in between loses nothing: the same row, the same tries, one arrival after Go on', async () => {
  const w = await world();
  await w.answered();
  await w.passes(DAY);
  const before = await w.outbox();
  expect(before[0]?.state).toBe('pending');
  await w.rig.restart();
  const after = await w.outbox();
  expect(after).toEqual(before);
  await w.passes(2 * DAY);
  const later = await w.outbox();
  expect(later[0]?.state).toBe('pending');
  expect(later[0]?.attempts).toBeGreaterThan(before[0]?.attempts ?? Number.POSITIVE_INFINITY);
  expect(w.typed).toEqual([]);
  w.state.stopped = false;
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toHaveLength(1);
  expect(await w.outbox()).toEqual([]);
}, 180_000);

test('an ordinary answer to a ferret that runs: delivered once, the row gone, nothing said on the item', async () => {
  const w = await world();
  w.state.stopped = false;
  const ref = await w.answered();
  await w.passes(15 * MINUTE);
  expect(w.typed).toHaveLength(1);
  expect(w.state.calls).toBe(1);
  expect(await w.outbox()).toEqual([]);
  expect(await w.rows('SELECT text FROM ask_messages')).toEqual([]);
  expect((await w.rig.service().view('s1').show(ref))?.state).toBe('answered');
});

test('an unreadable payload is ended with ONE warning and never retried (no spin)', async () => {
  const w = await world();
  w.state.stopped = false;
  const made = await w.rig.db().mutate({
    request: { caller: SELF_CALLER, requestId: 'junk-1', digest: requestDigest('junk-1'), result: '{}' },
    statements: [],
    outbox: [
      { effectId: 'deliver:junk', kind: 'deliver', payload: 'not json at all' },
      { effectId: 'deliver:shape', kind: 'deliver', payload: JSON.stringify({ ferret: 's1' }) },
    ],
  });
  expect(made.ok).toBe(true);
  await w.passes(30 * MINUTE, 5_000);
  expect(w.state.calls).toBe(0);
  expect(await w.outbox()).toEqual([]);
  expect(w.warned.filter(message => message.includes('nobody can read'))).toHaveLength(2);
}, 60_000);

test('a ferret that is gone: the send says so, the answer ends after three looks, the item says it did not arrive, said once', async () => {
  const w = await world();
  w.state.gone = true;
  const ref = await w.answered();
  await w.passes(90_000, 10_000);
  expect(w.typed).toEqual([]);
  expect(await w.outbox()).toEqual([]);
  const said = await w.rows<{ who: string; text: string }>('SELECT who, text FROM ask_messages');
  expect(said).toHaveLength(1);
  expect(said[0]?.text).toBe('s1 is gone, so your answer did not arrive.');
  await w.passes(10 * MINUTE);
  expect(await w.rows('SELECT text FROM ask_messages')).toHaveLength(1);
  expect((await w.rig.service().view('s1').show(ref))?.state).toBe('answered');
  expect(w.warned.some(message => message.includes('is gone'))).toBe(true);
}, 60_000);

test('a ferret reported gone twice and then found is never ended: it is stopped, not gone', async () => {
  const w = await world();
  w.state.stopped = false;
  w.state.gone = true;
  await w.answered();
  await w.passes(20_000, 10_000);
  expect(await w.outbox()).toHaveLength(1);
  w.state.gone = false;
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toHaveLength(1);
  expect(await w.rows('SELECT text FROM ask_messages')).toEqual([]);
}, 60_000);

test('answers given up under the old limit come back: a recent readable answer yes; an old one, an unreadable one and a tell no; a call that finds nothing dead changes nothing', async () => {
  const w = await world();
  w.state.stopped = false;
  // An answer made ten days ago, one made now, an unreadable row and a tell (no act): all four are `dead`, as the old limit left them.
  w.to(T0 - 10 * DAY);
  await w.answered(1);
  w.to(T0);
  await w.answered(2);
  const added = await w.rig.db().mutate({
    request: { caller: SELF_CALLER, requestId: 'junk-2', digest: requestDigest('junk-2'), result: '{}' },
    statements: [],
    outbox: [
      { effectId: 'deliver:an_unreadable', kind: 'deliver', payload: 'nope' },
      { effectId: 'tell:vault:s1', kind: 'deliver', payload: JSON.stringify({ ferret: 's1', text: 'hello' }) },
    ],
  });
  expect(added.ok).toBe(true);
  const killed = await w.rig.db().mutate({
    request: { caller: SELF_CALLER, requestId: 'kill-1', digest: requestDigest('kill-1'), result: '{}' },
    statements: [{ sql: "UPDATE outbox SET state = 'dead', attempts = 10" }],
  });
  expect(killed.ok).toBe(true);
  // The two real answers by the time of their act: the old one first.
  const [oldRow, recentRow] = await w.rows<{ effect_id: string }>(
    "SELECT 'deliver:' || answer_id AS effect_id FROM ask_acts ORDER BY at",
  );
  expect(w.typed).toEqual([]);
  const cutoff = new Date(w.at() - REVIVE_WINDOW_MS).toISOString();
  expect(await w.rig.store().reviveLostAnswers(cutoff)).toBe(1);
  const states = Object.fromEntries((await w.outbox()).map(row => [row.effect_id, `${row.state}/${row.attempts}`]));
  expect(states[recentRow?.effect_id ?? '']).toBe(`pending/${START_TRIES}`);
  expect(states[oldRow?.effect_id ?? '']).toBe('dead/10');
  expect(states['deliver:an_unreadable']).toBe('dead/10');
  expect(states['tell:vault:s1']).toBe('dead/10');
  // Nothing dead is left to bring back: a second call, and a call after a restart, bring nothing and change nothing.
  expect(await w.rig.store().reviveLostAnswers(cutoff)).toBe(0);
  await w.rig.restart();
  expect(await w.rig.store().reviveLostAnswers(cutoff)).toBe(0);
  // A revived answer never starts a ferret: its tries are those of the start right already spent.
  w.state.stopped = true;
  await w.passes(60 * MINUTE);
  expect(w.state.resumes).toBe(0);
  expect(w.state.calls).toBeGreaterThan(0);
  w.state.stopped = false;
  // The one that came back is delivered once.
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toEqual([recentRow?.effect_id ?? '']);
}, 60_000);

test('"not found" while the roster is NOT whole (a damaged record: the ferret lives) is an ordinary refusal: an hour later the answer is still pending, nothing is said', async () => {
  const w = await world();
  w.state.stopped = true;
  // The delivery (Conversation's `askDeliveryOf`) answers a plain error, not `AskFerretGoneError`, while Ferrets' roster is not whole.
  const ref = await w.answered();
  await w.passes(60 * MINUTE);
  expect(await w.outbox()).toHaveLength(1);
  expect((await w.outbox())[0]?.state).toBe('pending');
  expect(await w.rows('SELECT text FROM ask_messages')).toEqual([]);
  expect((await w.rig.service().view('s1').show(ref))?.state).toBe('answered');
  // Daily warning only: an hour of refusals warned once about this effect.
  expect(w.warned.filter(message => message.includes('failed'))).toHaveLength(1);
}, 60_000);

test('M1b: the owner stops the ferret after the answer: not even the first tries start it; it runs again by another way and the answer arrives once', async () => {
  const w = await world();
  await w.answered();
  w.state.ownerStoppedAt = w.at() + 1_000;
  await w.passes(30 * MINUTE, 30_000);
  expect(w.state.resumes).toBe(0);
  expect(w.state.calls).toBeGreaterThan(5);
  // The item was told ONCE that the answer waits, at the first refusal, not at the eleventh try.
  expect(w.state.waits).toHaveLength(1);
  expect(w.typed).toEqual([]);
  expect((await w.outbox())[0]?.state).toBe('pending');
  w.state.stopped = false;
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toHaveLength(1);
  expect(await w.outbox()).toEqual([]);
}, 60_000);

test('a held notice (hold: true) to a stopped ferret: starts nothing, still there after more than ten tries AND a restart, arrives ONCE when the ferret next runs', async () => {
  const w = await world();
  const made = await w.rig.db().mutate({
    request: { caller: SELF_CALLER, requestId: 'hold-1', digest: requestDigest('hold-1'), result: '{}' },
    statements: [],
    outbox: [
      {
        effectId: 'notice:held-1',
        kind: 'deliver',
        payload: JSON.stringify({ ferret: 's1', text: 'a notice', hold: true }),
      },
    ],
  });
  expect(made.ok).toBe(true);
  // (1) from the first try: nothing is started, whatever the ferret's state.
  await w.passes(30 * MINUTE, 30_000);
  expect(w.state.resumes).toBe(0);
  expect(w.state.calls).toBeGreaterThan(0);
  expect((await w.outbox())[0]?.state).toBe('pending');
  // (2) more than ten tries, and a restart of the daemon: still there, still no start.
  await w.passes(2 * DAY);
  expect((await w.outbox())[0]?.attempts).toBeGreaterThan(10);
  await w.rig.restart();
  await w.passes(DAY);
  expect(w.state.resumes).toBe(0);
  expect(w.typed).toEqual([]);
  expect(await w.outbox()).toHaveLength(1);
  expect(await w.rows('SELECT text FROM ask_messages')).toEqual([]);
  // (3) the ferret runs by another way: it arrives once.
  w.state.stopped = false;
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toEqual(['notice:held-1']);
  expect(await w.outbox()).toEqual([]);
}, 120_000);

test('an older build that ran in between gave the answer up again: the next start brings it back, and it arrives once', async () => {
  const w = await world();
  const cutoff = () => new Date(w.at() - REVIVE_WINDOW_MS).toISOString();
  expect(await w.rig.store().reviveLostAnswers(cutoff())).toBe(0); // the first start of this build: nothing to do
  await w.answered();
  await w.passes(60 * MINUTE);
  const gaveUp = await w.rig.db().mutate({
    request: { caller: SELF_CALLER, requestId: 'older-build', digest: requestDigest('older-build'), result: '{}' },
    statements: [{ sql: "UPDATE outbox SET state = 'dead'", params: [] }],
  });
  expect(gaveUp.ok).toBe(true);
  await w.rig.restart();
  expect(await w.rig.store().reviveLostAnswers(cutoff())).toBe(1);
  w.state.stopped = false;
  await w.passes(20 * MINUTE);
  expect(w.typed).toHaveLength(1);
  // Delivered = deleted: a later start brings nothing back.
  await w.rig.restart();
  expect(await w.rig.store().reviveLostAnswers(cutoff())).toBe(0);
  await w.passes(20 * MINUTE);
  expect(w.typed).toHaveLength(1);
}, 60_000);

test('a row that ended on purpose (the ferret is gone for good) is deleted, so a restart brings nothing back', async () => {
  const w = await world();
  w.state.gone = true;
  await w.answered();
  await w.passes(90_000, 10_000);
  expect(await w.outbox()).toEqual([]);
  await w.rig.restart();
  const cutoff = new Date(w.at() - REVIVE_WINDOW_MS).toISOString();
  expect(await w.rig.store().reviveLostAnswers(cutoff)).toBe(0);
  await w.passes(10 * MINUTE);
  expect(w.typed).toEqual([]);
  expect(await w.outbox()).toEqual([]);
}, 60_000);

/** A line told by a plugin (the Board's own: a plan's item is no ask) to a ferret that RUNS but is busy waits in the ferret's queue; the owner or the Warden then stops the ferret. */
test('a told line to a ferret stopped AFTER it is not typed again as the owner’s own message: nothing starts, the line is kept, it arrives once when the ferret runs again', async () => {
  const w = await world();
  expect(await w.told('Start the build', 'send-1')).toBe('queued');
  w.state.ownerStoppedAt = w.at() + 1_000; // stopped after the tell: by the owner, or by the Warden (a stop is a stop)
  await w.passes(30 * MINUTE, 30_000);
  expect(w.state.resumes).toBe(0);
  expect(w.state.calls).toBeGreaterThan(5);
  expect(w.typed).toEqual([]);
  expect((await w.outbox())[0]?.state).toBe('pending');
  w.state.stopped = false;
  await w.passes(10 * MINUTE);
  await w.passes(10 * MINUTE);
  expect(w.typed).toHaveLength(1);
  expect(await w.outbox()).toEqual([]);
}, 60_000);

test('a told line to a ferret that was stopped BEFORE it still starts it, as it always did', async () => {
  const w = await world();
  w.state.ownerStoppedAt = w.at() - 1_000;
  await w.told('Start the build', 'send-2');
  await w.passes(2 * MINUTE, 30_000);
  expect(w.state.resumes).toBeGreaterThan(0);
}, 60_000);

test('an old row made before the time was written has no time to compare: it behaves as it always did', async () => {
  const w = await world();
  w.state.ownerStoppedAt = w.at() + 1_000;
  const made = await w.rig.db().mutate({
    request: { caller: SELF_CALLER, requestId: 'old-tell', digest: requestDigest('old-tell'), result: '{}' },
    statements: [],
    outbox: [
      { effectId: 'tell:board:old', kind: 'deliver', payload: JSON.stringify({ ferret: 's1', text: 'old line' }) },
    ],
  });
  expect(made.ok).toBe(true);
  await w.passes(2 * MINUTE, 30_000);
  expect(w.state.resumes).toBeGreaterThan(0);
}, 60_000);
