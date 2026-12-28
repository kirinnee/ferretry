import { describe, it } from 'bun:test';
import should from 'should';
import type { Instant } from '@ferretry/std';
import type { BackgroundFact, OverAsked } from '../../../../../contract/index.ts';
import { KeyedSerialExecutor } from '../../../../../daemon/adapters/storage/keyed-serial-executor.ts';
import type { ScreenFact, Tri } from '../../../../../daemon/lib/over/judge.ts';
import {
  OverService,
  type OverPorts,
  type OverRecord,
  type WakeOutcome,
} from '../../../../../daemon/lib/over/service.ts';

/** One helper ('h') under one lead, on a fake clock: nothing sleeps, every fact is a field the test moves. */
function world(change: Partial<OverRecord> = {}) {
  const w = {
    nowMs: Date.parse('2026-12-24T23:00:00.000Z'),
    record: {
      parent: 'lead',
      mode: 'auto',
      machine: undefined,
      state: 'idle',
      stateAt: '2026-12-24T22:59:00.000Z',
      launchCount: 1,
      harness: 'claude-code',
      ...change,
    } as OverRecord,
    known: true,
    declared: false,
    /** It said it waits and named nothing that ends it. */
    openWait: false,
    screen: 'clear' as ScreenFact,
    pending: 'none' as Tri,
    /** When Mailbox says the newest message but the judge's own question was typed, and the newest that is new work. */
    handedAt: undefined as Instant | undefined,
    workAt: undefined as Instant | undefined,
    helpers: 'none' as Tri,
    wake: 'delivered' as WakeOutcome['state'],
    /** The instant Mailbox says it delivered the question (`undefined`: its receipt names none). */
    wakeAt: undefined as Instant | undefined,
    writable: true,
    lastWords: 'All done, tests green.' as string | undefined,
    /** What the harness answers when it does not just repeat the turn end's word (a harness with its own source). */
    harnessSays: undefined as BackgroundFact | undefined,
    mayTouch: true,
    stored: undefined as OverAsked | undefined,
    /** What reading the stored claim comes to: it reads, it cannot be read, or it was read and is damaged (until written anew). */
    readMode: 'ok' as 'ok' | 'unreadable' | 'damaged',
    /** The log lines the judge said. */
    warned: [] as string[],
    sent: [] as { key: string; text: string }[],
    /** How often each dear read was made. */
    reads: { pending: 0, screen: 0, helpers: 0, background: 0 },
    advance(ms: number): void {
      w.nowMs += ms;
    },
    /** The helper went idle `ago` ms ago. */
    idleFor(ago: number): void {
      w.record = { ...w.record, state: 'idle', stateAt: new Date(w.nowMs - ago).toISOString() };
    },
    service: undefined as unknown as OverService,
  };
  const serial = new KeyedSerialExecutor();
  const ports: OverPorts = {
    nowMs: () => w.nowMs,
    binary: 'fy',
    record: ferret => (ferret === 'h' && w.known ? w.record : undefined),
    declared: () => (w.declared ? 'bound' : w.openWait ? 'open' : 'nothing'),
    screen: async () => {
      w.reads.screen += 1;
      return w.screen;
    },
    pending: async () => {
      w.reads.pending += 1;
      return {
        pending: w.pending,
        ...(w.handedAt === undefined ? {} : { lastHandedAt: w.handedAt }),
        ...(w.workAt === undefined ? {} : { lastWorkAt: w.workAt }),
      };
    },
    helpers: () => {
      w.reads.helpers += 1;
      return w.helpers;
    },
    readAsked: async () => {
      if (w.readMode === 'unreadable') return { state: 'unreadable' };
      if (w.readMode === 'damaged') return { state: 'damaged' };
      return w.stored === undefined ? { state: 'none' } : { state: 'record', record: w.stored };
    },
    warn: message => {
      w.warned.push(message);
    },
    writeAsked: async (_ferret, asked) => {
      if (!w.writable) return false;
      w.stored = asked;
      // A damaged file written anew reads well again.
      if (w.readMode === 'damaged') w.readMode = 'ok';
      return true;
    },
    rewriteDamaged: async (_ferret, asked) => {
      if (!w.writable) return false;
      w.stored = asked;
      w.readMode = 'ok';
      return true;
    },
    wake: async (_ferret, key, text) => {
      w.sent.push({ key, text });
      return { state: w.wake, at: w.wakeAt };
    },
    background: async (_ferret, report) => {
      w.reads.background += 1;
      return w.harnessSays ?? report ?? 'unknown';
    },
    lastWords: async () => w.lastWords,
    serial: async (ferret, work) => await serial.run(ferret, work),
    mayTouch: () => w.mayTouch,
  };
  w.service = new OverService(ports);
  /** A daemon that restarted: the stored claim stays, everything in memory is gone. */
  const restart = (): OverService => (w.service = new OverService(ports));
  return Object.assign(w, { restart, ports });
}

type World = ReturnType<typeof world>;

