import { describe, it } from 'bun:test';
import should from 'should';
import {
  type LadderEvent,
  type LivenessSample,
  type LivenessTarget,
  type ReflexEvent,
  WardenLivenessMonitor,
  lookAfterInterrupt,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-12-18T18:00:00.000Z');
const TICK_MS = 30_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const target = (overrides: Partial<LivenessTarget> = {}): LivenessTarget => ({
  id: 's1',
  status: 'running',
  turn: 1,
  mode: 'auto',
  waiting: false,
  ...overrides,
});

/** A monitor over a ferret that is silent from the start; `world.tick()` is one 30 s tick and answers its events as `tick:kind`. */
function world(options: { readonly interrupted?: () => ReadonlyMap<string, string> | undefined } = {}) {
  const w = {
    now: NOW,
    count: 0,
    targets: [target()] as readonly LivenessTarget[],
    transcript: 'same',
    subprocess: false,
    monitor: undefined as unknown as WardenLivenessMonitor,
    make(): WardenLivenessMonitor {
      const monitor = new WardenLivenessMonitor(
        {
          targets: async () => w.targets,
          sample: async (): Promise<LivenessSample> => ({
            paneHash: 'same',
            transcriptHash: w.transcript,
            subprocessAlive: w.subprocess,
          }),
          nowMs: () => w.now,
        },
        TICK_MS / 1000,
      );
      monitor.arm();
      w.monitor = monitor;
      return monitor;
    },
    async tick(nudgeAllowed = true): Promise<readonly (ReflexEvent | LadderEvent)[]> {
      const interrupted = options.interrupted?.();
      const events = await w.monitor.tick({ nudgeAllowed, ...(interrupted === undefined ? {} : { interrupted }) });
      w.count += 1;
      w.now += TICK_MS;
      return events;
    },
    /** Ticks until `until` says stop; answers every event as `tick:kind`. */
    async run(ticks: number, until?: (events: readonly (ReflexEvent | LadderEvent)[]) => boolean): Promise<string[]> {
      const seen: string[] = [];
      for (let index = 0; index < ticks; index += 1) {
        const events = await w.tick();
        seen.push(...events.map(event => `${w.count - 1}:${event.kind}`));
        if (until?.(events) === true) break;
      }
      return seen;
    },
  };
  w.make();
  return w;
}

describe('the monitor tells the ladder', () => {
  it('should ask for the interrupt once a ferret is confirmed frozen after the nudge, and not before', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map() });

    // Act
    const seen = await w.run(60);

    // Assert
    const kinds = seen.map(entry => entry.split(':')[1]);
    should(kinds.slice(0, 3)).eql(['nudge', 'frozen', 'interrupt']);
    should(seen.findIndex(entry => entry.endsWith(':nudge'))).be.below(
      seen.findIndex(entry => entry.endsWith(':interrupt')),
    );
  });

  it('should say nothing of the ladder when it was not given the ferrets already interrupted', async () => {
    // Arrange
    const w = world();

    // Act
    const seen = await w.run(60);

    // Assert
    should(seen.map(entry => entry.split(':')[1])).eql(['nudge', 'frozen']);
  });

  it('should not ask for an interrupt where the Warden may not nudge, or the ferret declared a wait', async () => {
    // Arrange
    const noNudge = world({ interrupted: () => new Map() });
    const waiting = world({ interrupted: () => new Map() });
    waiting.targets = [target({ waiting: true })];

    // Act
    const quiet: string[] = [];
    for (let index = 0; index < 60; index += 1) quiet.push(...(await noNudge.tick(false)).map(event => event.kind));
    const parked = await waiting.run(60);

    // Assert
    should(quiet).not.containEql('interrupt');
    should(parked).eql([]);
  });

  it('should call a ferret that stays quiet five minutes after the interrupt unanswered', async () => {
    // Arrange
    const interruptedAt = iso(NOW + 10 * 60_000);
    const w = world({ interrupted: () => new Map([['s1', interruptedAt]]) });
    w.targets = [target({ status: 'interrupted' })];

    // Act
    const seen = await w.run(60);

    // Assert: first at 300 s after the interrupt (tick 20 + 10), and every tick after it
    const ladder = seen.filter(entry => entry.endsWith(':unanswered'));
    should(ladder[0]).equal('30:unanswered');
    should(ladder).have.length(30);
  });

  it('should call it answered the moment a strong life sign comes back', async () => {
    // Arrange
    const interruptedAt = iso(NOW);
    const w = world({ interrupted: () => new Map([['s1', interruptedAt]]) });
    w.targets = [target({ status: 'interrupted' })];
    await w.run(4);

    // Act: after the interrupt has settled
    w.transcript = 'grew';
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should call a running command a life sign too', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map([['s1', iso(NOW)]]) });
    await w.run(4);

    // Act
    w.subprocess = true;
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should release a ferret that declared a wait, went interactive, or needs input', async () => {
    // Arrange
    for (const override of [
      { waiting: true },
      { mode: 'interactive' as const },
      { turnState: 'needs-input' as const },
    ]) {
      const w = world({ interrupted: () => new Map([['s1', iso(NOW)]]) });
      w.targets = [target({ status: 'interrupted', ...override })];

      // Act
      const events = await w.tick();

      // Assert
      should(events.map(event => event.kind)).eql(['answered']);
    }
  });

  it('should keep watching an interrupted ferret whose turn is over: its own interrupt did that', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map([['s1', iso(NOW)]]) });
    w.targets = [target({ status: 'interrupted', turnState: 'your-turn' })];

    // Act
    const events = await w.tick();

    // Assert
    should(events).eql([]);
  });

  it('should release a ferret that is no longer there, finished, or stopped by the owner', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map([['s1', iso(NOW)]]) });
    w.targets = [target({ status: 'stopped' })];

    // Act
    const stopped = await w.tick();
    w.targets = [];
    const gone = await w.tick();

    // Assert
    should(stopped).eql([{ sessionId: 's1', kind: 'answered' }]);
    should(gone).eql([{ sessionId: 's1', kind: 'answered' }]);
  });

  it('should not watch an interrupted-status ferret the ladder did not interrupt', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map() });
    w.targets = [target({ status: 'interrupted' })];

    // Act
    const seen = await w.run(60);

    // Assert
    should(seen).eql([]);
  });

  it('should release a ferret that was relaunched since the interrupt', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map([['s1', iso(NOW - 60_000)]]) });
    await w.tick();

    // Act
    w.monitor.launched('s1');
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should judge nothing on a tick the host ran late', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map([['s1', iso(NOW)]]) });
    await w.tick();
    w.now += 10 * 60_000;

    // Act
    const events = await w.tick();

    // Assert
    should(events).eql([]);
  });

  it('should wait five minutes of its own watching after a restart before calling a ferret unanswered', async () => {
    // Arrange: interrupted ten minutes ago, but this monitor started watching only now
    const w = world({ interrupted: () => new Map([['s1', iso(NOW - 10 * 60_000)]]) });
    w.targets = [target({ status: 'interrupted' })];

    // Act
    const seen = await w.run(40);

    // Assert
    should(seen.filter(entry => entry.endsWith(':unanswered'))[0]).equal('10:unanswered');
  });
});

