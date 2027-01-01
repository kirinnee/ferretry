import { describe, it } from 'bun:test';
import should from 'should';
import {
  type InterruptWatch,
  type LadderEvent,
  type LivenessSample,
  type LivenessTarget,
  type LivenessTrack,
  type ReflexEvent,
  WardenLivenessMonitor,
  lookAfterInterrupt,
  startTrack,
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

type Events = readonly (ReflexEvent | LadderEvent)[];

/**
 * A monitor over a ferret that is silent from the start; `tick()` is one 30 s tick. Its sample is whatever the test sets: the
 * screen, the transcript's growth, what the MODEL wrote (by author), a running command. A nudge it is told of is delivered unless
 * the test says otherwise (`delivery`).
 */
function world(
  options: {
    readonly interrupted?: () => ReadonlyMap<string, InterruptWatch> | undefined;
    readonly delivery?: 'delivered' | 'queued' | 'failed';
  } = {},
) {
  const w = {
    now: NOW,
    mono: 1_000,
    count: 0,
    targets: [target()] as readonly LivenessTarget[],
    transcript: 'same',
    pane: 'same' as string | undefined,
    /** What the model wrote last: undefined = the transcript could not be read. */
    model: { at: iso(NOW - 3_600_000) } as { at?: string } | undefined,
    subprocess: false,
    /** Why the owner holds it now; `throw`: the hold cannot be read; undefined: not held. */
    hold: undefined as string | undefined,
    holdPort: true,
    /** Whether Mailbox's ledger now says the queued nudge landed. */
    landed: false,
    delivery: options.delivery ?? 'delivered',
    monitor: undefined as unknown as WardenLivenessMonitor,
    make(): WardenLivenessMonitor {
      const monitor = new WardenLivenessMonitor(
        {
          targets: async () => w.targets,
          sample: async (): Promise<LivenessSample> => ({
            ...(w.pane === undefined ? {} : { paneHash: w.pane }),
            transcriptHash: w.transcript,
            subprocessAlive: w.subprocess,
            ...(w.model === undefined ? {} : { model: w.model }),
          }),
          receipt: async () => w.landed,
          ...(w.holdPort
            ? {
                ownerHold: async () => {
                  if (w.hold === 'throw') throw new Error('terminals did not answer');
                  return w.hold;
                },
              }
            : {}),
          nowMs: () => w.now,
          monotonicMs: () => w.mono,
        },
        TICK_MS / 1000,
      );
      monitor.arm();
      w.monitor = monitor;
      return monitor;
    },
    async tick(nudgeAllowed = true): Promise<Events> {
      const interrupted = options.interrupted?.();
      const events = await w.monitor.tick({ nudgeAllowed, ...(interrupted === undefined ? {} : { interrupted }) });
      for (const event of events)
        if (event.kind === 'nudge' && w.delivery !== 'failed')
          w.monitor.nudgeSent(event.sessionId, 'send-1', w.delivery === 'delivered');
      w.count += 1;
      w.now += TICK_MS;
      w.mono += TICK_MS;
      return events;
    },
    /** Ticks `ticks` times; answers every event as `<tick>:<kind>`. */
    async run(ticks: number, until?: (events: Events) => boolean): Promise<string[]> {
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

const kindsOf = (seen: readonly string[]): string[] => seen.map(entry => entry.split(':')[1] ?? '');
/** Only what the ladder is told: the reflex's own nudge and frozen are another story. */
const ladderOf = (seen: readonly string[]): string[] =>
  kindsOf(seen).filter(kind => kind === 'interrupt' || kind === 'unanswered' || kind === 'answered');
const pressed = (
  at = NOW,
  messaged: InterruptWatch['messaged'] | 'never-written' = 'delivered',
): ReadonlyMap<string, InterruptWatch> =>
  new Map([
    [
      's1',
      { phase: 'pressed', pressedAt: iso(at), ...(messaged === 'never-written' ? {} : { messaged }) } as InterruptWatch,
    ],
  ]);
const ladderKinds = (events: Events): string[] =>
  events.map(event => event.kind).filter(kind => kind === 'interrupt' || kind === 'unanswered' || kind === 'answered');

describe('the monitor tells the ladder to interrupt', () => {
  it('should ask for the interrupt once a ferret is confirmed frozen after a DELIVERED nudge, and not before', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map() });

    // Act
    const seen = await w.run(60);

    // Assert
    should(kindsOf(seen).slice(0, 3)).eql(['nudge', 'frozen', 'interrupt']);
  });

  it('should say nothing of the ladder when it was not given the ladder’s episodes', async () => {
    // Arrange
    const w = world();

    // Act
    const seen = await w.run(60);

    // Assert
    should(kindsOf(seen)).eql(['nudge', 'frozen']);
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

  it('should hold everything back for a ferret that declared long work, and let the reflex judge once it has run out', async () => {
    // Arrange: declared for 20 minutes
    const w = world({ interrupted: () => new Map() });
    w.targets = [target({ workingUntil: iso(NOW + 20 * 60_000) })];

    // Act
    const during = await w.run(40);
    const after = await w.run(40);

    // Assert
    should(during).eql([]);
    should(kindsOf(after)).containEql('nudge');
  });

  it('should never ask for an interrupt after a nudge that failed to go', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map(), delivery: 'failed' });

    // Act
    const seen = await w.run(80);

    // Assert: it froze (reported), but nothing reached it
    should(kindsOf(seen)).containEql('frozen');
    should(kindsOf(seen)).not.containEql('interrupt');
  });

  it('should never ask for an interrupt after a nudge that was only queued and never delivered', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map(), delivery: 'queued' });

    // Act
    const seen = await w.run(80);

    // Assert
    should(kindsOf(seen)).not.containEql('interrupt');
  });

  it('should follow a queued nudge once the ledger says it landed', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map(), delivery: 'queued' });
    w.landed = true;

    // Act
    const seen = await w.run(80);

    // Assert
    should(kindsOf(seen)).containEql('interrupt');
  });

  it('should not interrupt a ferret frozen while nudging was off the moment nudging is enabled', async () => {
    // Arrange: frozen and reported with nudging off
    const w = world({ interrupted: () => new Map() });
    const off: string[] = [];
    for (let index = 0; index < 60; index += 1) off.push(...(await w.tick(false)).map(event => event.kind));
    should(off).containEql('frozen');

    // Act: nudging is turned on
    const first = await w.tick(true);
    const seen = await w.run(80);

    // Assert: it is nudged first, and step 3 follows only silence observed AFTER that nudge
    should(first.map(event => event.kind)).eql(['nudge']);
    should(first.map(event => event.kind)).not.containEql('interrupt');
    const order = kindsOf(seen);
    should(order.indexOf('frozen')).be.below(order.indexOf('interrupt'));
  });

  it('should not ask for the interrupt on a tick that could not read the ferret', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map() });
    await w.run(40);

    // Act
    w.model = undefined;
    const blind = await w.tick();

    // Assert
    should(blind.map(event => event.kind)).not.containEql('interrupt');
  });

  it('should forget an intended Escape that was never confirmed once the ferret shows life', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map([['s1', { phase: 'intended' as const }]]) });

    // Act: nothing is frozen yet, so the unconfirmed episode is no step the ferret took
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should keep asking for the interrupt while an intended one is unconfirmed and the ferret is still frozen', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map([['s1', { phase: 'intended' as const }]]) });

    // Act
    const seen = await w.run(60, events => events.some(event => event.kind === 'interrupt'));

    // Assert
    should(kindsOf(seen)).containEql('interrupt');
  });
});