/** An instant `seconds` after `t0`. */
const at = (t0: number, seconds: number): Instant => new Date(t0 + seconds * 1_000).toISOString() as Instant;
/** Moves the fake clock to `t0 + seconds`. */
const goto = (w: World, t0: number, seconds: number): void => {
  w.nowMs = t0 + seconds * 1_000;
};
/** The registry's own state: `state` since `since` seconds after `t0`. */
const registry = (w: World, t0: number, state: 'idle' | 'working', since: number): void => {
  w.record = { ...w.record, state, stateAt: at(t0, since) };
};
/** Polls once at `seconds` after `t0`. */
const poll = async (w: World, t0: number, seconds: number) => {
  goto(w, t0, seconds);
  return await w.service.waited('h', 20);
};

const QUESTION = 'Your turn is over and nothing of yours is running.';

describe('asking a helper whether its turn is over', () => {
  it('should ask once when a wait begins on a helper that has long been idle, and never again for that work', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
    should(w.sent[0]?.text).startWith(QUESTION);
    should(w.sent[0]?.text).containEql('`fy signal done "<result>"`');
    for (let round = 0; round < 3; round += 1) {
      w.advance(2_000);
      should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    }
    should(w.sent).have.length(1);
  });

  it('should send one message when two waits begin at once', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await Promise.all([w.service.waited('h', 20), w.service.waited('h', 20)]);
    should(w.sent).have.length(1);
  });

  it('should say over when the turn that answered it ended too, with the last words, and not stop the helper', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    // The question was typed (a prompt submitted), the answer turn ran and ended without done.
    w.advance(1_000);
    w.service.turnBegan('h');
    w.advance(3_000);
    w.service.turnEnded('h', 'none');
    const endedAt = new Date(w.nowMs).toISOString();
    // Not yet idle for five seconds without a break: no word yet (a next turn may be starting).
    w.idleFor(500);
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    w.advance(6_000);
    should(await w.service.waited('h', 20)).eql({
      asked: true,
      over: { since: endedAt, lastWords: 'All done, tests green.' },
    });
    // It stands while the facts hold.
    w.advance(2_000);
    should((await w.service.waited('h', 20))?.over?.since).equal(endedAt);
    should(w.sent).have.length(1);
  });

  it('should give the lead the question of a helper that needs an answer, ask nothing more, and take the word away when the lead answers', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    // It answers with a question of its own and ends the turn, with no signal.
    w.lastWords = 'I found no hours for the second shop. Which are they?';
    w.advance(1_000);
    w.service.turnBegan('h');
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    w.idleFor(0);
    w.advance(6_000);
    for (let round = 0; round < 3; round += 1) {
      w.advance(2_000);
      should((await w.service.waited('h', 20))?.over?.lastWords).equal(w.lastWords);
    }
    should(w.sent).have.length(1);
    // The lead's answer is new work: nothing is over while it is under way.
    w.handedAt = new Date(w.nowMs).toISOString() as Instant;
    w.workAt = w.handedAt;
    w.advance(1_000);
    should((await w.service.waited('h', 20))?.over).equal(null);
    should(w.sent).have.length(1);
  });

  it('should leave out the last words when the transcript holds none', async () => {
    const w = world();
    w.lastWords = undefined;
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    w.service.turnBegan('h');
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    w.idleFor(10_000);
    should((await w.service.waited('h', 20))?.over).eql({ since: new Date(w.nowMs).toISOString() });
  });

  it('should not say over when the answer turn ended before the question was delivered (a turn end on its way)', async () => {
    const w = world();
    w.wake = 'not-yet';
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    should(w.stored?.over?.deliveredAt).equal(undefined);
    // The end that was on its way arrives; then the delivery is seen.
    w.advance(100);
    w.service.turnEnded('h', 'none');
    w.wake = 'delivered';
    w.advance(100);
    w.wakeAt = new Date(w.nowMs).toISOString() as Instant;
    await w.service.waited('h', 20);
    should(w.stored?.over?.deliveredAt).not.equal(undefined);
    w.idleFor(10_000);
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    // The question was handed over again under the very same key: one message.
    should(new Set(w.sent.map(sent => sent.key)).size).equal(1);
  });

  it('should not ask twice when the daemon restarts between the question and the answer', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    w.restart();
    w.advance(2_000);
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
  });

  it('should hand the same message over again, never a second one, when the restart came before the delivery was seen', async () => {
    const w = world();
    w.wake = 'not-yet';
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    w.restart();
    w.advance(2_000);
    await w.service.waited('h', 20);
    should(w.sent).have.length(2);
    should(w.sent[1]?.key).equal(w.sent[0]?.key);
  });

  it('should not ask a helper whose turn ended without a report, such as a launch without the hooks', async () => {
    const w = world({ harness: 'codex' });
    should(await w.service.waited('h', 20)).eql({ asked: false, over: null });
    w.service.turnEnded('h');
    should(await w.service.waited('h', 20)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
  });

  it('should never say over without a turn end after the delivery, however long the helper idles', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    w.restart();
    w.advance(600_000);
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
  });
});

