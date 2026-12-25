import { describe, it } from 'bun:test';
import should from 'should';
import {
  startsOnItsOwn,
  START_SLOW_MS,
  startCauseKey,
  WardenStartCheck,
  type LeadOutcome,
  type LeadRequest,
  type StartingFerret,
} from '../../daemon/lib/index.ts';

const T0 = Date.parse('2026-12-22T08:00:00.000Z');
const MIN = 60_000;
const at = (ms: number): string => new Date(ms).toISOString();
const ferret = (id: string, since: number): StartingFerret => ({ id, name: `name-${id}`, stateAt: at(since) });

function world(initial: readonly StartingFerret[] = []) {
  const w = {
    now: T0,
    enabled: true,
    list: [...initial] as StartingFerret[] | undefined,
    /** What a fresh read of one ferret says; `undefined`: it is still starting at the listed instant. */
    fresh: new Map<string, 'started' | 'unreadable'>(),
    told: [] as LeadRequest[],
    outcome: 'lead' as LeadOutcome,
    journal: [] as string[],
  };
  const check = new WardenStartCheck({
    enabled: async () => w.enabled,
    starting: async () => w.list,
    stillStarting: async id => w.fresh.get(id) === undefined,
    lead: async request => {
      w.told.push(request);
      return w.outcome;
    },
    journal: { record: type => w.journal.push(type) },
    nowMs: () => w.now,
  });
  return { w, look: async () => await check.look() };
}

describe("a ferret waiting in the machine's start line is not a slow start", () => {
  it('should count only a starting ferret that is not waiting', () => {
    should(startsOnItsOwn({ state: 'starting' })).be.true();
    should(
      startsOnItsOwn({ state: 'starting', waiting: { condition: 'waits for memory, it is next, starts by itself' } }),
    ).be.false();
    should(startsOnItsOwn({ state: 'working' })).be.false();
  });
});

describe('the started check: a ferret that never becomes ready', () => {
  it('should tell the lead once, with the minutes it has been starting, and act on nothing', async () => {
    // Arrange
    const { w, look } = world([ferret('a', T0 - 6 * MIN)]);

    // Act
    await look();
    await look();

    // Assert
    should(w.told).have.length(1);
    should(w.told[0]).containEql({ sessionId: 'a', causeKey: startCauseKey(ferret('a', T0 - 6 * MIN)) });
    should(w.told[0]?.cause).eql({ kind: 'slow_start', startingMin: 6, asOf: at(T0) });
    should(w.journal).eql(['fleet.warden_slow_start']);
  });

  it('should say nothing about a start that is still within its time', async () => {
    // Arrange
    const { w, look } = world([ferret('a', T0 - START_SLOW_MS + 1)]);

    // Act
    await look();

    // Assert
    should(w.told).have.length(0);
  });

  it('should tell it once the start has run its time out', async () => {
    // Arrange
    const { w, look } = world([ferret('a', T0 - START_SLOW_MS + 1000)]);
    await look();

    // Act
    w.now += 2000;
    await look();

    // Assert
    should(w.told).have.length(1);
  });

  it('should say nothing while the Warden is off', async () => {
    // Arrange
    const { w, look } = world([ferret('a', T0 - 10 * MIN)]);
    w.enabled = false;

    // Act
    await look();

    // Assert
    should(w.told).have.length(0);
  });

  it('should say nothing when the ferret list cannot be read', async () => {
    // Arrange
    const { w, look } = world([ferret('a', T0 - 10 * MIN)]);
    w.list = undefined;

    // Act
    await look();

    // Assert
    should(w.told).have.length(0);
  });

  it('should say nothing about a ferret that became ready, or whose state cannot be read, between the list and the message', async () => {
    // Arrange
    const { w, look } = world([ferret('ready', T0 - 10 * MIN), ferret('unread', T0 - 10 * MIN)]);
    w.fresh.set('ready', 'started');
    w.fresh.set('unread', 'unreadable');

    // Act
    await look();

    // Assert
    should(w.told).have.length(0);
  });

  it('should tell again for a NEW start of the same ferret, and forget a start that ended', async () => {
    // Arrange
    const { w, look } = world([ferret('a', T0 - 6 * MIN)]);
    await look();

    // Act
    w.list = [];
    await look();
    w.now += 30 * MIN;
    w.list = [ferret('a', w.now - 6 * MIN)];
    await look();

    // Assert
    should(w.told.map(request => request.causeKey)).have.length(2);
    should(new Set(w.told.map(request => request.causeKey)).size).equal(2);
  });

  it('should tell each slow ferret and none of the quick ones', async () => {
    // Arrange
    const { w, look } = world([
      ferret('slow1', T0 - 9 * MIN),
      ferret('quick', T0 - MIN),
      ferret('slow2', T0 - 7 * MIN),
    ]);

    // Act
    await look();

    // Assert
    should(w.told.map(request => request.sessionId)).eql(['slow1', 'slow2']);
  });

  it('should ignore a start whose instant it cannot read', async () => {
    // Arrange
    const { w, look } = world([{ id: 'a', name: 'a', stateAt: 'not a time' }]);

    // Act
    await look();

    // Assert
    should(w.told).have.length(0);
  });
});

describe('the started check: what the lead teller is asked to read again at delivery', () => {
  it('should send the ferret and the instant it entered `starting`, so the teller can read them again when it delivers', async () => {
    // Arrange
    const { w, look } = world([ferret('a', T0 - 6 * MIN)]);

    // Act
    await look();

    // Assert
    should(w.told[0]?.still).eql({ ferret: 'a', stateAt: at(T0 - 6 * MIN) });
  });
});

describe('the started check: a message that was not stored', () => {
  it('should ask again at the next look when the teller stored nothing, and stop asking once it did', async () => {
    // Arrange
    const { w, look } = world([ferret('a', T0 - 6 * MIN)]);
    w.outcome = 'unsent';

    // Act
    await look();
    await look();
    await look();
    const whileUnsent = w.told.length;
    w.outcome = 'lead';
    await look();
    await look();

    // Assert
    should(whileUnsent).equal(3);
    should(w.told).have.length(4);
  });
});
