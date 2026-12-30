import { afterEach, expect, test } from 'bun:test';
import { AskNotTypedError, type AskRef } from '../../../../contract/v2/index.ts';
import { OutboxDrainer } from '../../../../daemon/lib/drainer.ts';
import { retryAfterMs } from '../../../../daemon/lib/drainer.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * An answer reaches its ferret at once (point 204): a commit that really wrote an outbox row tells the drain job, AFTER the
 * transaction, and the job's own 5 s tick stays as the net. The real asks.sqlite, the real service and the real drainer; the clock
 * never moves, so nothing here can be a tick.
 */
const ID = 'my0abc-12';
const START = Date.parse('2026-12-29T12:00:00.000Z');

const rigs: AsksRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

type Sent = { readonly ferret: string; readonly text: string; readonly sendId: string; readonly mayStart: boolean };

async function world(options: { readonly kickThrows?: boolean } = {}) {
  let now = START;
  /** The ferrets whose box refuses a hand-over (a stopped one): what was sent to them is counted per send id, refused or not. */
  const refusing = new Set<string>();
  const tries: string[] = [];
  /** While set, the first send waits here: a drain that is running when another wake comes. */
  const gate: { hold?: Promise<void> } = {};
  const sent: Sent[] = [];
  let kicks = 0;
  // The daemon's job coalesces a kick that arrives while a drain runs into ONE more run after it (kernel/host/jobs.ts); the same here.
  let running = false;
  let again = false;
  const state: { drainer?: OutboxDrainer; rig?: AsksRig } = {};
  const drain = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await (state.drainer as OutboxDrainer).drain();
      } while (again);
    } finally {
      running = false;
    }
  };
  const rig = await asksRig({
    nowMs: () => now,
    now: () => new Date(now).toISOString(),
    wrote: () => {
      kicks += 1;
      void drain();
      if (options.kickThrows === true) throw new Error('the job host is gone');
    },
  });
  rigs.push(rig);
  state.rig = rig;
  state.drainer = new OutboxDrainer({
    get store() {
      return rig.store();
    },
    nowMs: () => now,
    warn: () => undefined,
    delivery: () => ({
      send: async (ferret, text, sendId, how) => {
        tries.push(`${ferret}|${sendId}`);
        if (gate.hold !== undefined) await gate.hold;
        if (refusing.has(ferret)) throw new AskNotTypedError('the box cannot be typed into yet');
        sent.push({ ferret, text, sendId, mayStart: how?.mayStart === true });
      },
    }),
  });
  const outbox = async (): Promise<number> => {
    const read = await rig.db().read<{ n: number }>('SELECT count(*) AS n FROM outbox');
    return read.ok ? (read.value[0]?.n ?? -1) : -1;
  };
  /** The job's last run has ended: a drain that a kick started, and the one it asked for after itself. */
  const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 200 && (running || again); turn += 1) await Bun.sleep(5);
    await Bun.sleep(20);
    for (let turn = 0; turn < 200 && (running || again); turn += 1) await Bun.sleep(5);
  };
  const raise = async (n: number, ferret = ID): Promise<AskRef> =>
    await rig
      .service()
      .view(ferret)
      .raise(
        { kind: 'yesno', title: `Carry on ${n}?`, why: 'why', raisedBy: 'agent', from: ferret },
        { requestId: `r${n}` },
      );
  const answer = async (ref: AskRef, n: number) =>
    await rig
      .service()
      .view('agenda')
      .answer(ref, { effect: 'approve' }, { requestId: `a${n}`, by: 'host' });
  const forward = (ms: number): void => {
    now += ms;
  };
  return { rig, sent, tries, refusing, gate, forward, drain, kicks: () => kicks, outbox, settled, raise, answer };
}

test('an answer is handed over with no tick of the clock: the commit kicks once, after the row is stored, and the row is typed and gone', async () => {
  const w = await world();
  const ref = await w.raise(1);
  expect(w.kicks()).toBe(0);
  await w.answer(ref, 1);
  await w.settled();
  expect(w.kicks()).toBe(1);
  expect(w.sent).toHaveLength(1);
  expect(w.sent[0]?.ferret).toBe(ID);
  expect(w.sent[0]?.sendId).toStartWith('deliver:');
  expect(await w.outbox()).toBe(0);
});

test('ten answers in a burst are each sent once and in the order they were given', async () => {
  const w = await world();
  const refs: AskRef[] = [];
  for (let n = 1; n <= 10; n += 1) refs.push(await w.raise(n));
  await Promise.all(refs.map(async (ref, i) => await w.answer(ref, i + 1)));
  await w.settled();
  expect(w.kicks()).toBe(10);
  expect(w.sent).toHaveLength(10);
  expect(new Set(w.sent.map(line => line.sendId)).size).toBe(10);
  expect(await w.outbox()).toBe(0);
});