describe('what keeps the question from being asked', () => {
  const none = async (w: World): Promise<void> => {
    should(await w.service.waited('h', 20)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
  };

  it('should not ask a ferret that is not a helper on this machine', async () => {
    for (const change of [
      { parent: undefined },
      { mode: 'interactive' as const },
      { machine: 'other' },
      { state: 'working' as const },
    ]) {
      const w = world(change);
      w.service.turnEnded('h', 'none');
      await none(w);
    }
  });

  it('should not ask a helper that stopped idling less than five seconds ago, or that works', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    w.idleFor(4_000);
    await none(w);
    w.record = { ...w.record, state: 'working' };
    await none(w);
  });

  it('should not ask while a wait or long work is declared, a message is queued, a helper lives, or the screen is busy', async () => {
    for (const change of [
      { declared: true },
      { pending: 'some' as Tri },
      { pending: 'unknown' as Tri },
      { helpers: 'some' as Tri },
      { helpers: 'unknown' as Tri },
      { screen: 'busy' as ScreenFact },
      { screen: 'unknown' as ScreenFact },
    ]) {
      const w = world();
      Object.assign(w, change);
      w.service.turnEnded('h', 'none');
      await none(w);
    }
  });

  it('should not ask while a background shell, agent or timer runs, or when that is not known', async () => {
    const some = world();
    some.service.turnEnded('h', 'some');
    await none(some);
    const unsaid = world();
    unsaid.service.turnEnded('h');
    await none(unsaid);
    // The word belongs to one end of a turn: a turn that began after it makes it old.
    const old = world();
    old.service.turnEnded('h', 'none');
    old.advance(1_000);
    old.service.turnBegan('h');
    await none(old);
  });

  it('should not ask after a restart, until the next end of a turn', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    w.restart();
    await none(w);
  });

  it('should not ask when the claim could not be written down, nor say it was asked', async () => {
    const w = world();
    w.writable = false;
    w.service.turnEnded('h', 'none');
    await none(w);
  });

  it('should not ask when Mailbox’s instants cannot be read (unknown): nothing is asked, nothing is said', async () => {
    const w = world();
    w.pending = 'unknown';
    w.service.turnEnded('h', 'none');
    await none(w);
    should(w.reads.screen + w.reads.helpers + w.reads.background).equal(0);
  });

  it('should say no question is out when Mailbox refused it, and try again once for each idle, never in a storm', async () => {
    const w = world();
    const t0 = w.nowMs;
    w.wake = 'refused';
    w.service.turnEnded('h', 'none');
    should(await w.service.waited('h', 20)).eql({ asked: false, over: null });
    should(w.stored?.over?.refusedAt).not.equal(undefined);
    // The same idle goes on: polls never put it again.
    for (const seconds of [5, 10, 15]) should(await poll(w, t0, seconds)).eql({ asked: false, over: null });
    should(w.sent).have.length(1);
    // A turn ran and a new idle began after the refusal: one more try.
    w.wake = 'delivered';
    goto(w, t0, 20);
    w.service.turnBegan('h');
    goto(w, t0, 22);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 23);
    should(await poll(w, t0, 30)).eql({ asked: true, over: null });
    should(w.sent).have.length(2);
    should(await poll(w, t0, 36)).eql({ asked: true, over: null });
    should(w.sent).have.length(2);
  });

  it('should leave a harness that cannot say what runs in the background alone, and one that says none through', async () => {
    const unsaid = world();
    unsaid.harnessSays = 'unknown';
    unsaid.service.turnEnded('h', 'none');
    await none(unsaid);
    const said = world();
    said.harnessSays = 'none';
    said.service.turnEnded('h');
    should(await said.service.waited('h', 20)).eql({ asked: true, over: null });
  });

  it('should say a question is out only when Mailbox is there to take it', async () => {
    const w = world();
    w.wake = 'unavailable';
    w.service.turnEnded('h', 'none');
    should(await w.service.waited('h', 20)).eql({ asked: false, over: null });
    should(w.stored).not.equal(undefined);
  });

  it('should answer nothing for a ferret it does not know, or a caller that may not touch it', async () => {
    const w = world();
    w.known = false;
    should(await w.service.waited('h', 20)).equal(undefined);
    w.known = true;
    w.mayTouch = false;
    should(await w.service.waited('h', 20, 'stranger')).equal(undefined);
    should(await w.service.waited('h', 20, 'h')).not.equal(undefined);
    w.mayTouch = true;
    should(await w.service.waited('h', 20, 'lead')).not.equal(undefined);
  });
});

