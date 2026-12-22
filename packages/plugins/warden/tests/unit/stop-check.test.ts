import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import type { LeadRequest } from '../../daemon/lib/index.ts';
import {
  STOP_CHECK_GRACE_MS,
  STOP_CHECK_REASON,
  WardenStopCheck,
  type StopCheckLook,
  type StopCheckStopped,
} from '../../daemon/lib/index.ts';

const START = Date.parse('2026-12-19T12:00:00.000Z');

interface World {
  now: number;
  allowed: boolean;
  /** Each ferret's state; a stop that works ends it. */
  states: Map<string, StopCheckLook>;
  /** Each ferret's current launch (its pane); a relaunch is a new one. */
  launchOf: Map<string, string>;
  /** Launches ANNOUNCED after the stop (`ferret.changed`), by time. */
  launches: Map<string, number>;
  holds: Map<string, string>;
  /** A ferret whose stop is refused with this sentence; one that is `ignored` returns and stays live. */
  refuses: Map<string, unknown>;
  ignores: Set<string>;
  stops: { ferret: string; reason: string }[];
  told: LeadRequest[];
  journal: string[];
  /** Called inside Ferrets' queue before the conditional stop is judged: the world moves on while the check waited for it. */
  beforeQueue?: (ferret: string) => void;
  /** Called inside a stop, as Ferrets' own `ferret.stop_intent` would be. */
  onStop?: (ferret: string) => void;
  /** Called while a ferret's hold is read: the world moves on during the check's awaits. */
  onHold?: (ferret: string) => void;
  /** The conditional stop is refused at the call because the internet went; runs first, so a test can move the world on meanwhile. */
  offlineRefuse?: () => void;
  /** Ferrets answers this without asking `confirm`. */
  answers?: StopCheckStopped;
  /** Ferrets' deadline on `confirm`: `stalled` passes while it still reads, `dropped` passes just after its yes. */
  deadline?: 'stalled' | 'dropped';
  /** What a stalled hold read waits for. */
  holdWaits?: Promise<void>;
  /** The hold check itself fails. */
  holdFails: boolean;
  /** The permission read or the lead telling fails. */
  allowedFails: boolean;
  leadFails: boolean;
  /** Reading a ferret after its second stop fails. */
  lookFailsAfterStop: boolean;
  /** What still runs of each ferret (its pane, a command under it); the survivor read fails when `survivorFails`. */
  survivors: Map<string, string>;
  survivorFails: boolean;
  /** Every ferret the stop port was asked about, in order. */
  asked: string[];
  /** Ferrets asks `confirm` even for an ended record (it does not today: a stopped record is left alone). */
  confirmEnded: boolean;
}

