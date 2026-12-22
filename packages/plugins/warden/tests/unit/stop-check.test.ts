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
  /** The Warden is on / the owner lets it stop alone (a read-only look needs only the first). */
  enabled: boolean;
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
  /** What the read-only pane look finds, by ferret (default `gone`); it fails when `paneLookFails`. Every look is recorded. */
  panes: Map<string, 'alive' | 'gone' | 'unknown'>;
  paneLookFails: boolean;
  looks: { ferret: string; launch: string }[];
  /** Called while a pane look is read: the world moves on during the check's awaits. */
  onPaneLook?: (ferret: string) => void;
  /** Called while the Warden-on flag, or a ferret's registry state, is read: the world moves on during the check's awaits. */
  onEnabled?: () => void;
  onLook?: (ferret: string) => void;
  /** Called each time the check asks whether a launch was announced (a synchronous read, so a microtask queued here lands right after it). */
  onLaunchedSince?: () => void;
}

/** One stop check over a fake machine: a clock the test moves and ferrets that obey, ignore or refuse a stop. */
function subject(ferrets: readonly string[] = ['a']) {
  const world: World = {
    now: START,
    enabled: true,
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
    panes: new Map(),
    paneLookFails: false,
    looks: [],
  };
  const launch = (ferret: string): string => world.launchOf.get(ferret) ?? 'pane-0';
  let stopped = 0;
  const check: WardenStopCheck = new WardenStopCheck({
    allowed: async () => {
      if (world.allowedFails) throw new Error('config unreadable');
      return world.allowed;
    },
    enabled: async () => {
      if (world.allowedFails) throw new Error('config unreadable');
      const read = world.enabled;
      // The read answers what was true when it began; the world moves on while it is in flight.
      world.onEnabled?.();
      return read;
    },
    paneLook: async (ferret, wanted) => {
      world.looks.push({ ferret, launch: wanted });
      world.onPaneLook?.(ferret);
      if (world.paneLookFails) throw new Error('the runner cannot say');
      return world.panes.get(ferret) ?? 'gone';
    },
    look: async ferret => {
      if (world.lookFailsAfterStop && stopped > 0) throw new Error('the registry is unreadable');
      const read = world.states.get(ferret) ?? 'unknown';
      world.onLook?.(ferret);
      return read;
    },
    launchedSince: (ferret, ms) => {
      world.onLaunchedSince?.();
      return (world.launches.get(ferret) ?? Number.NEGATIVE_INFINITY) > ms;
    },
    held: async ferret => {
      world.onHold?.(ferret);
      await world.holdWaits;
      if (world.holdFails) throw new Error('unreadable');
      return world.holds.get(ferret);
    },
    // Ferrets' conditional stop, in its own order: inside the ferret's queue a stopped ferret is left alone, then the
    // launch, then the caller's own check; only then is anything stopped.
    stopIf: async (ferret, wanted, reason, confirm) => {
      world.beforeQueue?.(ferret);
      if (world.answers !== undefined) return world.answers;
      if (world.states.get(ferret) === 'ended') return 'stopped';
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

  it('should only look, read-only, at the pane of a ferret that ended cleanly, and say nothing when it is proven gone', async () => {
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
    should(world.looks).deepEqual([{ ferret: 'a', launch: 'pane-0' }]);
    should(world.journal).deepEqual(['fleet.warden_stop_checked']);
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

describe('the stop check and a stop that finished: it detects and tells, and never ends a pane', () => {
  const finished = async (setup: (world: ReturnType<typeof subject>['world']) => void = () => undefined) => {
    const made = subject();
    made.world.states.set('a', 'ended');
    setup(made.world);
    made.stop('a');
    made.pass(afterGrace);
    await made.check.check();
    return made;
  };

  it('should tell the lead once, journal it and stop nothing, when the pane is alive', async () => {
    // Arrange / Act
    const { world, check, pass, stop } = await finished(w => w.panes.set('a', 'alive'));

    // Assert
    should(world.stops).deepEqual([]);
    should(world.journal).deepEqual(['fleet.warden_stop_check_unfinished']);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({ kind: 'stop_unfinished', why: { code: 'running' } });
    should(world.told[0]?.causeKey).equal(`stop_unfinished:${START}:running`);
    // A later stop of the same launch is not watched again: one look per launch.
    stop('a');
    pass(afterGrace);
    await check.check();
    should(world.looks).have.length(1);
  });

  it('should journal checked and tell nobody when the pane is proven gone', async () => {
    const { world } = await finished(w => w.panes.set('a', 'gone'));
    should(world.journal).deepEqual(['fleet.warden_stop_checked']);
    should(world.told).deepEqual([]);
    should(world.stops).deepEqual([]);
  });

  it('should journal a failure, never checked, when the pane could not be proved either way', async () => {
    const { world } = await finished(w => w.panes.set('a', 'unknown'));
    should(world.journal).deepEqual(['fleet.warden_stop_check_failed']);
    should(world.told).deepEqual([]);
    should(world.stops).deepEqual([]);
  });

  it('should journal a failure, never checked, when the look itself throws', async () => {
    const { world } = await finished(w => {
      w.paneLookFails = true;
    });
    should(world.journal).deepEqual(['fleet.warden_stop_check_failed']);
    should(world.told).deepEqual([]);
  });

  it('should need no permission to stop alone: a look and a tell only need the Warden on', async () => {
    const { world } = await finished(w => {
      w.allowed = false;
      w.panes.set('a', 'alive');
    });
    should(world.told).have.length(1);
    should(world.stops).deepEqual([]);
  });

  it('should not look while the Warden is off, or when that cannot be read', async () => {
    const off = await finished(w => {
      w.enabled = false;
    });
    should(off.world.looks).deepEqual([]);
    should(off.world.journal).deepEqual([]);
    const unreadable = await finished(w => {
      w.allowedFails = true;
    });
    should(unreadable.world.looks).deepEqual([]);
  });

  it('should not look at a ferret that launched again after its stop', async () => {
    const { world } = await finished(w => w.launches.set('a', START + 1_000));
    should(world.looks).deepEqual([]);
    should(world.told).deepEqual([]);
  });

  it('should drop the answer when the ferret is live again, a launch was heard or a newer stop came during the look', async () => {
    const live = await finished(w => {
      w.panes.set('a', 'alive');
      w.onPaneLook = ferret => w.states.set(ferret, 'live');
    });
    should(live.world.told).deepEqual([]);
    should(live.world.journal).deepEqual([]);
    const launched = await finished(w => {
      w.panes.set('a', 'alive');
      w.onPaneLook = ferret => w.launches.set(ferret, w.now + 1);
    });
    should(launched.world.told).deepEqual([]);
    const newer = subject();
    newer.world.states.set('a', 'ended');
    newer.world.panes.set('a', 'alive');
    newer.world.onPaneLook = ferret => newer.check.stopping(ferret, 'stop', 'pane-1');
    newer.stop('a');
    newer.pass(afterGrace);
    await newer.check.check();
    should(newer.world.told).deepEqual([]);
    should(newer.check.watching).equal(1);
    const off = await finished(w => {
      w.panes.set('a', 'alive');
      w.onPaneLook = () => {
        w.enabled = false;
      };
    });
    should(off.world.told).deepEqual([]);
    should(off.world.journal).deepEqual([]);
  });

  it('should go on without a word when the lead cannot be told', async () => {
    const { world } = await finished(w => {
      w.panes.set('a', 'alive');
      w.leadFails = true;
    });
    should(world.journal).deepEqual(['fleet.warden_stop_check_unfinished']);
    should(world.stops).deepEqual([]);
  });

  it('should look at a retry that settled the record, tell once when its pane lives on, and never stop a third time', async () => {
    const made = subject();
    made.world.panes.set('a', 'alive');
    made.stop('a');
    made.pass(afterGrace);
    await made.check.check();
    should(made.world.stops).have.length(1);
    should(made.world.journal).deepEqual(['fleet.warden_stop_check_unfinished']);
    should(made.world.told.map(t => t.cause)).deepEqual([{ kind: 'stop_unfinished', why: { code: 'running' } }]);
  });

  it('should be quiet after a retry whose pane went with it, and journal a failure when it could not be proved', async () => {
    const gone = subject();
    gone.stop('a');
    gone.pass(afterGrace);
    await gone.check.check();
    should(gone.world.journal).deepEqual(['fleet.warden_stop_checked']);
    const unproved = subject();
    unproved.world.panes.set('a', 'unknown');
    unproved.stop('a');
    unproved.pass(afterGrace);
    await unproved.check.check();
    should(unproved.world.journal).deepEqual(['fleet.warden_stop_check_failed']);
    should(unproved.world.told).deepEqual([]);
    const failing = subject();
    failing.world.paneLookFails = true;
    failing.stop('a');
    failing.pass(afterGrace);
    await failing.check.check();
    should(failing.world.journal).deepEqual(['fleet.warden_stop_check_failed']);
  });

  it('should look, not claim a clean end, when Ferrets answers stopped without asking (the stop settled first)', async () => {
    const made = subject();
    made.world.beforeQueue = ferret => made.world.states.set(ferret, 'ended');
    made.world.panes.set('a', 'alive');
    made.stop('a');
    made.pass(afterGrace);
    await made.check.check();
    should(made.world.stops).deepEqual([]);
    should(made.world.told).have.length(1);
  });
});

describe('the stop check: ONE final gate after the last await, for the finished-stop probe and the probe after a retry', () => {
  type Made = ReturnType<typeof subject>;
  const ended = (setup: (made: Made) => void) => {
    const made = subject();
    made.world.states.set('a', 'ended');
    made.world.panes.set('a', 'alive');
    setup(made);
    return made;
  };
  const run = async (made: Made) => {
    made.stop('a');
    made.pass(afterGrace);
    await made.check.check();
    return made;
  };
  /** Runs `act` once, on the nth read of the Warden-on flag (the first is the check's own opening read). */
  const onNthEnabled = (made: Made, nth: number, act: () => void) => {
    let reads = 0;
    made.world.onEnabled = () => {
      reads += 1;
      if (reads === nth) act();
    };
  };
  const onNthLook = (made: Made, nth: number, act: () => void) => {
    let reads = 0;
    made.world.onLook = () => {
      reads += 1;
      if (reads === nth) act();
    };
  };

  it('should say nothing when a newer stop arrives during the config read that follows the probe', async () => {
    const made = ended(m => onNthEnabled(m, 2, () => m.check.stopping('a', 'stop', 'pane-1')));
    await run(made);
    should(made.world.told).deepEqual([]);
    should(made.world.journal).deepEqual([]);
    should(made.check.watching).equal(1);
  });

  it('should say nothing when a launch is heard during the registry read that follows the probe', async () => {
    const made = ended(m => onNthLook(m, 2, () => m.world.launches.set('a', m.world.now + 1)));
    await run(made);
    should(made.world.told).deepEqual([]);
    should(made.world.journal).deepEqual([]);
  });

  it('should say nothing when the Warden is switched off during the registry read that follows the probe', async () => {
    const made = ended(m => onNthLook(m, 2, () => (m.world.enabled = false)));
    await run(made);
    should(made.world.told).deepEqual([]);
    should(made.world.journal).deepEqual([]);
  });

  it('should say nothing after a retry when the Warden is switched off while its pane is read', async () => {
    const made = subject();
    made.world.panes.set('a', 'alive');
    made.world.onPaneLook = () => {
      made.world.enabled = false;
    };
    await run(made);
    should(made.world.stops).have.length(1);
    should(made.world.told).deepEqual([]);
    should(made.world.journal).deepEqual([]);
  });

  it('should say nothing after a retry when a newer stop or a launch arrives while its pane is read', async () => {
    const newer = subject();
    newer.world.panes.set('a', 'alive');
    newer.world.onPaneLook = () => newer.check.stopping('a', 'stop', 'pane-1');
    await run(newer);
    should(newer.world.told).deepEqual([]);
    should(newer.world.journal).deepEqual([]);
    should(newer.check.watching).equal(1);
    const launched = subject();
    launched.world.panes.set('a', 'alive');
    launched.world.onPaneLook = () => launched.world.launches.set('a', launched.world.now + 1);
    await run(launched);
    should(launched.world.told).deepEqual([]);
    should(launched.world.journal).deepEqual([]);
  });

  it('should say nothing after a retry when a newer stop arrives during the config read that follows its probe', async () => {
    const made = subject();
    made.world.panes.set('a', 'alive');
    // The reads of the flag: 1 the opening one, 2 the gate's.
    onNthEnabled(made, 2, () => made.check.stopping('a', 'stop', 'pane-1'));
    await run(made);
    should(made.world.stops).have.length(1);
    should(made.world.told).deepEqual([]);
    should(made.world.journal).deepEqual([]);
  });

  it('should spend the launch on unknown too: a second stop notice for it is ignored, nothing is re-read or re-journalled', async () => {
    const made = ended(m => m.world.panes.set('a', 'unknown'));
    await run(made);
    should(made.world.journal).deepEqual(['fleet.warden_stop_check_failed']);
    made.stop('a');
    made.pass(afterGrace);
    await made.check.check();
    should(made.world.looks).have.length(1);
    should(made.world.journal).deepEqual(['fleet.warden_stop_check_failed']);
    should(made.check.watching).equal(0);
    // A new launch is a new life: it is looked at once more.
    made.check.launched('a');
    made.world.launchOf.set('a', 'pane-2');
    made.stop('a');
    made.pass(afterGrace);
    await made.check.check();
    should(made.world.looks).have.length(2);
  });

  it('should spend the launch only at the gate: a probe a newer stop cancelled leaves the launch to be looked at', async () => {
    const made = ended(m => onNthEnabled(m, 2, () => m.check.stopping('a', 'stop', 'pane-0')));
    await run(made);
    should(made.world.told).deepEqual([]);
    made.world.onEnabled = undefined;
    made.pass(afterGrace);
    await made.check.check();
    should(made.world.told).have.length(1);
  });

  it('should not spend the launch when the Warden was off at the gate: back on, a later stop of it is looked at', async () => {
    const made = ended(m => onNthLook(m, 2, () => (m.world.enabled = false)));
    await run(made);
    made.world.enabled = true;
    made.world.onEnabled = undefined;
    made.stop('a');
    made.pass(afterGrace);
    await made.check.check();
    should(made.world.told).have.length(1);
  });
});

describe('the stop check: no gap between the final gate and the journal and the tell', () => {
  type Made = ReturnType<typeof subject>;
  /**
   * A launch is announced in the very next microtask after the gate's own (synchronous) launch read: the earliest point
   * between "the gate accepted" and "the caller resumed". Nothing may be journalled or told after it was announced.
   */
  const launchInTheGap = (made: Made, nth: number) => {
    const seen = { journal: -1, told: -1 };
    let reads = 0;
    made.world.onLaunchedSince = () => {
      reads += 1;
      if (reads !== nth) return;
      queueMicrotask(() => {
        seen.journal = made.world.journal.length;
        seen.told = made.world.told.length;
        made.check.launched('a');
      });
    };
    return seen;
  };
  const settle = async (made: Made) => {
    made.stop('a');
    made.pass(afterGrace);
    await made.check.check();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  };

  it('should journal and tell nothing after a launch that lands right behind the gate (a finished stop)', async () => {
    const made = subject();
    made.world.states.set('a', 'ended');
    made.world.panes.set('a', 'alive');
    // The reads: 1 the opening one, 2 the gate's.
    const seen = launchInTheGap(made, 2);
    await settle(made);
    should(seen.journal).not.equal(-1);
    should(made.world.journal).have.length(seen.journal);
    should(made.world.told).have.length(seen.told);
  });

  it('should journal and tell nothing after a launch that lands right behind the gate (the look after a retry)', async () => {
    const made = subject();
    made.world.panes.set('a', 'alive');
    // The reads: 1 the opening one, 2 inside the retry's queue, 3 the gate's.
    const seen = launchInTheGap(made, 3);
    await settle(made);
    should(made.world.stops).have.length(1);
    should(seen.journal).not.equal(-1);
    should(made.world.journal).have.length(seen.journal);
    should(made.world.told).have.length(seen.told);
  });

  it('should journal nothing after such a launch when the pane is gone or could not be proved either', async () => {
    for (const found of ['gone', 'unknown'] as const) {
      const made = subject();
      made.world.states.set('a', 'ended');
      made.world.panes.set('a', found);
      const seen = launchInTheGap(made, 2);
      await settle(made);
      should(seen.journal).not.equal(-1);
      should(made.world.journal).have.length(seen.journal);
    }
  });
});