describe('what is read, and when', () => {
  it('should read the pane, the helpers and the harness only when the rule would ask or say over', async () => {
    const w = world();
    const t0 = w.nowMs;
    // No end seen yet, a message queued, and a claim with no answer yet: none of those can come to a question or a word.
    await w.service.waited('h', 20);
    should(w.reads.screen + w.reads.helpers + w.reads.background).equal(0);
    w.pending = 'some';
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 1);
    should(w.reads.screen + w.reads.helpers + w.reads.background).equal(0);
    w.pending = 'none';
    await poll(w, t0, 2);
    should([w.reads.screen, w.reads.helpers, w.reads.background]).eql([1, 1, 1]);
    // The question is out and no end came since: every poll reads Mailbox and nothing else (the first poll, with no end
    // reported, read nothing at all).
    for (const seconds of [7, 12, 17]) await poll(w, t0, seconds);
    should([w.reads.screen, w.reads.helpers, w.reads.background]).eql([1, 1, 1]);
    should(w.reads.pending).equal(5);
  });

  it('should keep an answer of "something runs" for 30 s unless an end or a begin came, and an answer of none never', async () => {
    const w = world();
    const t0 = w.nowMs;
    w.harnessSays = 'some';
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    await poll(w, t0, 10);
    await poll(w, t0, 29);
    should(w.reads.background).equal(1);
    await poll(w, t0, 31);
    should(w.reads.background).equal(2);
    // A turn end drops it.
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 32);
    should(w.reads.background).equal(3);
    // A begin drops it too (the harness reported a prompt submitted).
    goto(w, t0, 33);
    w.service.turnBegan('h');
    goto(w, t0, 33.5);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 34);
    should(w.reads.background).equal(4);
    // Once it is read again it says none, and the question goes out.
    w.harnessSays = 'none';
    await poll(w, t0, 70);
    should(w.reads.background).equal(5);
    should(w.sent).have.length(1);
    // "None" is never kept: a question that cannot be written down is looked at again each poll.
    const again = world();
    again.writable = false;
    again.service.turnEnded('h', 'none');
    await poll(again, again.nowMs, 0);
    await poll(again, again.nowMs, 1);
    should(again.reads.background).equal(2);
  });
});

describe('one question for each piece of new work', () => {
  /** The lead's work message typed into the helper at `seconds`. */
  const work = (w: World, t0: number, seconds: number): void => {
    w.handedAt = at(t0, seconds);
    w.workAt = at(t0, seconds);
  };

  it('should take the word away when something is typed after the end, before that turn ends', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    goto(w, t0, 1);
    w.service.turnBegan('h');
    goto(w, t0, 3);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 3.5);
    should((await poll(w, t0, 10))?.over).not.equal(null);
    // The lead sends something; at once (before any begin is reported or the registry says working) the word is gone.
    work(w, t0, 10.2);
    should(await poll(w, t0, 10.3)).eql({ asked: false, over: null });
    should(await poll(w, t0, 20)).eql({ asked: false, over: null });
    should(w.sent).have.length(1);
  });

  it('should ask one new question when the new work’s turn ends, and not before', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    goto(w, t0, 1);
    w.service.turnBegan('h');
    goto(w, t0, 3);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 3.5);
    should((await poll(w, t0, 10))?.over).not.equal(null);
    // New work arrives, the helper works on it and ends.
    work(w, t0, 11);
    registry(w, t0, 'working', 11.5);
    goto(w, t0, 11.5);
    w.service.turnBegan('h');
    should(await poll(w, t0, 12)).eql({ asked: true, over: null });
    goto(w, t0, 20);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 20.5);
    should(await poll(w, t0, 21)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
    should(await poll(w, t0, 26)).eql({ asked: true, over: null });
    should(w.sent).have.length(2);
    should(w.sent[1]?.key).not.equal(w.sent[0]?.key);
    should(await poll(w, t0, 31)).eql({ asked: true, over: null });
    should(w.sent).have.length(2);
  });

  it('should be over after five ends after the question, with one question in all', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    for (const seconds of [1, 2, 3, 4, 5]) {
      goto(w, t0, seconds);
      w.service.turnEnded('h', 'none');
    }
    registry(w, t0, 'idle', 5.5);
    should((await poll(w, t0, 11))?.over).eql({ since: at(t0, 5), lastWords: 'All done, tests green.' });
    should(w.sent).have.length(1);
  });

  it('should ask again when the answer’s end said something runs in the background and a later end came', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    goto(w, t0, 2);
    w.service.turnEnded('h', 'some');
    registry(w, t0, 'idle', 2.5);
    should(await poll(w, t0, 10)).eql({ asked: true, over: null });
    goto(w, t0, 20);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 20.5);
    should(await poll(w, t0, 26)).eql({ asked: true, over: null });
    should(w.sent).have.length(2);
  });

  it('should leave the Warden’s own question out of the new work, and still take the word away while it is being typed', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    goto(w, t0, 2);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 2.5);
    // The Warden's question was typed after the end: not work (no new question later), but the registry still says idle and the
    // word waits for the turn it starts.
    w.handedAt = at(t0, 8);
    should(await poll(w, t0, 10)).eql({ asked: true, over: null });
    goto(w, t0, 14);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 14.5);
    should((await poll(w, t0, 20))?.over).eql({ since: at(t0, 14), lastWords: 'All done, tests green.' });
    should(w.sent).have.length(1);
  });

  it('should say nothing after a restart: no end is known, so nothing is asked and no word comes, at each step', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    goto(w, t0, 2);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 2.5);
    should((await poll(w, t0, 10))?.over).not.equal(null);
    w.restart();
    should(await poll(w, t0, 11)).eql({ asked: true, over: null });
    // New work after the restart is a new question once its turn ends.
    work(w, t0, 12);
    goto(w, t0, 15);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 15.5);
    should(await poll(w, t0, 21)).eql({ asked: true, over: null });
    should(w.sent).have.length(2);
  });
});