/** One stop check over a fake machine: a clock the test moves and ferrets that obey, ignore or refuse a stop. */
function subject(ferrets: readonly string[] = ['a']) {
  const world: World = {
    now: START,
    allowed: true,
    states: new Map(ferrets.map(ferret => [ferret, 'live' as StopCheckLook])),
    launchOf: new Map(),
    launches: new Map(),
    holds: new Map(),
    refuses: new Map(),
    ignores: new Set(),
    stops: [],
    told: [],
    journal: [],
    holdFails: false,
    allowedFails: false,
    leadFails: false,
    lookFailsAfterStop: false,
    survivors: new Map(),
    survivorFails: false,
    asked: [],
    confirmEnded: false,
  };
  const launch = (ferret: string): string => world.launchOf.get(ferret) ?? 'pane-0';
  let stopped = 0;
  const check: WardenStopCheck = new WardenStopCheck({
    allowed: async () => {
      if (world.allowedFails) throw new Error('config unreadable');
      return world.allowed;
    },
    look: async ferret => {
      if (world.lookFailsAfterStop && stopped > 0) throw new Error('the registry is unreadable');
      return world.states.get(ferret) ?? 'unknown';
    },
    survivor: async ferret => {
      if (world.survivorFails) throw new Error('terminals did not answer');
      return world.survivors.get(ferret);
    },
    launchedSince: (ferret, ms) => (world.launches.get(ferret) ?? Number.NEGATIVE_INFINITY) > ms,
    held: async ferret => {
      world.onHold?.(ferret);
      await world.holdWaits;
      if (world.holdFails) throw new Error('unreadable');
      return world.holds.get(ferret);
    },
    // Ferrets' conditional stop, in its own order: inside the ferret's queue a stopped ferret is left alone, then the
    // launch, then the caller's own check; only then is anything stopped.
    stopIf: async (ferret, wanted, reason, confirm) => {
      world.asked.push(ferret);
      if (world.offlineRefuse !== undefined) {
        world.offlineRefuse();
        throw new OfflineRefusedError();
      }
      world.beforeQueue?.(ferret);
      if (world.answers !== undefined) return world.answers;
      if (world.states.get(ferret) === 'ended') {
        if (world.confirmEnded && !(await confirm())) return 'declined';
        return 'stopped';
      }
      if (wanted !== launch(ferret)) return 'moved';
      const answer = confirm();
      if (world.deadline === 'stalled') return 'declined';
      if (!(await answer) || world.deadline === 'dropped') return 'declined';
      world.stops.push({ ferret, reason });
      stopped += 1;
      // Ferrets announces `ferret.stop_intent` on every stop attempt, the check's own included.
      check.stopping(ferret, 'stop', launch(ferret));
      world.onStop?.(ferret);
      if (world.refuses.has(ferret)) throw world.refuses.get(ferret);
      if (!world.ignores.has(ferret)) world.states.set(ferret, 'ended');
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
  /** `ferret.stop_intent` for a stop of the ferret's current launch, as Ferrets says it. */
  const stop = (ferret: string) => check.stopping(ferret, 'stop', launch(ferret));
  return { world, check, pass, stop, launch };
}

const afterGrace = STOP_CHECK_GRACE_MS;

describe('the stop check after a stop', () => {
  it('should stop a survivor once more, saying why, after the grace', async () => {
    // Arrange — a stop was attempted and the ferret is still live.
    const { world, check, pass, stop } = subject();
    stop('a');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([{ ferret: 'a', reason: STOP_CHECK_REASON }]);
    should(world.states.get('a')).equal('ended');
    should(world.told).deepEqual([]);
    should(world.journal).containEql('fleet.warden_stop_checked');
    should(check.watching).equal(0);
  });

  it('should do nothing before the grace has run out', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');

    // Act
    pass(afterGrace - 1);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(check.watching).equal(1);
  });

  it('should do nothing for a ferret that ended cleanly', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should do nothing for a ferret whose state could not be read', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'unknown');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should do nothing for a ferret that was launched again after its stop', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    pass(1_000);
    world.launches.set('a', world.now);

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });
});

describe('the stop check when the second stop is refused at the call because the internet went', () => {
  it('should keep the watch, name nothing, and stop the survivor once online', async () => {
    const { world, check, pass, stop } = subject();
    stop('a');
    world.offlineRefuse = () => undefined;
    pass(afterGrace);
    await check.check();
    should(world.told).deepEqual([]);
    should(world.journal).deepEqual([]);
    should(check.watching).equal(1);
    world.offlineRefuse = undefined;
    pass(1_000);
    await check.check();
    should(world.stops).have.length(1);
  });

  it('should not bring the watch back for a ferret launched again while the stop was refused', async () => {
    const { world, check, pass, stop } = subject();
    stop('a');
    world.offlineRefuse = () => {
      check.launched('a');
    };
    pass(afterGrace);
    await check.check();
    should(check.watching).equal(0);
    world.offlineRefuse = undefined;
    pass(afterGrace);
    await check.check();
    should(world.stops).deepEqual([]);
  });

  it('should not overwrite a newer watch of the same ferret', async () => {
    const { world, check, pass, stop } = subject();
    stop('a');
    world.offlineRefuse = () => {
      stop('a');
    };
    pass(afterGrace);
    await check.check();
    should(check.watching).equal(1);
    world.offlineRefuse = undefined;
    await check.check();
    should(world.stops).deepEqual([]);
  });
});

describe('the stop check and a person at the ferret', () => {
  it('should leave a ferret a person holds alone, and tell the lead once', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.holds.set('a', 'someone has a terminal of it open');

    // Act
    pass(afterGrace);
    await check.check();
    pass(afterGrace * 4);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.journal).containEql('fleet.warden_stop_check_held');
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'someone has a terminal of it open' },
    });
  });

  it('should leave a ferret alone whose hold could not be read', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.holdFails = true;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'whether a person holds it could not be checked' },
    });
  });

  it('should read the hold again inside the queue: a person who sat down after the first look is never stopped', async () => {
    // Arrange — nothing held when the check began; a viewer opens the terminal while the stop waits for the queue.
    const { world, check, pass, stop } = subject();
    stop('a');
    world.beforeQueue = ferret => world.holds.set(ferret, 'someone has a terminal of it open');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.states.get('a')).equal('live');
    should(world.told).have.length(1);
  });
});