test('answers given one after the other reach the ferret in that order', async () => {
  const w = await world();
  const refs: AskRef[] = [];
  for (let n = 1; n <= 6; n += 1) refs.push(await w.raise(n));
  for (let n = 0; n < refs.length; n += 1) await w.answer(refs[n] as AskRef, n + 1);
  await w.settled();
  const titles = w.sent.map(line => /Carry on (\d+)\?/.exec(line.text)?.[1]);
  expect(titles).toEqual(['1', '2', '3', '4', '5', '6']);
});

test('a kick that throws never turns a stored answer into an error: the answer is given, the row waits for the next drain', async () => {
  const w = await world({ kickThrows: true });
  const ref = await w.raise(1);
  await w.answer(ref, 1);
  await w.settled();
  expect(w.kicks()).toBe(1);
  expect((await w.rig.service().view('agenda').show(ref))?.state).toBe('answered');
  // The kick's own drain still ran (it was started before it threw); a row it could not take stays for the tick.
  expect(w.sent.length + (await w.outbox())).toBeGreaterThanOrEqual(1);
});

test('the same request again is a replay: it writes nothing and kicks nothing', async () => {
  const w = await world();
  const ref = await w.raise(1);
  await w.answer(ref, 1);
  await w.settled();
  expect(w.kicks()).toBe(1);
  await w.answer(ref, 1);
  await w.settled();
  expect(w.kicks()).toBe(1);
  expect(w.sent).toHaveLength(1);
});

test('a write with no outbox row (a raise, an answer to an item no ferret holds) kicks nothing', async () => {
  const w = await world();
  const ref = await w.rig
    .service()
    .view('plugin-a')
    .raise({ kind: 'yesno', title: 'No ferret', why: 'w', raisedBy: 'daemon' }, { requestId: 'p1' });
  await w.raise(2);
  expect(w.kicks()).toBe(0);
  await w.rig.service().view('agenda').answer(ref, { effect: 'approve' }, { requestId: 'p-a', by: 'host' });
  await w.settled();
  expect(w.kicks()).toBe(0);
  expect(w.sent).toHaveLength(0);
});

test('a held line (hold: true) kicks too, and still never starts a ferret', async () => {
  const w = await world();
  const tell = w.rig.service().view('board').tell;
  if (tell === undefined) throw new Error('the board view has no tell');
  await tell(ID, 'a word from the board', 'send-1', { hold: true });
  await w.settled();
  expect(w.kicks()).toBe(1);
  expect(w.sent).toHaveLength(1);
  expect(w.sent[0]?.mayStart).toBe(false);
});

test("the clock's own run is going when a wake comes: the answer is typed ONCE, and the other answer follows it", async () => {
  const w = await world();
  const first = await w.raise(1, 'wren');
  const second = await w.raise(2, 'robin');
  let open: () => void = () => undefined;
  w.gate.hold = new Promise<void>(resolve => {
    open = resolve;
  });
  // The first answer's wake starts a drain that stands inside `send`; the second answer's wake comes while it stands there.
  await w.answer(first, 1);
  for (let turn = 0; turn < 100 && w.tries.length === 0; turn += 1) await Bun.sleep(5);
  await w.answer(second, 2);
  // The clock's own run (the 5 s tick) comes now too, and a drain that is not behind a coalescing job at all.
  await w.drain();
  open();
  await w.settled();
  expect(w.sent.map(line => line.ferret).sort()).toEqual(['robin', 'wren']);
  expect(new Set(w.sent.map(line => line.sendId)).size).toBe(2);
  expect(w.tries.filter(line => line.startsWith('wren|'))).toHaveLength(1);
  expect(await w.outbox()).toBe(0);
});

test('a refused hand-over still doubles its wait (5, 10, 20 s): a wake for ANOTHER answer never makes it try sooner', async () => {
  const w = await world();
  w.refusing.add('wren');
  const refused = await w.raise(1, 'wren');
  await w.answer(refused, 1);
  await w.settled();
  const wren = (): number => w.tries.filter(line => line.startsWith('wren|')).length;
  expect(wren()).toBe(1);
  expect([retryAfterMs(1), retryAfterMs(2), retryAfterMs(3)]).toEqual([5_000, 10_000, 20_000]);
  let other = 10;
  /** Another ferret's answer is given: its wake drains what is due, and the refused one is not due. */
  const wake = async (): Promise<void> => {
    other += 1;
    await w.answer(await w.raise(other, `robin${other}`), other);
    await w.settled();
  };
  let tried = 1;
  for (const wait of [5_000, 10_000, 20_000]) {
    // A moment before it is due: a wake for another answer changes nothing for it.
    w.forward(wait - 1_000);
    await wake();
    expect(wren()).toBe(tried);
    // At its time the next wake carries it, and it is refused again, to wait twice as long.
    w.forward(1_000);
    await wake();
    tried += 1;
    expect(wren()).toBe(tried);
  }
  // The other ferrets' answers were each typed once, on their own wake.
  expect(w.sent.filter(line => line.ferret.startsWith('robin'))).toHaveLength(6);
});