describe('the monitor tells the ladder what became of a confirmed Escape', () => {
  it('should call a ferret unanswered after five minutes of VALID observation, and not before', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });

    // Act
    const seen = await w.run(20);

    // Assert: the first look starts the count; ten ticks later it is five minutes
    should(seen.filter(entry => entry.endsWith(':unanswered'))[0]).equal('10:unanswered');
  });

  it('should take anything the model wrote after the press as an answer, however soon', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });
    await w.run(2);

    // Act: the model wrote 5 s after the press, well inside a minute
    w.model = { at: iso(NOW + 5_000) };
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should NOT take the Warden’s own delayed words, or the harness echo, as an answer', async () => {
    // Arrange: the transcript grows (the echo of the interrupt and our message) but the MODEL wrote nothing since
    const w = world({ interrupted: () => pressed() });
    await w.run(3);

    // Act
    w.transcript = 'echo of the interrupt and our message';
    const during = await w.tick();
    const seen = await w.run(20);

    // Assert
    should(during).eql([]);
    should(seen.filter(entry => entry.endsWith(':unanswered')).length).be.above(0);
  });

  it('should take a model event written BEFORE the press as no answer', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });
    w.model = { at: iso(NOW - 1_000) };

    // Act
    const seen = await w.run(12);

    // Assert
    should(ladderOf(seen)).eql(['unanswered', 'unanswered']);
  });

  it('should call a work counter, the tokens or a running command an answer too', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });
    await w.run(2);

    // Act
    w.subprocess = true;
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should not count a look that could not be read as silence', async () => {
    // Arrange: nine good looks…
    const w = world({ interrupted: () => pressed() });
    await w.run(10);

    // Act: …then one the transcript could not be read for starts the count again
    w.model = undefined;
    const blind = await w.tick();
    w.model = { at: iso(NOW - 3_600_000) };
    const seen = await w.run(20);

    // Assert
    should(blind.filter(event => event.kind !== 'nudge')).eql([]);
    should(seen.filter(entry => entry.endsWith(':unanswered'))[0]).equal('20:unanswered');
  });

  it('should never call a ferret unanswered when every look is blind', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });
    w.pane = undefined;
    w.model = undefined;

    // Act
    const seen = await w.run(80);

    // Assert
    should(ladderOf(seen)).eql([]);
  });

  it('should not count wall-clock time a clock step skipped', async () => {
    // Arrange: five ticks watched
    const w = world({ interrupted: () => pressed() });
    await w.run(5);

    // Act: the wall clock jumps forward ten minutes; the monotonic one moved one tick
    w.now += 10 * 60_000;
    const stepped = await w.tick();
    const next = await w.tick();

    // Assert: the step discounts the tick, and the count starts again
    should(stepped).eql([]);
    should(next).eql([]);
  });

  it('should not count time a starved host left unobserved (the monotonic clock jumped)', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });
    await w.run(5);

    // Act
    w.mono += 10 * 60_000;
    const stepped = await w.tick();

    // Assert
    should(stepped).eql([]);
  });

  it('should keep a positive answer even from a tick that ran late', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });
    await w.run(3);

    // Act: the host was starved, and the model had written meanwhile
    w.mono += 10 * 60_000;
    w.now += 10 * 60_000;
    w.model = { at: iso(NOW + 60_000) };
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should start the five minutes again after a restart: the new monitor must watch them itself', async () => {
    // Arrange: nine ticks watched, then the daemon restarts
    const first = world({ interrupted: () => pressed() });
    await first.run(9);
    const restarted = world({ interrupted: () => pressed(NOW - 20 * 60_000) });

    // Act
    const seen = await restarted.run(20);

    // Assert
    should(seen.filter(entry => entry.endsWith(':unanswered'))[0]).equal('10:unanswered');
  });

  it('should not carry the silence of one episode into the next: press, answer, a long busy stretch, press again', async () => {
    // Arrange: the first episode is pressed and watched for 4.5 minutes, the ferret then answers and the ladder forgets it
    let watch: ReadonlyMap<string, InterruptWatch> | undefined = pressed();
    const w = world({ interrupted: () => watch });
    await w.run(9);
    w.model = { at: iso(NOW + 5 * 60_000) };
    const answered = await w.tick();
    watch = undefined;

    // Act: 240 busy ticks (two hours), then the ferret freezes and a second Escape is confirmed
    for (let index = 0; index < 240; index += 1) {
      w.model = { at: iso(w.now) };
      await w.tick();
    }
    watch = pressed(w.now);
    w.model = { at: iso(w.now - 3_600_000) };
    const first = await w.tick();
    const second = await w.tick();

    // Assert: the first tick of the new episode starts a fresh count
    should(answered.map(event => event.kind)).eql(['answered']);
    should(ladderKinds(first)).eql([]);
    should(ladderKinds(second)).eql([]);
  });

  it('should reset the window when the episode changes between two ticks (a different pressedAt)', async () => {
    // Arrange: 4.5 minutes of silence counted for the first press
    let watch = pressed();
    const w = world({ interrupted: () => watch });
    await w.run(9);

    // Act: another Escape is confirmed, and the very next tick looks
    watch = pressed(w.now - 1_000);
    const first = await w.tick();

    // Assert: it is not read as unanswered on the old press's count
    should(ladderKinds(first)).eql([]);
  });

  it('should drop the window whenever the episode is not in the counting phase', async () => {
    // Arrange: counted for 4.5 minutes, then the episode is seen as merely intended (the same press time reappears later)
    let watch: ReadonlyMap<string, InterruptWatch> = pressed();
    const w = world({ interrupted: () => watch });
    await w.run(9);
    watch = new Map([['s1', { phase: 'intended' as const }]]);
    await w.tick();

    // Act
    watch = pressed();
    const first = await w.tick();

    // Assert
    should(ladderKinds(first)).eql([]);
  });

  it('should never call a ferret unanswered when the resume words were not delivered, however long it is silent', async () => {
    for (const messaged of ['undelivered', 'never-written'] as const) {
      // Arrange
      const w = world({ interrupted: () => pressed(NOW, messaged) });

      // Act
      const seen = await w.run(80);

      // Assert
      should(ladderOf(seen)).eql([]);
    }
  });

  it('should still see an answer from a ferret whose words were not delivered', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed(NOW, 'undelivered') });
    await w.run(2);

    // Act
    w.model = { at: iso(NOW + 5_000) };
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should count only unheld time: a hold mid-window restarts it, and the next tick after release is no stop', async () => {
    // Arrange: five clean ticks
    const w = world({ interrupted: () => pressed() });
    await w.run(5);

    // Act: the owner opens its terminal for a tick, then closes it
    w.hold = 'someone has a terminal of it open';
    const held = await w.tick();
    w.hold = undefined;
    const released = await w.tick();
    const seen = await w.run(20);

    // Assert: five minutes are counted again from the release, not from before the hold
    should(ladderKinds(held)).eql([]);
    should(ladderKinds(released)).eql([]);
    should(seen.filter(entry => entry.endsWith(':unanswered'))[0]).equal('16:unanswered');
  });

  it('should treat a hold it cannot read as a hold, and know nothing of holds when it has no port for them', async () => {
    // Arrange
    const blind = world({ interrupted: () => pressed() });
    blind.hold = 'throw';
    const unwired = world({ interrupted: () => pressed() });
    unwired.holdPort = false;
    unwired.make();

    // Act
    const unread = await blind.run(40);
    const unheld = await unwired.run(12);

    // Assert
    should(ladderOf(unread)).eql([]);
    should(unheld.filter(entry => entry.endsWith(':unanswered'))[0]).equal('10:unanswered');
  });

  it('should release a ferret that declared a wait, went interactive, or needs input', async () => {
    // Arrange
    for (const override of [
      { waiting: true },
      { mode: 'interactive' as const },
      { turnState: 'needs-input' as const },
    ]) {
      const w = world({ interrupted: () => pressed() });
      w.targets = [target(override)];

      // Act
      const events = await w.tick();

      // Assert
      should(events.map(event => event.kind)).eql(['answered']);
    }
  });

  it('should keep watching a ferret whose turn is over: its own interrupt did that', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });
    w.targets = [target({ turnState: 'your-turn' })];

    // Act
    const events = await w.tick();

    // Assert
    should(events).eql([]);
  });

  it('should release a ferret that is no longer there, finished, or stopped by the owner', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed() });
    w.targets = [target({ status: 'stopped' })];

    // Act
    const stopped = await w.tick();
    w.targets = [];
    const gone = await w.tick();

    // Assert
    should(stopped).eql([{ sessionId: 's1', kind: 'answered' }]);
    should(gone).eql([{ sessionId: 's1', kind: 'answered' }]);
  });

  it('should release a ferret that was relaunched since the press', async () => {
    // Arrange
    const w = world({ interrupted: () => pressed(NOW - 60_000) });
    await w.tick();

    // Act
    w.monitor.launched('s1');
    const events = await w.tick();

    // Assert
    should(events.map(event => event.kind)).eql(['answered']);
  });

  it('should say nothing of a ferret whose stop is being settled: that is the ladder’s', async () => {
    // Arrange
    const w = world({ interrupted: () => new Map([['s1', { phase: 'stop-requested' as const }]]) });

    // Act
    const seen = await w.run(40);

    // Assert
    should(ladderOf(seen)).eql([]);
  });
});

