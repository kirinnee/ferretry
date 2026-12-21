import { describe, it } from 'bun:test';
import should from 'should';
import type { LeadRequest } from '../../daemon/lib/index.ts';
import { STOP_CHECK_GRACE_MS, STOP_CHECK_SURVIVOR_REASON, WardenStopCheck } from '../../daemon/lib/index.ts';

const START = Date.parse('2026-12-21T12:00:00.000Z');

type Outcome = 'gone' | 'unknown' | 'moved' | 'declined' | 'stopped' | 'survived';

/**
 * A stop that FINISHED (the registry says `ended`) whose pane may still be alive, over a fake Ferrets that judges the pane
 * the way the real `endSurvivor` does: the ferret first, then whether the pane is alive, then the caller's own `confirm`, and
 * the runner's last look (`beforeKill`) right before it ends anything.
 */
function subject(options: { readonly pane?: 'alive' | 'gone' | 'unreadable' | 'stubborn' } = {}) {
  const world = {
    now: START,
    allowed: true,
    look: 'ended' as 'ended' | 'live' | 'unknown',
    pane: options.pane ?? 'alive',
    relaunchedAt: undefined as number | undefined,
    hold: undefined as string | undefined,
    holdFails: false,
    /** What the LAST look (the ferret's own pane) answers, the order the reads were made in, and a hook while it is read. */
    paneHold: undefined as string | undefined,
    paneFails: false,
    reads: [] as string[],
    onPane: undefined as (() => void) | undefined,
    ferretsFails: false,
    leadFails: false,
    answers: undefined as Outcome | undefined,
    asked: [] as { ferret: string; launch: string; reason: string }[],
    holdsRead: [] as { ferret: string; stopped: boolean; launch: string }[],
    /** Runs while the permission is read (the call number, from 1): the world moves on during the awaits. */
    onAllowed: undefined as ((call: number) => void) | undefined,
    /** Runs while the hold is read. */
    onHold: undefined as (() => void) | undefined,
    /** The live path's stop is still running at the grace tick and SETTLES before the queued retry: Ferrets answers without `confirm`. */
    settlesInStop: false,
    allowedCalls: 0,
    confirmed: [] as boolean[],
    told: [] as LeadRequest[],
    journal: [] as string[],
    secondStops: 0,
    /** Runs inside Ferrets' queue once the pane is proved alive, before `confirm` is asked. */
    inQueue: undefined as (() => void) | undefined,
  };
  const check: WardenStopCheck = new WardenStopCheck({
    allowed: async () => {
      world.allowedCalls += 1;
      world.onAllowed?.(world.allowedCalls);
      return world.allowed;
    },
    look: async () => world.look,
    launchedSince: (_ferret, ms) => (world.relaunchedAt ?? Number.NEGATIVE_INFINITY) > ms,
    held: async (ferret, stopped, launch) => {
      world.holdsRead.push({ ferret, stopped, launch });
      world.reads.push('held');
      world.onHold?.();
      if (world.holdFails) throw new Error('unreadable');
      return world.hold;
    },
    paneHeld: async () => {
      world.reads.push('pane');
      world.onPane?.();
      if (world.paneFails) throw new Error('unreadable');
      return world.paneHold;
    },
    paneAlive: async () => false,
    endSurvivor: async (ferret, launch, reason, confirm, beforeKill) => {
      world.asked.push({ ferret, launch, reason });
      if (world.ferretsFails) throw new Error('the runner cannot say');
      if (world.answers !== undefined) return world.answers;
      if (world.pane === 'gone') return 'gone';
      if (world.pane === 'unreadable') return 'unknown';
      world.inQueue?.();
      const yes = await confirm();
      if (!yes) {
        world.confirmed.push(false);
        return 'declined';
      }
      // The runner's own proof and preparation come here; its last look is the very last thing before it kills.
      const cleared = await beforeKill();
      world.confirmed.push(cleared);
      if (!cleared) return 'declined';
      world.secondStops += 1;
      // Ferrets announces `ferret.stop_intent` for a stop; the survivor stop says none, so nothing is watched again.
      return world.pane === 'stubborn' ? 'survived' : 'stopped';
    },
    stopIf: async () => {
      if (!world.settlesInStop) throw new Error('a finished stop is never stopped again through the live-ferret path');
      world.look = 'ended';
      return 'stopped';
    },
    lead: async request => {
      if (world.leadFails) throw new Error('mailbox down');
      world.told.push(request);
      return 'lead';
    },
    journal: { record: type => world.journal.push(type) },
    nowMs: () => world.now,
  });
  const pass = (ms: number) => {
    world.now += ms;
  };
  return { world, check, pass };
}