describe('after the question was answered', () => {
  it('should say nothing while the helper declares a wait, and be over once it does not', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    goto(w, t0, 1);
    w.service.turnBegan('h');
    goto(w, t0, 3);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 3.5);
    // `signal waiting`: nothing is over, nothing is asked.
    w.declared = true;
    should(await poll(w, t0, 10)).eql({ asked: true, over: null });
    w.declared = false;
    should((await poll(w, t0, 15))?.over).not.equal(null);
    // A later turn that nobody asked for (no new work typed) is no new question: it is the same word, later.
    goto(w, t0, 16);
    w.service.turnBegan('h');
    goto(w, t0, 18);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 18.5);
    should((await poll(w, t0, 25))?.over?.since).equal(at(t0, 18));
    should(w.sent).have.length(1);
  });

  it('should be over at once, unasked, when a helper waits for nothing it can name, and stay so until the lead writes', async () => {
    const w = world();
    const t0 = w.nowMs;
    w.openWait = true;
    w.lastWords = 'I need the colour of the gate.';
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 0);
    // Not before it has been idle five seconds, as for every other word.
    should(await poll(w, t0, 4)).eql({ asked: false, over: null });
    const told = { asked: false, over: { since: at(t0, 0), lastWords: w.lastWords } };
    should(await poll(w, t0, 5)).eql(told);
    should(await poll(w, t0, 8)).eql(told);
    w.handedAt = at(t0, 9);
    w.workAt = at(t0, 9);
    should((await poll(w, t0, 10))?.over).equal(null);
    should(w.sent).have.length(0);
  });

  it('should be over when the answer to our question is such a wait', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    should((await poll(w, t0, 0))?.asked).equal(true);
    // Declared before its turn ended: our question is still being answered.
    w.openWait = true;
    should(await poll(w, t0, 1)).eql({ asked: true, over: null });
    goto(w, t0, 3);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 3.5);
    should((await poll(w, t0, 10))?.over?.since).equal(at(t0, 3));
    should(w.sent).have.length(1);
  });

  it('should say nothing about a helper that said done: it is stopped, not idle', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    w.service.turnBegan('h');
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    w.record = { ...w.record, state: 'stopped' };
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
  });
});

describe('what a poll asks of Mailbox, and the Warden after a very short answer turn', () => {
  it('should read Mailbox only when an end was reported and no later turn began since', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    // No end seen (a restart, a launch without hooks): nothing is asked of Mailbox, however often it is polled.
    for (let i = 0; i < 5; i += 1) await poll(w, t0, i);
    should(w.reads.pending).equal(0);
    w.service.turnEnded('h', 'none');
    w.service.turnBegan('h');
    goto(w, t0, 6);
    w.service.turnBegan('h');
    await poll(w, t0, 7);
    should(w.reads.pending).equal(0);
    // The turn ended after that begin: now it may be over, so Mailbox is read.
    goto(w, t0, 8);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 9);
    should(w.reads.pending).equal(1);
  });

  it('should let the Warden claim after an answer turn shorter than two looks: an end came, the registry never moved', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    // The helper answered at once; the registry's stateAt stayed at -30.
    goto(w, t0, 3);
    w.service.turnEnded('h', 'none');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
  });

  it('should ask one question for the work however often the proof fails and the helper answers, in ten minutes of polls', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    // Mailbox types it and never proves it: a receipt `delivered` at the typing, on every poll.
    w.wake = 'delivered';
    w.wakeAt = at(t0, 0.2);
    const answers: unknown[] = [];
    for (let seconds = 0; seconds <= 600; seconds += 5) {
      if (seconds === 100 || seconds === 300 || seconds === 500) {
        registry(w, t0, 'working', seconds - 2);
        w.service.turnBegan('h');
        goto(w, t0, seconds - 1);
        w.service.turnEnded('h', 'none');
        registry(w, t0, 'idle', seconds - 1);
      }
      answers.push(await poll(w, t0, seconds));
    }
    should(w.sent).have.length(1);
    should(answers.every(answer => (answer as { asked: boolean }).asked)).equal(true);
    should((answers.at(-1) as { over: unknown }).over).not.equal(null);
  });
});

