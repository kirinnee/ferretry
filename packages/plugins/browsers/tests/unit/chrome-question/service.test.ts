/**
 * The question when a ferret finds no Chrome: ONE item for the computer however many ferrets ask, closed by the daemon when a Chrome
 * program is there, quiet for a day after a dismissal, and the same after a restart. Asks is the real stub store, not a mock of it.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { AsksApiV2, RaiseInput } from '@ferretry/core-asks/contract/v2';
import {
  ChromeQuestion,
  type ChromeQuestionDeps,
  chromeSentence,
  NO_CHROME_CLOSED,
  NO_CHROME_HOW,
  NO_CHROME_KEY,
  NO_CHROME_LOOK_MS,
  NO_CHROME_QUIET_MS,
  NO_CHROME_SENTENCE,
} from '../../../daemon/chrome-question/service.ts';
import { BrowserSessionError } from '../../../daemon/pages/service.ts';
import { BrowserTransportError } from '../../../daemon/worker/protocol.ts';

/** A hand-moved clock: `every` timers fire when `advance` reaches them, and a cancelled one never does. */
function clockOf() {
  let now = Date.parse('2026-12-26T00:00:00Z');
  const timers: { every: number; next: number; fn: () => void; live: boolean }[] = [];
  return {
    nowMs: () => now,
    every: (interval: unknown, fn: () => void) => {
      const timer = { every: Number(interval), next: now + Number(interval), fn, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    live: () => timers.filter(timer => timer.live).length,
    advance: async (ms: number, settle: () => Promise<void>) => {
      const until = now + ms;
      while (true) {
        const due = timers.filter(timer => timer.live && timer.next <= until).sort((a, b) => a.next - b.next)[0];
        if (due === undefined) break;
        now = due.next;
        due.next += due.every;
        due.fn();
        await settle();
      }
      now = until;
    },
  };
}

function world(extra: Partial<ChromeQuestionDeps> = {}, store = new StubAsksV2Store(), clock = clockOf()) {
  const state = { chrome: false, override: undefined as string | undefined, on: true, failures: [] as unknown[] };
  const stub: AsksApiV2 = new StubAsksV2(store, 'browsers');
  const raised: RaiseInput[] = [];
  /** The asks the question sees: the stub, with the words of every raise kept (the stub's own item does not keep how-to). */
  const asks = {
    raise: async (input: RaiseInput, meta: Parameters<AsksApiV2['raise']>[1]) => {
      raised.push(input);
      return await stub.raise(input, meta);
    },
    find: async (query: Parameters<AsksApiV2['find']>[0]) => await stub.find(query),
    show: async (ref: Parameters<AsksApiV2['show']>[0]) => await stub.show(ref),
    close: async (...args: Parameters<AsksApiV2['close']>) => await stub.close(...args),
  };
  const names: Record<string, string> = { f1: 'Willow', f2: 'Birch' };
  const question = new ChromeQuestion({
    asks: () => (state.on ? asks : undefined),
    chromeHere: () => state.chrome,
    override: () => state.override,
    ferretName: async ferret => names[ferret],
    computerName: () => 'Studio Mac',
    clock,
    failed: error => state.failures.push(error),
    ...extra,
  });
  const rows = async (states: ('open' | 'answered' | 'dismissed' | 'archived')[] = ['open']) =>
    (await asks.find({ key: NO_CHROME_KEY, state: states, limit: 50 })).rows;
  const owner = new StubAsksV2(store, 'agenda');
  return { state, store, clock, question, asks, rows, owner, raised };
}

describe('the owner is asked once when a ferret finds no Chrome', () => {
  test('two ferrets, five tries: every ferret reads the one sentence, the owner has ONE item that says what and where', async () => {
    const w = world();
    const said = ['f1', 'f2', 'f1', 'f2', 'f1'].map(ferret => w.question.asked(ferret));
    await w.question.idle();
    expect(said).toEqual(Array(5).fill(NO_CHROME_SENTENCE));
    const rows = await w.rows();
    expect(rows).toHaveLength(1);
    const item = await w.asks.show(rows[0]!.id);
    expect(item?.title).toBe('Install Google Chrome on Studio Mac?');
    expect(item?.why).toBe('Willow wants to open a web page, and there is no Chrome on this computer.');
    expect(item?.type).toBe('task');
    expect(item?.about).toEqual({ kind: 'machine' });
    expect(item?.raisedBy).toBe('daemon');
    expect(w.raised).toHaveLength(1);
    expect(w.raised[0]?.howToResolve).toBe(NO_CHROME_HOW);
  });

  test('the sentence tells the ferret not to install it, to tell the owner where the way is, to go on without, and promises no item', () => {
    expect(NO_CHROME_SENTENCE).toContain('Do not install it yourself');
    expect(NO_CHROME_SENTENCE).toContain('tell the owner once that Settings, Computer tools has the way to install it');
    expect(NO_CHROME_SENTENCE).not.toContain('is asked');
    expect(NO_CHROME_SENTENCE).toContain('Go on without a browser if you can');
    expect(NO_CHROME_SENTENCE).toContain('try again later');
    expect(NO_CHROME_SENTENCE).not.toContain('you are told');
  });

  test('Chrome appears: within a minute the daemon closes the item with its own words, and the look stops', async () => {
    const w = world();
    w.question.asked('f1');
    await w.question.idle();
    expect(w.clock.live()).toBe(1);
    await w.clock.advance(NO_CHROME_LOOK_MS, async () => await w.question.idle());
    expect(await w.rows()).toHaveLength(1);
    w.state.chrome = true;
    await w.clock.advance(NO_CHROME_LOOK_MS, async () => await w.question.idle());
    expect(await w.rows()).toHaveLength(0);
    const closed = (await w.rows(['answered', 'dismissed', 'archived']))[0];
    expect((await w.asks.show(closed!.id))?.closeReason).toBe('source-gone');
    expect(NO_CHROME_CLOSED).toBe('Chrome is installed.');
    expect(w.clock.live()).toBe(0);
  });

  test('Chrome gone again later is a NEW item, and a closed one is never reopened', async () => {
    const w = world();
    w.question.asked('f1');
    await w.question.idle();
    w.state.chrome = true;
    await w.clock.advance(NO_CHROME_LOOK_MS, async () => await w.question.idle());
    w.state.chrome = false;
    w.question.asked('f2');
    await w.question.idle();
    const open = await w.rows();
    expect(open).toHaveLength(1);
    expect((await w.asks.show(open[0]!.id))?.why).toContain('Birch');
    // Two items in all: the first one closed, the second one open.
    expect(w.store.asks.size).toBe(2);
  });

  test('dismissed: no new item for a day, then the question is asked again', async () => {
    const w = world();
    w.question.asked('f1');
    await w.question.idle();
    const first = (await w.rows())[0]!;
    await w.owner.ownerAction({ action: 'dismiss', ask: first.id }, { requestId: 'dismiss-1', by: 'host' });
    const closedAt = Date.parse((await w.asks.show(first.id))!.closedAt!);
    // The clock is read against the item's own close time.
    const near = world({ clock: { ...w.clock, nowMs: () => closedAt + NO_CHROME_QUIET_MS - 1 } }, w.store, w.clock);
    expect(near.question.asked('f2')).toBe(NO_CHROME_SENTENCE);
    await near.question.idle();
    expect(await near.rows()).toHaveLength(0);
    const later = world({ clock: { ...w.clock, nowMs: () => closedAt + NO_CHROME_QUIET_MS } }, w.store, w.clock);
    later.question.asked('f2');
    await later.question.idle();
    expect(await later.rows()).toHaveLength(1);
  });

  test('the words of the item pass the notice checker with the worst input: the longest computer name and a ferret with no name', async () => {
    // StubAsksV2 runs the checker on every raise a daemon part makes: a raise that broke a rule would throw here.
    const longest = world({ computerName: () => 'a-computer-with-a-very-long-name-'.repeat(8) });
    longest.question.asked('f1');
    await longest.question.idle();
    expect(longest.state.failures).toEqual([]);
    // a name that would push the title past its length is left out, never cut in half
    expect((await longest.rows()).map(row => row.title)).toEqual(['Install Google Chrome on this computer?']);
    const unnamed = world({ ferretName: async () => undefined });
    unnamed.question.asked('f1');
    await unnamed.question.idle();
    expect(unnamed.state.failures).toEqual([]);
    expect(await unnamed.rows()).toHaveLength(1);
  });

  test('Done while Chrome is still missing is quiet for a day too, then the question is asked again', async () => {
    const w = world();
    w.question.asked('f1');
    await w.question.idle();
    const first = (await w.rows())[0]!;
    await w.owner.ownerAction({ action: 'resolve', ask: first.id }, { requestId: 'done-1', by: 'host' });
    const shown = (await w.asks.show(first.id))!;
    expect(shown.state).toBe('answered');
    const closedAt = Date.parse(shown.closedAt!);
    const near = world({ clock: { ...w.clock, nowMs: () => closedAt + NO_CHROME_QUIET_MS - 1 } }, w.store, w.clock);
    expect(near.question.asked('f2')).toBe(NO_CHROME_SENTENCE);
    await near.question.idle();
    expect(await near.rows()).toHaveLength(0);
    const later = world({ clock: { ...w.clock, nowMs: () => closedAt + NO_CHROME_QUIET_MS } }, w.store, w.clock);
    later.question.asked('f2');
    await later.question.idle();
    expect(await later.rows()).toHaveLength(1);
  });

  test('another launch failure (a Chrome IS there): no item, and the ferret keeps its own words', async () => {
    const w = world();
    w.state.chrome = true;
    expect(w.question.asked('f1')).toBeUndefined();
    await w.question.idle();
    expect(await w.rows()).toHaveLength(0);
    expect(w.clock.live()).toBe(0);
  });

  test('FY_CHROME_BIN naming a program that is missing: no item, the failure keeps its words', async () => {
    const w = world();
    w.state.override = '/opt/missing/chrome';
    expect(w.question.asked('f1')).toBeUndefined();
    await w.question.idle();
    expect(await w.rows()).toHaveLength(0);
  });

  test('Asks off: the ferret keeps today’s sentence and nothing is raised', async () => {
    const w = world();
    w.state.on = false;
    expect(w.question.asked('f1')).toBeUndefined();
    await w.question.idle();
    w.state.on = true;
    expect(await w.rows()).toHaveLength(0);
  });

  test('a restart between: still ONE item, found again by its key; the look goes on and it closes', async () => {
    const first = world();
    first.question.asked('f1');
    await first.question.idle();
    first.question.stop();
    const clock = clockOf();
    const second = world({}, first.store, clock);
    second.question.start();
    await second.question.idle();
    expect(clock.live()).toBe(1);
    second.question.asked('f2');
    await second.question.idle();
    expect(await second.rows()).toHaveLength(1);
    second.state.chrome = true;
    await clock.advance(NO_CHROME_LOOK_MS, async () => await second.question.idle());
    expect(await second.rows()).toHaveLength(0);
    expect(clock.live()).toBe(0);
  });

  test('a restart with no open item runs no timer at all', async () => {
    const w = world();
    w.question.start();
    await w.question.idle();
    expect(w.clock.live()).toBe(0);
  });

  test('the owner closing the item ends the look at its next turn', async () => {
    const w = world();
    w.question.asked('f1');
    await w.question.idle();
    const item = (await w.rows())[0]!;
    await w.owner.ownerAction({ action: 'dismiss', ask: item.id }, { requestId: 'dismiss-2', by: 'host' });
    await w.clock.advance(NO_CHROME_LOOK_MS, async () => await w.question.idle());
    expect(w.clock.live()).toBe(0);
  });

  test('an ask that cannot be raised never fails or slows the call: the sentence still comes, and the failure is said once', async () => {
    const broken = {
      find: async () => {
        throw new Error('asks is down');
      },
    } as unknown as AsksApiV2;
    const w = world({ asks: () => broken });
    expect(w.question.asked('f1')).toBe(NO_CHROME_SENTENCE);
    expect(w.question.asked('f2')).toBe(NO_CHROME_SENTENCE);
    await w.question.idle();
    expect(w.state.failures).toHaveLength(1);
  });

  test('the look is made when asked: a Chrome that was there a minute ago does not hide a missing one now', () => {
    const w = world();
    w.state.chrome = true;
    expect(w.question.asked('f1')).toBeUndefined();
    w.state.chrome = false;
    expect(w.question.asked('f1')).toBe(NO_CHROME_SENTENCE);
  });
});

describe('which failures the question answers', () => {
  const asked: string[] = [];
  const question = {
    asked: (ferret: string) => {
      asked.push(ferret);
      return NO_CHROME_SENTENCE;
    },
  };
  const agent = { agent: true, ferret: 'f1' };

  test('a ferret’s failed launch, from the session or from the worker', () => {
    expect(chromeSentence(new BrowserSessionError('launch_failed', 'x'), agent, question)).toBe(NO_CHROME_SENTENCE);
    expect(chromeSentence(new BrowserTransportError('launch_failed', 'x', 503), agent, question)).toBe(
      NO_CHROME_SENTENCE,
    );
    expect(asked).toEqual(['f1', 'f1']);
  });

  test('a launch on ANOTHER computer (a remote identity) says nothing about this one’s Chrome', () => {
    asked.length = 0;
    expect(chromeSentence(new BrowserSessionError('launch_failed', 'x', true), agent, question)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test('a person’s own call never raises the item, nor does any other failure', () => {
    asked.length = 0;
    const person = { agent: false, ferret: 'f1' };
    expect(chromeSentence(new BrowserSessionError('launch_failed', 'x'), person, question)).toBeUndefined();
    expect(chromeSentence(new BrowserSessionError('conflict', 'x'), agent, question)).toBeUndefined();
    expect(chromeSentence(new BrowserTransportError('profile_busy', 'x', 409), agent, question)).toBeUndefined();
    expect(chromeSentence(new Error('boom'), agent, question)).toBeUndefined();
    expect(chromeSentence(new BrowserSessionError('launch_failed', 'x'), undefined, question)).toBeUndefined();
    expect(chromeSentence(new BrowserSessionError('launch_failed', 'x'), agent, undefined)).toBeUndefined();
    expect(asked).toEqual([]);
  });
});
