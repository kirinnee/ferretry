import { describe, it } from 'bun:test';
import should from 'should';
import type { LeadRequest } from '../../daemon/lib/index.ts';
import { STOP_CHECK_GRACE_MS, STOP_CHECK_REASON, WardenStopCheck, type StopCheckLook } from '../../daemon/lib/index.ts';

const START = Date.parse('2026-12-19T12:00:00.000Z');

interface World {
  now: number;
  allowed: boolean;
  /** Each ferret's state; a stop that works ends it. */
  states: Map<string, StopCheckLook>;
  launches: Map<string, number>;
  holds: Map<string, string>;
  /** A ferret whose stop is refused with this sentence; one that is `ignored` returns and stays live. */
  refuses: Map<string, string>;
  ignores: Set<string>;
  stops: { ferret: string; reason: string }[];
  told: LeadRequest[];
  journal: string[];
  /** Called inside a stop, as Ferrets' own `ferret.stopping` would be. */
  onStop?: (ferret: string) => void;
  /** Called while a ferret's hold is read: the world moves on during the check's awaits. */
  onHold?: (ferret: string) => void;
  /** The hold check itself fails. */
  holdFails: boolean;
  /** The permission read or the lead telling fails. */
  allowedFails: boolean;
  leadFails: boolean;
}