describe('a stored question that cannot be read, or is damaged', () => {
  it('should ask nothing and say nothing is over while it cannot be read, however often it is polled, and say so once', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    w.readMode = 'unreadable';
    for (let i = 0; i < 10; i += 1) should(await poll(w, t0, i)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
    should(w.warned).have.length(1);
    // The Warden may not claim what cannot be read either.
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('unknown');
    should(w.warned).have.length(1);
    // It reads again: one question, once; and a later outage is said again.
    w.readMode = 'ok';
    should(await poll(w, t0, 11)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
    w.readMode = 'unreadable';
    await poll(w, t0, 12);
    should(w.warned).have.length(2);
  });

  it('should forget that it said so when the ferret is stopped, so a ferret started again is told of once more', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.readMode = 'unreadable';
    await poll(w, t0, 0);
    w.record = { ...w.record, state: 'stopped' };
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 1);
    await poll(w, t0, 2);
    should(w.warned).have.length(2);
  });

  it('should write a damaged file anew as refused: no question in this idle, one in the next, and the Warden the same', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    w.readMode = 'damaged';
    for (let i = 0; i < 10; i += 1) should(await poll(w, t0, i)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
    should(w.warned).have.length(1);
    should(w.stored?.over?.refusedAt).not.equal(undefined);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    // The next idle: one question.
    registry(w, t0, 'working', 11);
    registry(w, t0, 'idle', 12);
    w.service.turnEnded('h', 'none');
    should(await poll(w, t0, 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
    should(w.warned).have.length(1);
  });

  it('should let the Warden claim in the idle after a damaged file was written anew, and hold it in the same idle', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.readMode = 'damaged';
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    registry(w, t0, 'working', 2);
    registry(w, t0, 'idle', 5);
    goto(w, t0, 10);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
  });

  it('should treat a damaged file that cannot be written anew as unreadable', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    w.readMode = 'damaged';
    w.writable = false;
    for (let i = 0; i < 3; i += 1) should(await poll(w, t0, i)).eql({ asked: false, over: null });
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('unknown');
    should(w.sent).have.length(0);
    should(w.warned).have.length(1);
  });
});

describe('the one question of a piece of work, claimed by the judge or the Warden', () => {
  it('should give it to the first asker only, within one idle, and let the Warden take its own claim again', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    // Its question may not have gone out (the gate, a refusal): its own claim is its to take again, tick after tick.
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    // The Warden has this idle: the judge stays quiet.
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(0);
  });

  it('should keep the Warden quiet in the idle the judge asked in', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
  });

  it('should let the Warden claim again once an idle began after the judge’s question, with no report and after a restart', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    // The question was delivered at 0; the helper worked on it and went idle again at 4. No end was reported to anybody.
    registry(w, t0, 'working', 1);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    registry(w, t0, 'idle', 4);
    goto(w, t0, 300);
    w.restart();
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    // And the same idle goes on: its own claim is its to take again.
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
  });

  it('should let the Warden claim after a refusal only in a later idle, and after a launch without hooks the same', async () => {
    const w = world({ harness: 'codex' });
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.harnessSays = 'none';
    w.service.turnEnded('h');
    w.wake = 'refused';
    await poll(w, t0, 0);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    registry(w, t0, 'working', 1);
    registry(w, t0, 'idle', 5);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
  });

  it('should free the judge’s claim at a new launch', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    w.record = { ...w.record, launchCount: 2 };
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
  });

  it('should hold a judge’s question whose delivery nobody saw only in its own idle, never for the whole launch', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.wake = 'not-yet';
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    // The wait was closed while the question was still queued: neither a delivery nor a refusal was ever written.
    should(w.stored?.over?.deliveredAt).equal(undefined);
    should(w.stored?.over?.refusedAt).equal(undefined);
    registry(w, t0, 'working', 1);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    registry(w, t0, 'idle', 4);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
  });

  it('should write the Warden’s part only: the judge’s question is kept, so the same work is asked once', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    const judges = w.stored?.over;
    should(judges).not.equal(undefined);
    registry(w, t0, 'working', 1);
    registry(w, t0, 'idle', 4);
    goto(w, t0, 5);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    should(w.stored?.over).eql(judges);
    should(w.stored?.warden).not.equal(undefined);
    // The Warden asked "Are you done?" and the helper ended that turn without done: the judge's one question stands, over again.
    goto(w, t0, 8);
    w.service.turnBegan('h');
    registry(w, t0, 'working', 8);
    goto(w, t0, 20);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 22);
    should(await poll(w, t0, 30)).eql({
      asked: true,
      over: { since: at(t0, 20), lastWords: 'All done, tests green.' },
    });
    should(w.sent).have.length(1);
  });

  it('should hold a new judge question back in the Warden’s idle, and ask in the next', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    w.service.turnEnded('h', 'none');
    // The Warden's idle is still the present one: a new question is held back.
    should(await poll(w, t0, 0)).eql({ asked: true, over: null });
    should(w.sent).have.length(0);
    registry(w, t0, 'working', 1);
    registry(w, t0, 'idle', 4);
    goto(w, t0, 5);
    w.service.turnEnded('h', 'none');
    should(await poll(w, t0, 10)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
    should(w.stored?.warden).not.equal(undefined);
  });

  it('should keep nothing of a ferret that was stopped or is gone, swept at the next turn end', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    // Stopped: its end is forgotten at the next report, so a ferret started again is judged from nothing.
    w.record = { ...w.record, state: 'stopped' };
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', -20);
    should(await poll(w, t0, 0)).eql({ asked: false, over: null });
    // Gone from the registry: the same.
    w.service.turnEnded('h', 'none');
    w.known = false;
    w.service.turnEnded('h', 'none');
    w.known = true;
    should(await poll(w, t0, 1)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
  });

  it('should not claim for a ferret it does not know, or when the claim cannot be written', async () => {
    const w = world();
    w.writable = false;
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('unknown');
    w.known = false;
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('unknown');
  });

  it('should read a ferret with no launch count as launch 0', async () => {
    const w = world({ launchCount: undefined });
    w.service.turnEnded('h', 'none');
    w.service.turnBegan('h');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    should(w.stored?.launch).equal(0);
    // Only the Warden claims for itself; the judge claims its own inside.
    should(await w.service.claimTurnQuestion('h', 'over')).equal('unknown');
  });

  it('should ignore a turn report for a ferret it does not know', () => {
    const w = world();
    w.known = false;
    w.service.turnEnded('h', 'none');
    w.service.turnBegan('h');
  });
});