describe('the stop check after a stop that only looks finished', () => {
  it('should end a pane that is still alive once, naming the launch it was of', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a', 'stop', 'pane-7');

    // Act
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    // Assert
    should(world.asked).deepEqual([{ ferret: 'a', launch: 'pane-7', reason: STOP_CHECK_SURVIVOR_REASON }]);
    should(world.secondStops).equal(1);
    should(world.holdsRead).deepEqual([{ ferret: 'a', stopped: true, launch: 'pane-7' }]);
    should(world.journal).containEql('fleet.warden_stop_check_survivor_ended');
    should(world.told).deepEqual([]);
  });

  it('should say nothing at all when the pane is gone, which is the usual case', async () => {
    const { world, check, pass } = subject({ pane: 'gone' });
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.asked).have.length(1);
    should(world.holdsRead).deepEqual([]);
    should(world.journal).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should not ask before the grace has run out', async () => {
    const { world, check, pass } = subject();
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS - 1);
    await check.check();
    should(world.asked).deepEqual([]);
    should(check.watching).equal(1);
  });

  it('should tell the lead once when the pane will not end, and never try a third time', async () => {
    const { world, check, pass } = subject({ pane: 'stubborn' });
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();
    // The survivor stop is not itself watched: a later tick finds nothing owed.
    pass(STOP_CHECK_GRACE_MS * 3);
    await check.check();

    should(world.secondStops).equal(1);
    should(world.journal).containEql('fleet.warden_stop_check_unfinished');
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'its pane was still alive after the Warden ended it' },
    });
  });

  it('should leave a pane a person holds, and tell the lead once', async () => {
    const { world, check, pass } = subject();
    world.hold = 'someone has a terminal of it open';
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.journal).containEql('fleet.warden_stop_check_held');
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'someone has a terminal of it open' },
    });
  });

  it('should leave a pane whose hold could not be checked, saying so', async () => {
    const { world, check, pass } = subject();
    world.holdFails = true;
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'whether a person holds it could not be checked' },
    });
  });

  it('should do nothing while the Warden is off or may not stop alone', async () => {
    const { world, check, pass } = subject();
    world.allowed = false;
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();
    should(world.asked).deepEqual([]);
  });

  it('should do nothing when the ferret launched again after its stop', async () => {
    const { world, check, pass } = subject();
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    world.relaunchedAt = world.now;
    await check.check();
    should(world.asked).deepEqual([]);
  });

  it('should journal a failed check, and tell nobody, when the pane is not alive but its absence cannot be proved', async () => {
    const { world, check, pass } = subject({ pane: 'unreadable' });
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.journal).deepEqual(['fleet.warden_stop_check_failed']);
    should(world.secondStops).equal(0);
    should(world.told).deepEqual([]);
    // Nothing was ended, so the launch is not spent: a later stop of it is watched again.
    check.stopping('a', 'stop', 'pane-7');
    should(check.watching).equal(1);
  });

  it('should do nothing when the ferret cannot be read', async () => {
    const { world, check, pass } = subject();
    world.look = 'unknown';
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();
    should(world.asked).deepEqual([]);
  });

  it('should not end a pane whose ferret became live again while Ferrets looked', async () => {
    const { world, check, pass } = subject();
    // The registry flips to live after the first look and before Ferrets asks `confirm`: the last look says no, quietly.
    world.inQueue = () => {
      world.look = 'live';
    };
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.confirmed).deepEqual([false]);
    should(world.told).deepEqual([]);
  });

  it('should be quiet but journal a ferret that moved to another launch', async () => {
    const { world, check, pass } = subject();
    world.answers = 'moved';
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();
    should(world.journal).deepEqual(['fleet.warden_stop_check_moved']);
    should(world.told).deepEqual([]);
  });

  it('should journal and tell nobody when Ferrets cannot say whether the pane lives', async () => {
    const { world, check, pass } = subject();
    world.ferretsFails = true;
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();
    should(world.journal).deepEqual(['fleet.warden_stop_check_failed']);
    should(world.told).deepEqual([]);
  });

  it('should tell the lead when the pane was approved for ending but Ferrets then failed', async () => {
    const { world, pass } = subject();
    // confirm said yes, then the stop itself rejects.
    const throwing = new WardenStopCheck({
      allowed: async () => true,
      look: async () => 'ended',
      launchedSince: () => false,
      held: async () => undefined,
      paneHeld: async () => undefined,
      paneAlive: async () => false,
      endSurvivor: async (_ferret, _launch, _reason, confirm, beforeKill) => {
        await confirm();
        await beforeKill();
        throw new Error('the runner refused');
      },
      stopIf: async () => 'stopped',
      lead: async request => {
        world.told.push(request);
        return 'lead';
      },
      journal: { record: type => world.journal.push(type) },
      nowMs: () => world.now,
    });
    throwing.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await throwing.check();
    should(world.journal).deepEqual(['fleet.warden_stop_check_failed']);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'the runner refused' },
    });
  });

  it('should keep the launch unspent after a yes Ferrets dropped, so a later stop of it is watched again', async () => {
    const { world, check, pass } = subject();
    world.answers = 'declined';
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();
    should(world.told).deepEqual([]);
    check.stopping('a', 'stop', 'pane-7');
    should(check.watching).equal(1);
  });

  it('should not watch the same launch again once its pane was ended', async () => {
    const { world, check, pass } = subject();
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();
    should(world.secondStops).equal(1);
    check.stopping('a', 'stop', 'pane-7');
    should(check.watching).equal(0);
  });

  it('should end a pane that is still alive when the stop settled between the grace tick and its queued retry', async () => {
    // Arrange — the registry said live at the grace tick; Ferrets' conditional stop then found it already stopped and returned
    // without asking `confirm`, which is no retry at all.
    const { world, check, pass } = subject();
    world.look = 'live';
    world.settlesInStop = true;
    check.stopping('a', 'stop', 'pane-7');

    // Act
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    // Assert — the pane was proved and ended through the guarded survivor path, and nothing was journalled as checked.
    should(world.asked).deepEqual([{ ferret: 'a', launch: 'pane-7', reason: STOP_CHECK_SURVIVOR_REASON }]);
    should(world.secondStops).equal(1);
    should(world.journal).deepEqual(['fleet.warden_stop_check_survivor_ended']);
    check.stopping('a', 'stop', 'pane-7');
    should(check.watching).equal(0);
  });

  it('should leave a pane a person holds when the stop settled before its queued retry', async () => {
    const { world, check, pass } = subject();
    world.look = 'live';
    world.settlesInStop = true;
    world.hold = 'someone has its own screen open';
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.journal).containEql('fleet.warden_stop_check_held');
  });

  it('should not end the pane when the permission is taken back while the hold is being read', async () => {
    const { world, check, pass } = subject();
    world.onHold = () => {
      world.allowed = false;
    };
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.confirmed).deepEqual([false]);
    should(world.told).deepEqual([]);
  });

  it('should not end the pane when a newer stop of the ferret is heard while the permission is read last', async () => {
    const { world, check, pass } = subject();
    // Calls: 1 the check, 2 the early read inside Ferrets' queue, 3 the final read at the runner's last look.
    world.onAllowed = call => {
      if (call === 3) check.stopping('a', 'stop', 'pane-8');
    };
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(check.watching).equal(1);
  });
});