describe('a fresh look, for the gate', () => {
  const sample = (overrides: Partial<LivenessSample> = {}): LivenessSample => ({
    paneHash: 'same',
    transcriptHash: 'same',
    subprocessAlive: false,
    model: { at: iso(NOW - 3_600_000) },
    ...overrides,
  });

  it('should show nothing for a ferret that is as quiet as the last tick saw it', async () => {
    const w = world();
    await w.tick();
    should(w.monitor.freshLife(target(), sample())).be.undefined();
  });

  it('should name why it cannot say: not watched yet, or not read', async () => {
    const w = world();
    should(w.monitor.freshLife(target(), sample())).equal('it has not been watched yet');
    await w.tick();
    should(w.monitor.freshLife(target(), sample({ model: undefined }))).equal(
      'its screen or transcript could not be read',
    );
    should(w.monitor.freshLife(target(), sample({ paneHash: undefined }))).equal(
      'its screen or transcript could not be read',
    );
  });

  it('should show a command, moved counters or a newer model event as life', async () => {
    const w = world();
    await w.tick();
    should(w.monitor.freshLife(target(), sample({ subprocessAlive: true }))).equal('a command is running under it');
    should(w.monitor.freshLife(target(), sample({ model: { at: iso(NOW) } }))).equal(
      'the model has written since it was last looked at',
    );
  });

  it('should show moved work counters as life', async () => {
    // Arrange: the last tick saw a counter
    const paned = (seconds: number): LivenessSample =>
      sample({ pane: `✻ Working… (${seconds}s · ↓ 1.0k tokens)`, paneHash: String(seconds) });
    const counted = new WardenLivenessMonitor(
      {
        targets: async () => [target()],
        sample: async () => paned(5),
        nowMs: () => NOW,
      },
      30,
    );
    await counted.tick({ nudgeAllowed: true });

    // Act / Assert
    should(counted.freshLife(target(), paned(9))).equal('its work counters moved');
  });

  it('should know whether a launch was announced since an instant', async () => {
    const w = world();
    should(w.monitor.launchedSince('s1', NOW - 1)).be.false();
    w.monitor.launched('s1');
    should(w.monitor.launchedSince('s1', NOW - 1)).be.true();
    should(w.monitor.launchedSince('s1', NOW + 1)).be.false();
  });
});