/**
 * The events of real life, in their real order and spacing, through the real judge, ledger and stored claim on a fake clock:
 * the Stop report comes at once, the registry says idle only seconds later, polls are seconds apart, Mailbox delivers between
 * two polls, and the helper's answer can be over before the next poll sees that it was delivered.
 */
describe('the turn of a helper as it really goes', () => {
  it('should ask at the first poll after the registry has said idle for five seconds, though polls came while it still said working', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'working', -60);
    goto(w, t0, 0);
    w.service.turnEnded('h', 'none');
    for (const seconds of [0.5, 1.5, 3.5]) should(await poll(w, t0, seconds)).eql({ asked: false, over: null });
    registry(w, t0, 'idle', 4);
    should(await poll(w, t0, 4)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
    should(await poll(w, t0, 9)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
  });

  it('should say over when the helper answered before the poll that learns the question was delivered', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    // The first poll hands the question over; Mailbox queues it behind the pane.
    w.wake = 'not-yet';
    await poll(w, t0, 0);
    // Delivered 0.4 s later; the helper works and ends 3 s after that; no poll came meanwhile.
    w.wake = 'delivered';
    w.wakeAt = at(t0, 0.4);
    goto(w, t0, 0.5);
    registry(w, t0, 'working', 0.5);
    w.service.turnBegan('h');
    goto(w, t0, 3.4);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 5);
    // The poll that first sees "delivered" comes after the end: the stored instant is the delivery's, not this poll's.
    should(await poll(w, t0, 5)).eql({ asked: true, over: null });
    should(w.stored?.over?.deliveredAt).equal(at(t0, 0.4));
    should((await poll(w, t0, 10))?.over).eql({ since: at(t0, 3.4), lastWords: 'All done, tests green.' });
  });

  it('should count no end for a question first learned delivered, at a later look, with no instant from Mailbox', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    w.wake = 'not-yet';
    await poll(w, t0, 0);
    // Delivered between two looks and Mailbox names no instant: nothing stands for it, so nothing is ever over (the wait goes on).
    w.wake = 'delivered';
    w.wakeAt = undefined;
    registry(w, t0, 'working', 0.5);
    w.service.turnBegan('h');
    goto(w, t0, 3);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'idle', 4);
    for (const seconds of [5, 10, 20]) should((await poll(w, t0, seconds))?.over).equal(null);
    should(w.stored?.over?.deliveredAt).equal(undefined);
    // Delivered at the first hand-over with no instant: the hand-over stands for it.
    const q = world();
    const u0 = q.nowMs;
    registry(q, u0, 'idle', -30);
    q.service.turnEnded('h', 'none');
    await poll(q, u0, 0);
    should(q.stored?.over?.deliveredAt).equal(q.stored?.over?.at);
  });

  it('should do both for a helper that sends no background word and no begin report (Codex)', async () => {
    const w = world();
    w.harnessSays = 'none';
    const t0 = w.nowMs;
    registry(w, t0, 'working', -60);
    w.service.turnEnded('h');
    for (const seconds of [0.5, 1.5, 3.5]) should(await poll(w, t0, seconds)).eql({ asked: false, over: null });
    registry(w, t0, 'idle', 4);
    w.wake = 'not-yet';
    should(await poll(w, t0, 9)).eql({ asked: true, over: null });
    w.wake = 'delivered';
    w.wakeAt = at(t0, 9.4);
    registry(w, t0, 'working', 9.5);
    goto(w, t0, 12.4);
    w.service.turnEnded('h');
    registry(w, t0, 'idle', 13);
    await poll(w, t0, 14);
    should((await poll(w, t0, 19))?.over).eql({ since: at(t0, 12.4), lastWords: 'All done, tests green.' });
  });

  it('should not ask a helper whose turn somebody interrupted: it went idle with no end reported (Codex, then a restart)', async () => {
    const w = world();
    w.harnessSays = 'none';
    const t0 = w.nowMs;
    // A turn ended and was reported; the next began (registry working since 20 s) and was stopped by a person: idle, no report.
    registry(w, t0, 'idle', -100);
    goto(w, t0, -90);
    w.service.turnEnded('h');
    registry(w, t0, 'working', 20);
    should(await poll(w, t0, 30)).eql({ asked: false, over: null });
    registry(w, t0, 'idle', 31);
    for (const seconds of [32, 37, 60]) should(await poll(w, t0, seconds)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
    // After a restart the ledger holds no end at all: nothing is asked either.
    w.restart();
    should(await poll(w, t0, 90)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
  });

  it('should not ask and not say over for a working helper whose end report came after the next turn’s begin report', async () => {
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'working', -1);
    // The begin of the next turn and the end of the one before arrive 0.08 s apart, the wrong way round.
    goto(w, t0, 0);
    w.service.turnBegan('h');
    goto(w, t0, 0.08);
    w.service.turnEnded('h', 'none');
    for (const seconds of [1, 6, 12]) should(await poll(w, t0, seconds)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
    // The same with a question already delivered: its answer's end arrives after the begin of the next turn.
    const q = world();
    const u0 = q.nowMs;
    registry(q, u0, 'idle', -30);
    q.service.turnEnded('h', 'none');
    await poll(q, u0, 0);
    registry(q, u0, 'working', 1);
    goto(q, u0, 2);
    q.service.turnBegan('h');
    goto(q, u0, 2.08);
    q.service.turnEnded('h', 'none');
    for (const seconds of [3, 8, 14]) should((await poll(q, u0, seconds))?.over).equal(null);
  });

  it('should say over for a short answer turn whose registry stamps came late, and ask a short FIRST turn the same way', async () => {
    // Typed at 0, end reported at 1.9, `working` stamped at 2.1 (late), idle stamped at 4, polls every 5 s.
    const w = world();
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    w.service.turnEnded('h', 'none');
    await poll(w, t0, 0);
    goto(w, t0, 1.9);
    w.service.turnEnded('h', 'none');
    registry(w, t0, 'working', 2.1);
    should(await poll(w, t0, 2.2)).eql({ asked: true, over: null });
    registry(w, t0, 'idle', 4);
    should(await poll(w, t0, 5)).eql({ asked: true, over: null });
    should((await poll(w, t0, 10))?.over).eql({ since: at(t0, 1.9), lastWords: 'All done, tests green.' });
    // The same turn as the FIRST one: nothing asked before, so it is asked.
    const f = world();
    const u0 = f.nowMs;
    registry(f, u0, 'working', -60);
    f.handedAt = at(u0, -59);
    f.workAt = at(u0, -59);
    goto(f, u0, 1.9);
    f.service.turnEnded('h', 'none');
    registry(f, u0, 'working', 2.1);
    should(await poll(f, u0, 2.2)).eql({ asked: false, over: null });
    registry(f, u0, 'idle', 4);
    should(await poll(f, u0, 5)).eql({ asked: false, over: null });
    should(await poll(f, u0, 10)).eql({ asked: true, over: null });
    should(f.sent).have.length(1);
  });

  it('should not ask a Codex helper whose next turn began more than 3 s after the end and was interrupted', async () => {
    const w = world({ harness: 'codex' });
    w.harnessSays = 'none';
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    goto(w, t0, 0);
    w.service.turnEnded('h');
    registry(w, t0, 'working', 6);
    should(await poll(w, t0, 7)).eql({ asked: false, over: null });
    registry(w, t0, 'idle', 9);
    for (const seconds of [15, 20, 25]) should(await poll(w, t0, seconds)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
  });

  it('should never ask or say over while a message typed 0.05 s after a Codex end runs its new turn, then ask once when that turn ends', async () => {
    const w = world({ harness: 'codex' });
    w.harnessSays = 'none';
    const t0 = w.nowMs;
    // The turn is working; the lead types at 0.05, the old turn's report arrives at 0.1, the new turn runs until 20.
    registry(w, t0, 'working', -5);
    w.handedAt = at(t0, 0.05);
    w.workAt = at(t0, 0.05);
    goto(w, t0, 0.1);
    w.service.turnEnded('h');
    for (let seconds = 1; seconds <= 20; seconds += 1)
      should(await poll(w, t0, seconds)).eql({ asked: false, over: null });
    goto(w, t0, 20);
    w.service.turnEnded('h');
    registry(w, t0, 'idle', 20.5);
    should(await poll(w, t0, 21)).eql({ asked: false, over: null });
    should(w.sent).have.length(0);
    should(await poll(w, t0, 26)).eql({ asked: true, over: null });
    should(await poll(w, t0, 27)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
  });

  it('should take the word away at once for a Codex helper when the lead sends, with no begin report and the registry still idle', async () => {
    const w = world({ harness: 'codex' });
    w.harnessSays = 'none';
    const t0 = w.nowMs;
    registry(w, t0, 'idle', -30);
    goto(w, t0, 0);
    w.service.turnEnded('h');
    await poll(w, t0, 0);
    goto(w, t0, 4);
    w.service.turnEnded('h');
    registry(w, t0, 'idle', 4.5);
    should((await poll(w, t0, 10))?.over).not.equal(null);
    // `fy send`: typed at 10.5, and a poll at once says nothing is over.
    w.handedAt = at(t0, 10.5);
    w.workAt = at(t0, 10.5);
    should((await poll(w, t0, 10.6))?.over).equal(null);
    should(w.sent).have.length(1);
  });
});