describe('the stop check when the second stop does not take', () => {
  it('should tell the lead once and never try a third time when the second stop is refused', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.refuses.set('a', new Error('the harness could not stop it'));

    // Act
    pass(afterGrace);
    await check.check();
    pass(afterGrace * 6);
    await check.check();

    // Assert — the check's own stop was heard by `ferret.stop_intent` and is not watched.
    should(world.stops).have.length(1);
    should(check.watching).equal(0);
    should(world.journal).containEql('fleet.warden_stop_check_unfinished');
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'the harness could not stop it' },
    });
  });

  it('should say so and try no more when the second stop returns but the ferret is still live', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.ignores.add('a');

    // Act
    pass(afterGrace);
    await check.check();
    pass(afterGrace * 6);
    await check.check();

    // Assert
    should(world.stops).have.length(1);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'it still shows as running after the second stop' },
    });
  });

  it('should say so when the ferret cannot be read after the second stop', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.lookFailsAfterStop = true;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).have.length(1);
    should(world.told).have.length(1);
  });

  it('should treat a thrown non-error sentence as the reason', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.refuses.set('a', 'no runner');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.told[0]?.cause).deepEqual({ kind: 'stop_unfinished', why: { code: 'failed', reason: 'no runner' } });
  });

  it('should keep the original stop in force when the second stop is made: no revive, no start, only the one stop', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert — one conditional stop with the Warden's reason, and nothing else reached Ferrets.
    should(world.stops.map(entry => entry.reason)).deepEqual([STOP_CHECK_REASON]);
  });

  it('should go on without a word when the lead cannot be told', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.ignores.add('a');
    world.leadFails = true;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).have.length(1);
    should(world.told).deepEqual([]);
    should(world.journal).containEql('fleet.warden_stop_check_unfinished');
  });
});

describe('the stop check and what it may do', () => {
  it('should do nothing while the Warden is off or may not stop alone', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.allowed = false;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should do nothing when the permission to stop cannot be read', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.allowedFails = true;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
  });

  it('should not stop when the permission is taken back while the stop waits for the queue', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.beforeQueue = () => {
      world.allowed = false;
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });
});

describe('the stop check and which stops it watches', () => {
  it('should check every ferret a lead stop covered, once each, and none it did not', async () => {
    // Arrange
    const { world, check, pass, stop } = subject(['boss', 'x', 'y']);
    stop('boss');
    stop('x');

    // Act
    pass(afterGrace);
    await check.check();
    await check.check();

    // Assert
    should(world.stops.map(entry => entry.ferret)).deepEqual(['boss', 'x']);
  });

  it('should watch only a real stop: a move or restart release, a settle over a gone pane, or an unlabelled hook is not one', async () => {
    // Arrange
    const { world, check, pass } = subject();

    // Act
    check.stopping('a', 'replace', 'pane-0');
    check.stopping('a', 'ended', 'pane-0');
    check.stopping('a', undefined, 'pane-0');
    pass(afterGrace * 4);
    await check.check();

    // Assert
    should(check.watching).equal(0);
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should not turn a move whose release failed into a stop: the old ferret stays live and untouched', async () => {
    // Arrange — the release says `replace`, fails, and no launch is announced.
    const { world, check, pass } = subject();
    check.stopping('a', 'replace', 'pane-0');
    world.states.set('a', 'live');

    // Act
    pass(afterGrace * 10);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.states.get('a')).equal('live');
  });

  it('should watch nothing it cannot name a launch for', async () => {
    // Arrange
    const { check } = subject();

    // Act
    check.stopping('a', 'stop', undefined);

    // Assert
    should(check.watching).equal(0);
  });

  it('should count a later stop attempt as its own stop with its own grace', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    pass(afterGrace - 1_000);
    stop('a');

    // Act — the first grace is over, the second is not.
    pass(1_000);
    await check.check();
    should(world.stops).deepEqual([]);
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).have.length(1);
  });

  it('should keep only the newest watches', async () => {
    // Arrange
    const many = Array.from({ length: 205 }, (_, index) => `f${index}`);
    const { check, stop } = subject(many);

    // Act
    for (const ferret of many) stop(ferret);

    // Assert
    should(check.watching).equal(200);
  });

  it('should journal and go on when a look throws', async () => {
    // Arrange
    const { world, check, pass, stop } = subject(['a', 'b']);
    stop('a');
    stop('b');
    const look = world.states.get.bind(world.states);
    world.states.get = (ferret: string) => {
      if (ferret === 'a') throw new Error('the registry is unreadable');
      return look(ferret);
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.journal).containEql('fleet.warden_stop_check_failed');
    should(world.stops.map(entry => entry.ferret)).deepEqual(['b']);
  });
});