describe('where an interrupted ferret stands', () => {
  const at = iso(NOW);
  const sign = (
    field: 'lastTranscriptAt' | 'lastTokenAdvanceAt' | 'lastCounterAdvanceAt' | 'lastSubprocessAt',
    ms: number,
  ) => ({
    [field]: iso(ms),
  });

  it('should wait, and give up only after five minutes counted from the interrupt', () => {
    should(lookAfterInterrupt(at, at, {}, NOW + 299_000)).equal('waiting');
    should(lookAfterInterrupt(at, at, {}, NOW + 300_000)).equal('unanswered');
  });

  it('should take each strong life sign after the interrupt has settled as an answer', () => {
    for (const field of ['lastTranscriptAt', 'lastTokenAdvanceAt', 'lastCounterAdvanceAt', 'lastSubprocessAt'] as const)
      should(lookAfterInterrupt(at, at, sign(field, NOW + 61_000), NOW + 400_000)).equal('answered');
  });

  it('should not take the interrupt’s own echo — the transcript growing in its first minute — as an answer', () => {
    should(lookAfterInterrupt(at, at, sign('lastTranscriptAt', NOW + 5_000), NOW + 300_000)).equal('unanswered');
  });

  it('should count from the later of the interrupt and the monitor anchor', () => {
    should(lookAfterInterrupt(at, iso(NOW + 200_000), {}, NOW + 300_000)).equal('waiting');
    should(lookAfterInterrupt(at, iso(NOW + 200_000), {}, NOW + 500_000)).equal('unanswered');
    // A sign from before the monitor anchored is not one it saw.
    should(lookAfterInterrupt(at, iso(NOW + 200_000), sign('lastTranscriptAt', NOW + 100_000), NOW + 500_000)).equal(
      'unanswered',
    );
  });

  it('should never give up on an instant it cannot read', () => {
    should(lookAfterInterrupt('not a date', at, {}, NOW + 900_000)).equal('waiting');
  });
});