/** One stop check over a fake machine: a clock the test moves and ferrets that obey, ignore or refuse a stop. */
function subject(ferrets: readonly string[] = ['a']) {
  const world: World = {
    now: START,
    allowed: true,
    states: new Map(ferrets.map(ferret => [ferret, 'live' as StopCheckLook])),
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
  };
  const check: WardenStopCheck = new WardenStopCheck({
    allowed: async () => {
      if (world.allowedFails) throw new Error('config unreadable');
      return world.allowed;
    },
    look: async ferret => world.states.get(ferret) ?? 'unknown',
    launchedSince: (ferret, ms) => (world.launches.get(ferret) ?? Number.NEGATIVE_INFINITY) > ms,
    held: async ferret => {
      world.onHold?.(ferret);
      if (world.holdFails) throw new Error('unreadable');
      return world.holds.get(ferret);
    },
    stop: async (ferret, reason) => {
      world.stops.push({ ferret, reason });
      // Ferrets announces `ferret.stopping` on every stop attempt, the check's own included.
      check.stopping(ferret);
      world.onStop?.(ferret);
      const refused = world.refuses.get(ferret);
      if (refused !== undefined) throw new Error(refused);
      if (!world.ignores.has(ferret)) world.states.set(ferret, 'ended');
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

const afterGrace = STOP_CHECK_GRACE_MS;

describe('the stop check after a stop', () => {
  it('should stop a survivor once more, saying why, after the grace', async () => {
    // Arrange — a stop was attempted and the ferret is still live.
    const { world, check, pass } = subject();
    check.stopping('a');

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
    const { world, check, pass } = subject();
    check.stopping('a');

    // Act
    pass(afterGrace - 1);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(check.watching).equal(1);
  });

  it('should do nothing for a ferret that ended cleanly', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a');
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
    const { world, check, pass } = subject();
    check.stopping('a');
    world.states.set('a', 'unknown');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
  });

  it('should do nothing for a ferret that was launched again after its stop', async () => {
    // Arrange — the launch event drops the watch; a launch the monitor saw first is refused by the same rule.
    const { world, check, pass } = subject(['a', 'b']);
    check.stopping('a');
    check.stopping('b');
    pass(1000);
    check.launched('a');
    world.launches.set('b', world.now);

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(check.watching).equal(0);
  });

  it('should leave a ferret a person holds alone, and tell the lead once', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a');
    world.holds.set('a', 'it has an input open for the owner');

    // Act
    pass(afterGrace);
    await check.check();
    // The same stop is never checked twice.
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'it has an input open for the owner' },
    });
    should(world.journal).containEql('fleet.warden_stop_check_held');
  });

  it('should leave a ferret alone whose hold could not be read', async () => {
    // Arrange — a hold check that throws is a hold.
    const { world, check, pass } = subject();
    check.stopping('a');
    world.holdFails = true;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
    should(world.told).have.length(1);
  });

  it('should tell the lead once and never try a third time when the second stop is refused', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a');
    world.refuses.set('a', 'the harness is unavailable');

    // Act
    pass(afterGrace);
    await check.check();
    pass(afterGrace * 4);
    await check.check();

    // Assert — one try: the check's own `ferret.stopping` was not watched again.
    should(world.stops).have.length(1);
    should(check.watching).equal(0);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'the harness is unavailable' },
    });
    should(world.journal).containEql('fleet.warden_stop_check_unfinished');
  });

  it('should say so and try no more when the second stop returns but the ferret is still live', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a');
    world.ignores.add('a');

    // Act
    pass(afterGrace);
    await check.check();
    pass(afterGrace * 4);
    await check.check();

    // Assert
    should(world.stops).have.length(1);
    should(world.told).have.length(1);
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'it still shows as running after the second stop' },
    });
  });

  it('should treat a thrown non-error sentence as the reason', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a');
    world.onStop = () => {
      throw 'a bare string';
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.told[0]?.cause).deepEqual({
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'a bare string' },
    });
  });

  it('should keep the original stop in force when the second stop is made: no revive, no start, only the one stop', async () => {
    // Arrange — an owner's stop is held by Ferrets itself; the check only ever calls stop, and with its own reason.
    const { world, check, pass } = subject();
    check.stopping('a');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops.map(stop => stop.reason)).deepEqual([STOP_CHECK_REASON]);
  });

  it('should do nothing while the Warden is off or may not stop alone', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a');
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
    const { world, check, pass } = subject();
    check.stopping('a');
    world.allowedFails = true;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
  });

  it('should go on without a word when the lead cannot be told', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a');
    world.refuses.set('a', 'the harness is unavailable');
    world.leadFails = true;

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).have.length(1);
    should(world.journal).containEql('fleet.warden_stop_check_unfinished');
  });

  it('should check every ferret a lead stop covered, once each, and none it did not', async () => {
    // Arrange — a lead and two helpers were stopped; the lead obeyed and one helper ignored it; "other" was never stopped.
    const { world, check, pass } = subject(['lead', 'h1', 'h2', 'other']);
    for (const ferret of ['lead', 'h1', 'h2']) check.stopping(ferret);
    world.states.set('lead', 'ended');
    world.states.set('h2', 'ended');

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops.map(stop => stop.ferret)).deepEqual(['h1']);
  });

  it('should count a later stop attempt as its own stop with its own grace', async () => {
    // Arrange
    const { world, check, pass } = subject();
    check.stopping('a');
    pass(afterGrace - 1000);
    check.stopping('a');

    // Act
    pass(1000);
    await check.check();
    const early = world.stops.length;
    pass(afterGrace);
    await check.check();

    // Assert
    should(early).equal(0);
    should(world.stops).have.length(1);
  });

  it('should skip a watch that a newer stop replaced while an earlier one was checked', async () => {
    // Arrange — both are due; while 'a' is checked a new stop of 'b' is attempted, so the due 'b' watch is spent.
    const { world, check, pass } = subject(['a', 'b']);
    check.stopping('a');
    check.stopping('b');
    pass(afterGrace);
    world.onHold = ferret => {
      if (ferret === 'a') check.stopping('b');
    };

    // Act
    await check.check();

    // Assert — 'a' was stopped; 'b' waits for its own new grace.
    should(world.stops.map(stop => stop.ferret)).deepEqual(['a']);
    should(check.watching).equal(1);
  });

  it('should forget a ferret that launched between the first look and the stop', async () => {
    // Arrange — it launched again while the hold was being read.
    const { world, check, pass } = subject();
    check.stopping('a');
    world.onHold = ferret => {
      world.launches.set(ferret, world.now + 1);
    };

    // Act
    pass(afterGrace);
    await check.check();

    // Assert
    should(world.stops).deepEqual([]);
  });

  it('should keep only the newest watches', async () => {
    // Arrange
    const many = Array.from({ length: 230 }, (_, index) => `f${index}`);
    const { check } = subject(many);

    // Act
    for (const ferret of many) check.stopping(ferret);

    // Assert
    should(check.watching).equal(200);
  });

  it('should journal and go on when a look throws', async () => {
    // Arrange
    const { world, check, pass } = subject(['a', 'b']);
    check.stopping('a');
    check.stopping('b');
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
    should(world.stops.map(stop => stop.ferret)).deepEqual(['b']);
  });
});