describe('the stop check against a ferret that launched again', () => {
  it('should never stop a newer launch that completed between the check and the retry', async () => {
    // Arrange — the check looked, then a queued relaunch completed before the stop got the ferret's queue.
    const { world, check, pass, stop } = subject();
    stop('a');
    world.beforeQueue = ferret => world.launchOf.set(ferret, 'pane-1');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert — the newer incarnation lives, nothing was stopped and nobody is told.
    should(world.stops).deepEqual([]);
    should(world.states.get('a')).equal('live');
    should(world.journal).containEql('fleet.warden_stop_check_moved');
    should(world.told).deepEqual([]);
  });

  it('should leave a stop of a launch alone once the check was told that launch ended and began again', async () => {
    // Arrange — the first watch is over; the launch is new.
    const { world, check, pass, stop } = subject();
    stop('a');
    check.launched('a');
    world.launchOf.set('a', 'pane-1');

    // Act
    pass(afterGrace * 2);
    await check.check();

    // Assert
    should(check.watching).equal(0);
    should(world.stops).deepEqual([]);
  });

  it('should skip the retry when a launch is announced while the check is in flight', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.onHold = ferret => check.launched(ferret);

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });
});

describe('the stop check against a newer stop', () => {
  it('should let a newer stop supersede the old watch while its check is in flight', async () => {
    // Arrange — while the hold is read, the owner stops the ferret again.
    const { world, check, pass, stop } = subject();
    stop('a');
    let once = true;
    world.onHold = ferret => {
      if (once) stop(ferret);
      once = false;
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert — the old check did nothing; the newer watch runs on its own grace.
    should(world.stops).deepEqual([]);
    should(check.watching).equal(1);
    pass(afterGrace);
    await check.check();
    should(world.stops).have.length(1);
  });

  it('should let a newer stop that arrives before the queue is reached supersede the old watch', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    let once = true;
    world.beforeQueue = ferret => {
      if (once) stop(ferret);
      once = false;
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(check.watching).equal(1);
  });

  it('should not watch the stop of a launch it has already stopped, however late it is heard', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.ignores.add('a');
    pass(afterGrace);
    await check.check();

    // Act — the owner stops the same launch yet again, and the check's own hook is heard once more.
    stop('a');
    pass(afterGrace * 4);
    await check.check();

    // Assert
    should(world.stops).have.length(1);
    should(check.watching).equal(0);
  });

  it('should watch a launch again once the ferret has launched and been stopped anew', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.ignores.add('a');
    pass(afterGrace);
    await check.check();
    check.launched('a');
    world.launchOf.set('a', 'pane-1');
    world.ignores.delete('a');
    world.states.set('a', 'live');

    // Act
    stop('a');
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).have.length(2);
    should(world.states.get('a')).equal('ended');
  });

  it('should keep only the newest spent launches', async () => {
    // Arrange — 200 launches are spent, then five more are stopped and checked: the oldest spent are forgotten.
    const many = Array.from({ length: 205 }, (_, index) => `f${index}`);
    const { world, check, pass, stop } = subject(many);
    for (const ferret of many) world.ignores.add(ferret);
    for (const ferret of many.slice(0, 200)) stop(ferret);
    pass(afterGrace);
    await check.check();

    // Act
    for (const ferret of many.slice(200)) stop(ferret);
    pass(afterGrace);
    await check.check();

    // Assert — every one of the 205 was stopped exactly once.
    should(world.stops).have.length(205);
  });

  it('should do nothing when the ferret ended or launched while the stop waited for the queue', async () => {
    // Arrange
    const { world, check, pass, stop } = subject(['gone', 'again']);
    stop('gone');
    stop('again');
    world.beforeQueue = ferret => {
      if (ferret === 'gone') world.states.set(ferret, 'ended');
      else world.launches.set(ferret, world.now + 1);
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });
});

