/**
 * While a machine is away one walk at a time asks for it (`app/carriers/outage-gate.ts`), read against the REAL connection
 * model on a clock the test turns: who dials, who waits, and how many dials a minute that makes.
 */
import { describe, expect, test } from 'bun:test';
import {
  ACT_AGAIN_MS,
  type GateClose,
  type GateTurn,
  LEADER_STALE_AFTER_MS,
  OutageGate,
  STREAM_LEADS_AFTER_MS,
  TURN_KEPT_MS,
  type WalkPurpose,
} from '../../../app/carriers/outage-gate.ts';
import { DaemonConnectionHealth, reconnectDelayMs } from '../../../app/lib/connection-health.ts';

/** The first retry's wait where `random` is 0. */
const FIRST_RETRY_MS = reconnectDelayMs(0, 0);
const LAPTOP = 'laptop-fingerprint';
const ABSENT: GateClose = { code: 4404, reason: 'no daemon holds this rendezvous' };
const OUTAGE = { failures: [], daemonAbsent: true, relaysNeverOpened: false };

/** One clock for every page of a test; `advance` runs what falls due, in order, letting promises settle in between. */
const clock = () => {
  let now = 0;
  let due: { at: number; run: () => void }[] = [];
  const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 60; tick += 1) await Promise.resolve();
  };
  return {
    now: () => now,
    after: (ms: number, run: () => void) => void due.push({ at: now + ms, run }),
    settle,
    advance: async (ms: number): Promise<void> => {
      const until = now + ms;
      for (;;) {
        await settle();
        const next = due.filter(timer => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (next === undefined) break;
        due = due.filter(timer => timer !== next);
        now = next.at;
        next.run();
      }
      now = until;
      await settle();
    },
  };
};
type Clock = ReturnType<typeof clock>;

/**
 * One page: the model, the gate, and walks that ask for the machine. `read` says whether the loop's own attempt sends a
 * request (it does while the page holds a client); `machine.away` decides how a walk that dials ends.
 */
const page = (time: Clock, machine: { away: boolean }, options: { read?: boolean; random?: number } = {}) => {
  const dials: { readonly at: number; readonly who: string }[] = [];
  const health: DaemonConnectionHealth = new DaemonConnectionHealth(
    {
      now: time.now,
      random: () => options.random ?? 0,
      isOnline: () => true,
      schedule: (run, ms) => {
        let live = true;
        time.after(ms, () => {
          if (live) run();
        });
        return () => {
          live = false;
        };
      },
    },
    async () => (options.read === false ? undefined : (await ask('the loop’s read')) === 'carried'),
  );
  const gate = new OutageGate(health, time.after, time.now);
  const ask = async (who: string, purpose: WalkPurpose = 'read'): Promise<'carried' | GateClose> => {
    const turn = gate.enter(LAPTOP, purpose, false);
    const waitedOut = await turn.admitted();
    if (waitedOut !== undefined && waitedOut !== 'try') {
      turn.left();
      return waitedOut;
    }
    dials.push({ at: time.now(), who });
    await Promise.resolve();
    if (machine.away) {
      health.outage(LAPTOP, OUTAGE);
      turn.failed(ABSENT);
      turn.left();
      return ABSENT;
    }
    health.answered(LAPTOP);
    turn.left();
    return 'carried';
  };
  return { health, gate, ask, dials };
};

describe('a machine that is there', () => {
  test('nothing waits, whatever a walk ends with', async () => {
    const time = clock();
    const { gate } = page(time, { away: false });
    const turn: GateTurn = gate.enter(LAPTOP, 'stream', false);
    expect(await turn.admitted()).toBeUndefined();
    turn.failed(ABSENT);
    turn.left();
    expect(await gate.enter(LAPTOP, 'read', false).admitted()).toBeUndefined();
  });
});