describe("the last look at the ferret's own pane", () => {
  it("should read the own pane's viewers before the permission, and the permission LAST", async () => {
    const { world, check, pass } = subject();
    world.onAllowed = call => world.reads.push(`allowed${call}`);
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.reads.at(-1)).equal('allowed3');
    should(world.reads.at(-2)).equal('pane');
    should(world.reads.indexOf('held')).be.below(world.reads.indexOf('pane'));
    should(world.secondStops).equal(1);
  });

  it('should not end the pane when the permission is taken back while the own pane is being read', async () => {
    const { world, check, pass } = subject();
    world.onPane = () => {
      world.allowed = false;
    };
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.confirmed).deepEqual([false]);
    should(world.told).deepEqual([]);
  });

  it('should leave a pane a person opened while the runner prepared its stop, and tell the lead once', async () => {
    const { world, check, pass } = subject();
    // The runner's own last look is what reads the own pane: a screen opened before it is seen there, not earlier.
    world.paneHold = 'someone has its own screen open';
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.reads.filter(read => read === 'pane')).have.length(1);
    should(world.journal).deepEqual(['fleet.warden_stop_check_held']);
    should(world.told).have.length(1);
  });

  it('should leave the pane alone, and tell the lead once, when a person opens it during the other hold reads', async () => {
    const { world, check, pass } = subject();
    // The slow surface read finishes with nobody there; the screen is opened right after it, before the last look.
    world.onHold = () => {
      world.paneHold = 'someone has its own screen open';
    };
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.journal).containEql('fleet.warden_stop_check_held');
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'someone has its own screen open' },
    });
  });

  it('should fail closed when the last look cannot be made', async () => {
    const { world, check, pass } = subject();
    world.paneFails = true;
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'whether someone has its own screen open could not be checked' },
    });
  });

  it('should be quiet, not held, when the permission is taken back at the last look', async () => {
    const { world, check, pass } = subject();
    // The final permission read is asked beside the last look; the owner has taken it back by then.
    world.onAllowed = call => {
      if (call === 3) {
        world.allowed = false;
        world.paneHold = 'someone has its own screen open';
      }
    };
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.told).deepEqual([]);
  });

  it('should not stop a ferret launched again during the last look', async () => {
    const { world, check, pass } = subject();
    world.onPane = () => {
      world.relaunchedAt = START + STOP_CHECK_GRACE_MS + 1;
    };
    check.stopping('a', 'stop', 'pane-7');
    pass(STOP_CHECK_GRACE_MS);
    await check.check();

    should(world.secondStops).equal(0);
    should(world.told).deepEqual([]);
  });
});
