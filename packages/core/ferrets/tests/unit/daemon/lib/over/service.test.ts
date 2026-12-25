import { describe, it } from 'bun:test';
import should from 'should';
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
    screen: 'clear' as ScreenFact,
    pending: 'none' as Tri,
    helpers: 'none' as Tri,
    wake: 'delivered' as WakeOutcome,
    writable: true,
    lastWords: 'All done, tests green.' as string | undefined,
    /** What the harness answers when it does not just repeat the turn end's word (a harness with its own source). */
    harnessSays: undefined as BackgroundFact | undefined,
    mayTouch: true,
    stored: undefined as OverAsked | undefined,
    sent: [] as { key: string; text: string }[],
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
    declared: () => w.declared,
    screen: async () => w.screen,
    pending: async () => w.pending,
    helpers: () => w.helpers,
    readAsked: async () => w.stored,
    writeAsked: async (_ferret, asked) => {
      if (!w.writable) return false;
      w.stored = asked;
      return true;
    },
    wake: async (_ferret, key, text) => {
      w.sent.push({ key, text });
      return w.wake;
    },
    background: async (_ferret, report) => w.harnessSays ?? report ?? 'unknown',
    lastWords: async () => w.lastWords,
    serial: async (ferret, work) => await serial.run(ferret, work),
    mayTouch: () => w.mayTouch,
  };
  w.service = new OverService(ports);
  /** A daemon that restarted: the stored claim stays, everything in memory is gone. */
  const restart = (): OverService => (w.service = new OverService(ports));
  return Object.assign(w, { restart, ports });
}

const QUESTION = 'Your turn is over and nothing of yours is running.';

describe('asking a helper whether its turn is over', () => {
  it('should ask once when a wait begins on a helper that has long been idle, and never again for that turn', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
    should(w.sent[0]?.text).startWith(QUESTION);
    should(w.sent[0]?.text).containEql('`fy signal done "<result>"`');
    for (let poll = 0; poll < 3; poll += 1) {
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

  it('should leave out the last words when the screen shows none', async () => {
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
    should(w.stored?.deliveredAt).equal(undefined);
    // The end that was on its way arrives; then the delivery is seen.
    w.advance(100);
    w.service.turnEnded('h', 'none');
    w.wake = 'delivered';
    w.advance(100);
    await w.service.waited('h', 20);
    should(w.stored?.deliveredAt).not.equal(undefined);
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
  const none = async (w: ReturnType<typeof world>): Promise<void> => {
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

  it('should say no question is out when Mailbox refused it, never put it again, and never say over', async () => {
    const w = world();
    w.wake = 'refused';
    w.service.turnEnded('h', 'none');
    should(await w.service.waited('h', 20)).eql({ asked: false, over: null });
    should(w.stored?.refusedAt).not.equal(undefined);
    w.wake = 'delivered';
    for (let turn = 0; turn < 3; turn += 1) {
      w.advance(6_000);
      w.service.turnBegan('h');
      w.advance(1_000);
      w.service.turnEnded('h', 'none');
      w.idleFor(10_000);
      should(await w.service.waited('h', 20)).eql({ asked: false, over: null });
    }
    should(w.sent).have.length(1);
  });

  it('should take the word away when the lead sends something, before that turn ends', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    w.advance(1_000);
    w.service.turnBegan('h');
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    w.idleFor(10_000);
    should((await w.service.waited('h', 20))?.over).not.equal(null);
    w.advance(1_000);
    w.service.turnBegan('h');
    w.idleFor(10_000);
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
  });

  it('should count no end of a turn before the question was delivered, then say over at the first one after it', async () => {
    const w = world();
    w.wake = 'not-yet';
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    // The old turn's late report arrives between the claim and the delivery.
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    w.idleFor(10_000);
    w.wake = 'delivered';
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    w.advance(2_000);
    w.service.turnBegan('h');
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    w.idleFor(10_000);
    should((await w.service.waited('h', 20))?.over).not.equal(null);
  });

  it('should ask for its own after the Warden’s question got its one turn', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(0);
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    w.idleFor(10_000);
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(1);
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

describe('after the question was answered', () => {
  it('should go on, and ask again only after the next turn ends, when the helper declares a wait', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    w.service.turnBegan('h');
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    // `signal waiting`: nothing is over, nothing is asked.
    w.declared = true;
    w.idleFor(10_000);
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    // A later turn ends: the word is gone and one new question is allowed.
    w.declared = false;
    w.advance(1_000);
    w.service.turnBegan('h');
    w.advance(1_000);
    w.service.turnEnded('h', 'none');
    w.idleFor(10_000);
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(2);
    should(w.sent[1]?.key).not.equal(w.sent[0]?.key);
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

describe('the one question of a turn, claimed by the judge or the Warden', () => {
  it('should give it to the first asker only', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    // The Warden has this turn: the judge stays quiet.
    should(await w.service.waited('h', 20)).eql({ asked: true, over: null });
    should(w.sent).have.length(0);
  });

  it('should keep the Warden quiet when the judge asked first', async () => {
    const w = world();
    w.service.turnEnded('h', 'none');
    await w.service.waited('h', 20);
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
  });

  it('should free the turn again once two turns of the launch have ended after the claim, or at a new launch', async () => {
    const w = world();
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    w.advance(1_000);
    w.service.turnEnded('h');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('held');
    w.advance(1_000);
    w.service.turnEnded('h');
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
    w.record = { ...w.record, launchCount: 2 };
    should(await w.service.claimTurnQuestion('h', 'warden')).equal('taken');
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
    should(await w.service.claimTurnQuestion('h', 'over')).equal('taken');
    should(w.stored?.launch).equal(0);
  });

  it('should ignore a turn report for a ferret it does not know', () => {
    const w = world();
    w.known = false;
    w.service.turnEnded('h', 'none');
    w.service.turnBegan('h');
  });
});