describe('a machine that is away', () => {
  test('nothing dials between two attempts; an attempt lets one request through and the others end like it, undialled', async () => {
    const time = clock();
    const at = page(time, { away: true });
    await at.ask('the first');
    const others = [at.ask('a panel'), at.ask('another panel')];
    await time.settle();
    expect(at.dials.map(dial => dial.who)).toEqual(['the first']);

    await time.advance(FIRST_RETRY_MS);

    expect(at.dials.map(dial => dial.who)).toEqual(['the first', 'a panel']);
    expect(await Promise.all(others)).toEqual([ABSENT, ABSENT]);
  });

  test('a stream keeps waiting through failed attempts, and everything that waits dials at once when one is carried', async () => {
    const time = clock();
    const machine = { away: true };
    const at = page(time, machine);
    await at.ask('the first');
    const streams = [at.ask('chat', 'stream'), at.ask('bus', 'stream'), at.ask('sync', 'stream')];
    await time.advance(30_000);
    expect(at.dials.filter(dial => ['chat', 'bus', 'sync'].includes(dial.who))).toEqual([]);

    machine.away = false;
    await time.advance(10_000);

    expect(await Promise.all(streams)).toEqual(['carried', 'carried', 'carried']);
    const back = at.dials.slice(-4);
    expect(back.map(dial => dial.who)).toEqual(['the loop’s read', 'chat', 'bus', 'sync']);
    expect(new Set(back.map(dial => dial.at)).size).toBe(1);
  });

  test('an attempt that brings no request lets a stream ask, a moment later', async () => {
    const time = clock();
    const at = page(time, { away: true }, { read: false });
    await at.ask('the first');
    const chat = at.ask('chat', 'stream');
    const bus = at.ask('bus', 'stream');
    await time.advance(FIRST_RETRY_MS + STREAM_LEADS_AFTER_MS - 1);
    expect(at.dials).toHaveLength(1);

    await time.advance(1);

    expect(at.dials.map(dial => dial.who)).toEqual(['the first', 'chat']);
    expect(await chat).toEqual(ABSENT);
    // The other one is still waiting: a later attempt is its own.
    await time.advance(5_000);
    expect(await bus).toEqual(ABSENT);
  });

  test('a walk whose page closed it gives up its place while it waits, and hands its turn on while it dials', async () => {
    const time = clock();
    const at = page(time, { away: true }, { read: false });
    await at.ask('the first');
    const closed = at.gate.enter(LAPTOP, 'read', false);
    closed.left();
    const asked = at.gate.enter(LAPTOP, 'stream', false);
    await time.advance(FIRST_RETRY_MS + STREAM_LEADS_AFTER_MS);
    expect(await asked.admitted()).toBeUndefined();
    const next = at.ask('the next');
    asked.left();
    await time.advance(TURN_KEPT_MS);
    expect(await next).toEqual(ABSENT);
    expect(at.dials).toEqual([
      { who: 'the first', at: 0 },
      { who: 'the next', at: FIRST_RETRY_MS + STREAM_LEADS_AFTER_MS + TURN_KEPT_MS },
    ]);
  });

  test('a walk that goes on with a fresh session keeps its turn, and answers for the ones that waited on it', async () => {
    const time = clock();
    const at = page(time, { away: true }, { read: false });
    await at.ask('the first');
    const leading = at.gate.enter(LAPTOP, 'read', false);
    const waiting = at.ask('a panel');
    await time.advance(FIRST_RETRY_MS);
    expect(await leading.admitted()).toBeUndefined();
    leading.left();
    leading.back();
    await time.advance(TURN_KEPT_MS);
    expect(at.dials).toHaveLength(1);
    leading.failed(ABSENT);
    expect(await waiting).toEqual(ABSENT);
    expect(at.dials).toHaveLength(1);
  });

  test('a read between two attempts ends at once with the last answer, dialling nothing', async () => {
    const time = clock();
    const at = page(time, { away: true });
    await at.ask('the first');
    await time.advance(30_000);
    const before = at.dials.length;
    const asked = at.gate.enter(LAPTOP, 'read', false);
    expect(await asked.admitted()).toEqual(ABSENT);
    asked.failed({ code: 1006, reason: 'said by nobody who dialled' });
    asked.left();
    asked.back();
    expect(await at.ask('a panel')).toEqual(ABSENT);
    expect(at.dials).toHaveLength(before);
  });

  test('a press dials for itself at once; right after another dial it gets that one’s answer', async () => {
    const time = clock();
    const machine = { away: true };
    const at = page(time, machine);
    await at.ask('the first');
    await time.advance(FIRST_RETRY_MS + 1_000 + 3_000);
    const before = at.dials.length;
    const pressed = time.now() + ACT_AGAIN_MS;
    await time.advance(ACT_AGAIN_MS);

    expect(await at.ask('send', 'act')).toEqual(ABSENT);
    expect(await at.ask('send again', 'act')).toEqual(ABSENT);

    expect(at.dials.slice(before)).toEqual([{ who: 'send', at: pressed }]);
    // The machine is back: the press is what finds out, and the streams come with it.
    const chat = at.ask('chat', 'stream');
    await time.advance(ACT_AGAIN_MS - 1);
    machine.away = false;
    await time.advance(1);
    expect(await at.ask('send', 'act')).toBe('carried');
    expect(await chat).toBe('carried');
  });

  test('one session refused while another is alive is no absence: nothing waits', async () => {
    const time = clock();
    const at = page(time, { away: true });
    await at.ask('the first');
    expect(await at.gate.enter(LAPTOP, 'stream', true).admitted()).toBeUndefined();
  });

  test('one machine that is away holds nobody back who asks for another', async () => {
    const time = clock();
    const at = page(time, { away: true });
    await at.ask('the first');
    at.health.outage('workstation-fingerprint', OUTAGE);
    const waiting = at.gate.enter(LAPTOP, 'stream', false);
    const other = at.gate.enter('workstation-fingerprint', 'stream', false);
    at.health.answered('workstation-fingerprint');
    expect(await other.admitted()).toBeUndefined();
    const went: string[] = [];
    void waiting.admitted().then(() => went.push('the laptop'));
    await time.settle();
    expect(went).toEqual([]);
    expect(await at.gate.enter('a machine never heard of', 'read', false).admitted()).toBeUndefined();
  });

  test('“online” and a page shown again dial at once, whatever the wait still was', async () => {
    const time = clock();
    const machine = { away: true };
    const at = page(time, machine, { random: 0.999 });
    await at.ask('the first');
    const chat = at.ask('chat', 'stream');
    await time.advance(90_000);
    machine.away = false;
    const asked = time.now();
    at.health.retryNow(LAPTOP);
    await time.settle();

    expect(await chat).toBe('carried');
    expect(at.dials.filter(dial => dial.at >= asked).map(dial => dial.at)).toEqual([asked, asked]);
  });

  test('an attempt nobody used belongs to the next walk that asks: “online” may be heard before the page asks', async () => {
    const time = clock();
    const at = page(time, { away: true }, { read: false });
    await at.ask('the first');
    at.health.retryNow(LAPTOP);
    await time.settle();
    expect(at.dials).toHaveLength(1);

    expect(await at.ask('a panel')).toEqual(ABSENT);

    expect(at.dials.map(dial => [dial.who, dial.at])).toEqual([
      ['the first', 0],
      ['a panel', 0],
    ]);
  });

  test('an attempt made while a walk still dials is not lost when that walk finds nothing', async () => {
    const time = clock();
    const at = page(time, { away: true }, { read: false });
    await at.ask('the first');
    const slow = at.gate.enter(LAPTOP, 'stream', false);
    await time.advance(FIRST_RETRY_MS + STREAM_LEADS_AFTER_MS);
    expect(await slow.admitted()).toBeUndefined();
    const next = at.ask('the next', 'stream');
    at.health.retryNow(LAPTOP);
    await time.settle();
    slow.failed(ABSENT);
    await time.advance(STREAM_LEADS_AFTER_MS);
    expect(await next).toEqual(ABSENT);
  });

  test('a page shown again is not held by a walk still dialling over the link from before', async () => {
    const time = clock();
    const at = page(time, { away: true }, { read: false });
    at.gate.again(LAPTOP);
    await at.ask('the first');
    const stuck = at.gate.enter(LAPTOP, 'read', false);
    const waiting = at.gate.enter(LAPTOP, 'read', false);
    await time.advance(FIRST_RETRY_MS);
    expect(await stuck.admitted()).toBeUndefined();
    const went: string[] = [];
    void waiting.admitted().then(() => went.push('the next'));

    // A signal right after it was let through changes nothing: that walk IS the dial the signal asks for.
    at.gate.again(LAPTOP);
    await time.advance(LEADER_STALE_AFTER_MS);
    expect(went).toEqual([]);
    at.gate.again(LAPTOP);
    await time.settle();

    expect(went).toEqual(['the next']);
    // The stuck one ends at last: whoever is let through now is not its concern.
    const later = at.gate.enter(LAPTOP, 'read', false);
    stuck.failed(ABSENT);
    waiting.failed(ABSENT);
    expect(await later.admitted()).toEqual(ABSENT);
  });

  test('a device the machine refused, or a pairing that ended, keeps nobody waiting', async () => {
    const time = clock();
    const at = page(time, { away: true });
    await at.ask('the first');
    const settled = at.gate.enter(LAPTOP, 'stream', false);
    at.health.settled(LAPTOP);
    expect(await settled.admitted()).toBeUndefined();
    at.health.outage(LAPTOP, OUTAGE);
    const cleared = at.gate.enter(LAPTOP, 'stream', false);
    at.health.clearDaemon(LAPTOP);
    expect(await cleared.admitted()).toBeUndefined();
  });
});