describe('where a ferret whose Escape was confirmed stands', () => {
  const at = iso(NOW);
  const track = (overrides: Partial<LivenessTrack> = {}): LivenessTrack => ({ ...startTrack(1, NOW), ...overrides });
  const sample = (model?: { at?: string }): LivenessSample => ({ ...(model === undefined ? {} : { model }) });

  it('should wait, and give up only after five minutes of valid observation', () => {
    should(lookAfterInterrupt(at, track(), sample(), 299_000)).equal('waiting');
    should(lookAfterInterrupt(at, track(), sample(), 300_000)).equal('unanswered');
  });

  it('should take the model writing after the press as an answer, from the sample or from what the track kept', () => {
    should(lookAfterInterrupt(at, track(), sample({ at: iso(NOW + 1_000) }), 0)).equal('answered');
    should(lookAfterInterrupt(at, track({ modelAt: iso(NOW + 1_000) }), sample(), 0)).equal('answered');
    should(lookAfterInterrupt(at, track({ modelAt: iso(NOW - 1_000) }), sample(), 0)).equal('waiting');
  });

  it('should take each work sign stamped after the press as an answer, and none stamped before it', () => {
    for (const field of ['lastTokenAdvanceAt', 'lastCounterAdvanceAt', 'lastSubprocessAt'] as const) {
      const stamped = (ms: number): LivenessTrack => track({ ledger: { [field]: iso(ms) } as LivenessTrack['ledger'] });
      should(lookAfterInterrupt(at, stamped(NOW + 1_000), sample(), 0)).equal('answered');
      should(lookAfterInterrupt(at, stamped(NOW - 1_000), sample(), 0)).equal('waiting');
    }
  });

  it('should not take the transcript growing as an answer: that is the interrupt’s own echo', () => {
    should(lookAfterInterrupt(at, track({ ledger: { lastTranscriptAt: iso(NOW + 5_000) } }), sample(), 300_000)).equal(
      'unanswered',
    );
  });

  it('should never give up on an instant it cannot read', () => {
    should(lookAfterInterrupt('not a date', track(), sample(), 900_000)).equal('waiting');
  });
});

describe('the end of a hang', () => {
  it('should measure no silence from before the ferret went on, for its track begins anew there', async () => {
    // Arrange
    let open: ReadonlyMap<string, InterruptWatch> = new Map([['s1', { phase: 'intended', at: iso(NOW) }]]);
    const w = world({ interrupted: () => open });
    await w.run(10);
    const during = w.monitor.observedSince('s1');

    // Act
    open = new Map();
    w.transcript = 'grown';
    const wentOn = w.now;
    await w.run(3);

    // Assert
    should([during, w.monitor.observedSince('s1')]).eql([iso(NOW), iso(wentOn)]);
  });
});