describe('the stop check when its own answer comes after Ferrets’ deadline', () => {
  it('should not let a read that finishes late hide the next stop of the same launch', async () => {
    // Arrange: the hold read stalls, so Ferrets gives up on the answer
    const { world, check, pass } = subject();
    let release: () => void = () => {};
    world.holdWaits = new Promise<void>(resolve => (release = resolve));
    world.deadline = 'stalled';
    check.stopping('a', 'stop', 'pane-0');
    pass(afterGrace);
    await check.check();
    // Act: the read ends after that, then the ferret is stopped again and survives again
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    delete world.deadline;
    check.stopping('a', 'stop', 'pane-0');
    const watching = check.watching;
    pass(afterGrace);
    await check.check();
    // Assert
    should(watching).equal(1);
    should(world.stops).eql([{ ferret: 'a', reason: STOP_CHECK_REASON }]);
  });

  it('should watch the launch again when Ferrets dropped a yes that was already given', async () => {
    // Arrange
    const { world, check, pass } = subject();
    world.deadline = 'dropped';
    check.stopping('a', 'stop', 'pane-0');
    pass(afterGrace);
    await check.check();
    // Act
    check.stopping('a', 'stop', 'pane-0');
    // Assert
    should(world.stops).be.empty();
    should(check.watching).equal(1);
  });
});

describe('the stop check when Ferrets answers by itself', () => {
  it('should end quietly when Ferrets declined without asking', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.answers = 'declined';

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
  });
});