describe('what an absent machine costs its relay, which admits 30 dials a minute whoever sends them', () => {
  /** `count` pages, each with four streams and a panel asking again on their own short waits, for `minutes`. */
  const away = async (count: number, random: number, minutes: number): Promise<readonly number[]> => {
    const time = clock();
    const pages = Array.from({ length: count }, () => page(time, { away: true }, { random }));
    for (const at of pages) {
      await at.ask('the first');
      const again = (who: string, wait: number, purpose: WalkPurpose): void =>
        time.after(wait, () => void at.ask(who, purpose).then(() => again(who, wait, purpose)));
      for (const who of ['bus', 'chat', 'draft', 'sync']) again(who, 1_000, 'stream');
      again('a panel', 2_000, 'read');
    }
    await time.advance(minutes * 60_000);
    return pages.flatMap(at => at.dials.map(dial => dial.at));
  };
  const most = (dials: readonly number[], from: number): number =>
    Math.max(
      ...dials.filter(at => at >= from).map(at => dials.filter(other => other > at - 60_000 && other <= at).length),
    );

  test('two pages leave room for eight sessions in every minute, with the shortest waits there are', async () => {
    expect(most(await away(2, 0, 4), 0)).toBeLessThanOrEqual(22);
  });

  test('four pages stay under the limit once the first minute is over', async () => {
    expect(most(await away(4, 0.5, 5), 65_000)).toBeLessThanOrEqual(28);
  });
});