describe('a stop that only looks finished', () => {
  const alive = 'its pane is still open';
  const survived = (ended: boolean, reason = alive) => ({
    kind: 'stop_unfinished',
    why: { code: 'survived', reason, ended },
  });

  it('should name the survivor once and ask the stop port once more, when the registry says ended but the pane runs', async () => {
    // Arrange
    const { world, check, pass, stop, launch } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);

    // Act
    pass(afterGrace);
    await check.check();

    // Assert — one ask through the port, no signal of the check's own, one notice keyed by the launch.
    should(world.asked).deepEqual(['a']);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual(survived(false));
    should(world.told[0]?.causeKey).equal(`stop_unfinished:${launch('a')}:ended`);
    should(world.journal).containEql('fleet.warden_stop_survivor');
  });

  it('should keep only the newest named launches and still name each survivor once', async () => {
    // Arrange — 205 ferrets, each on its own launch, end on the registry's word while their panes still run: more names
    // than the memory keeps, checked in two sweeps (200, then 5) so every stop is still watched.
    const many = Array.from({ length: 205 }, (_, index) => `s${index}`);
    const { world, check, pass, stop } = subject(many);
    const end = (ferret: string) => {
      world.launchOf.set(ferret, `pane-${ferret}`);
      stop(ferret);
      world.states.set(ferret, 'ended');
      world.survivors.set(ferret, alive);
    };
    for (const ferret of many.slice(0, 200)) end(ferret);
    pass(afterGrace);
    await check.check();

    // Act
    for (const ferret of many.slice(200)) end(ferret);
    pass(afterGrace);
    await check.check();

    // Assert — every survivor was named exactly once, though the oldest names were forgotten from memory.
    should(world.told).have.length(205);
    should(new Set(world.told.map(told => told.sessionId)).size).equal(205);
  });

  it('should say nothing more for a second stop of the same launch, or a later sweep', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    pass(afterGrace);
    await check.check();

    // Act — the owner stops it again, and the check runs again.
    stop('a');
    pass(afterGrace);
    await check.check();
    pass(afterGrace * 6);
    await check.check();

    // Assert
    should(world.asked).deepEqual(['a']);
    should(world.told).have.length(1);
  });

  it('should say the ferret has ended when its pane is gone by the time of the second stop', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    world.beforeQueue = ferret => world.survivors.delete(ferret);

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual(
      survived(true, 'its pane was still there before the second stop and is gone now'),
    );
  });

  it('should do nothing for an ended ferret whose pane is not proved alive', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.asked).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should do nothing when the survivor read fails', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    world.survivorFails = true;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.asked).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should do nothing while the Warden is off or may not stop alone', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    world.allowed = false;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.asked).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should do nothing for a ferret that launched again after its stop', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    pass(1_000);
    world.launches.set('a', world.now);

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.asked).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should say nothing when the ferret is a new life by the time the port answers', async () => {
    // Arrange — it relaunched in another pane while the check waited for the queue.
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    world.beforeQueue = ferret => {
      world.launchOf.set(ferret, 'pane-1');
      world.states.set(ferret, 'live');
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).deepEqual([]);
    should(world.journal).containEql('fleet.warden_stop_check_moved');
  });

  it('should say nothing when the port answers and the ferret is live again in the same pane', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    world.answers = 'stopped';
    world.beforeQueue = ferret => world.states.set(ferret, 'live');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.told).deepEqual([]);
    should(world.journal).containEql('fleet.warden_stop_check_moved');
  });

  it('should tell the lead when the port rejects the stop of an ended record', async () => {
    // Arrange
    const { world, check, pass, stop, launch } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    world.answers = undefined;
    world.beforeQueue = () => {
      throw new Error('the harness or runner needed to stop this ferret is unavailable');
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.told).have.length(1);
    should(world.told[0]?.causeKey).equal(`stop_unfinished:${launch('a')}:ended`);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'the harness or runner needed to stop this ferret is unavailable' },
    });
  });

  it('should leave an ended ferret a person holds alone, and name it once for the launch', async () => {
    // Arrange — Ferrets asks the check again inside its queue and a person has sat down at the pane.
    const { world, check, pass, stop, launch } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    world.confirmEnded = true;
    world.holds.set('a', 'someone has a terminal of it open');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.told).have.length(1);
    should(world.told[0]?.causeKey).equal(`stop_unfinished:${launch('a')}:ended`);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'someone has a terminal of it open' },
    });
  });

  it('should go quiet when the pane is gone inside the queue, before anything is asked of it', async () => {
    // Arrange
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    world.survivors.set('a', alive);
    world.confirmEnded = true;
    world.beforeQueue = ferret => world.survivors.delete(ferret);

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.told).deepEqual([]);
  });

  it('should name a pane that survives the second stop of a ferret that was live', async () => {
    // Arrange — the stop that works ends the record, and the pane is still there.
    const { world, check, pass, stop } = subject();
    stop('a');
    world.survivors.set('a', 'a command is still running under its pane');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).have.length(1);
    should(world.told).have.length(1);
    should(world.told[0]?.causeKey).equal(`stop_unfinished:${START}:survived`);
    should(world.told[0]?.cause).deepEqual(survived(false, 'a command is still running under its pane'));
  });

  it('should name nobody when a launch is heard while the survivor is read after the second stop', async () => {
    // Arrange — the registry says ended and the pane runs; the SECOND read of what runs (after the stop port answered) is when a new life starts.
    const { world, check, pass, stop } = subject();
    stop('a');
    world.states.set('a', 'ended');
    let reads = 0;
    world.survivors = new (class extends Map<string, string> {
      override get(ferret: string): string | undefined {
        reads += 1;
        if (reads === 2) world.launches.set(ferret, world.now + 1);
        return super.get(ferret);
      }
    })([['a', alive]]);

    // Act
    pass(afterGrace);
    await check.check();

    // Assert — a newer launch is a new life, not a survivor: nothing is said about the old one.
    should(reads).equal(2);
    should(world.told).deepEqual([]);
  });
});
