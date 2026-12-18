import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../contract/index.ts';
import {
  INTERRUPT_MESSAGE,
  LADDER_STOP_REASON,
  type LeadRequest,
  type LadderEvent,
  type WardenRuntimeState,
  WardenStuckLadder,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-12-18T18:00:00.000Z');
const MINUTE = 60_000;

interface World {
  readonly ladder: () => WardenStuckLadder;
  /** The durable state document, as the ladder left it. */
  state: WardenRuntimeState;
  now: number;
  /** What was done, in order: `interrupt`, `say:<words>`, `stop:<reason>`. */
  readonly done: string[];
  readonly told: LeadRequest[];
  readonly journal: string[];
  /** The ferret is still working (the owner has not stopped it). */
  working: boolean;
  /** Why the owner holds the ferret, or nothing. */
  hold: string | undefined;
  failInterrupt: boolean;
  failStop: boolean;
  failSay: boolean;
}

function world(): World {
  const w: World = {
    state: {},
    now: NOW,
    done: [],
    told: [],
    journal: [],
    working: true,
    hold: undefined,
    failInterrupt: false,
    failStop: false,
    failSay: false,
    ladder: () =>
      new WardenStuckLadder({
        remedies: {
          interrupt: async () => {
            if (w.failInterrupt) throw new Error('no pane');
            w.done.push('interrupt');
          },
          nudge: async (_id, words) => {
            if (w.failSay) throw new Error('unreachable');
            w.done.push(`say:${words}`);
          },
          stop: async (_id, reason) => {
            if (w.failStop) throw new Error('would not stop');
            w.done.push(`stop:${reason}`);
          },
        },
        ownerHold: async () => w.hold,
        working: async () => w.working,
        lead: async request => {
          w.told.push(request);
          return 'lead';
        },
        journal: { record: type => void w.journal.push(type) },
        nowMs: () => w.now,
      }),
  };
  return w;
}

const config = (kill = true, nudge = true, enabled = true): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  enabled,
  mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, kill, nudge },
});

const event = (kind: LadderEvent['kind'], sessionId = 'f1'): LadderEvent => ({ sessionId, kind });

/** Runs events through a ladder and keeps the state it left, as the sweep would. */
async function pass(
  w: World,
  ladder: WardenStuckLadder,
  events: readonly LadderEvent[],
  cfg = config(),
): Promise<readonly string[]> {
  const result = await ladder.run(events, cfg, w.state, async next => {
    w.state = next;
  });
  w.state = result.state;
  return result.acts.map(act => `${act.action}:${act.outcome}`);
}

describe('step 3: interrupt a ferret that did not answer the nudge', () => {
  it('should press Escape, say the words and write interruptedAt, once', async () => {
    // Arrange
    const w = world();

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.done).eql(['interrupt', `say:${INTERRUPT_MESSAGE}`]);
    should(w.state.interrupted).eql({ f1: { at: '2026-12-18T18:00:00.000Z' } });
    should(acts).eql(['interrupt:done']);
    should(INTERRUPT_MESSAGE).equal('You looked stuck. Resume, or retry the last step.');
  });

  it('should not interrupt a ferret it already interrupted, however often it is asked', async () => {
    // Arrange
    const w = world();
    const ladder = w.ladder();
    await pass(w, ladder, [event('interrupt')]);
    w.done.length = 0;

    // Act
    const again = await pass(w, ladder, [event('interrupt'), event('interrupt')]);

    // Assert
    should(again).eql([]);
    should(w.done).eql([]);
  });

  it('should not interrupt after a daemon restart: the record is durable and the new ladder reads it', async () => {
    // Arrange
    const w = world();
    await pass(w, w.ladder(), [event('interrupt')]);
    w.done.length = 0;

    // Act
    const restarted = w.ladder();
    await pass(w, restarted, [event('interrupt')]);

    // Assert
    should(w.done).eql([]);
  });

  it('should refuse where the owner holds the ferret, write nothing, and say so once per pause', async () => {
    // Arrange
    const w = world();
    w.hold = 'it has an input open for the owner';
    const ladder = w.ladder();

    // Act
    const first = await pass(w, ladder, [event('interrupt')]);
    const second = await pass(w, ladder, [event('interrupt')]);

    // Assert
    should(first).eql(['interrupt:held']);
    should(second).eql([]);
    should(w.done).eql([]);
    should(w.state.interrupted).be.undefined();
    should(w.journal).eql(['fleet.warden_ladder_held']);
  });

  it('should try again once the pause is over and the owner has let go', async () => {
    // Arrange
    const w = world();
    w.hold = 'a dialog';
    const ladder = w.ladder();
    await pass(w, ladder, [event('interrupt')]);
    w.hold = undefined;
    w.now += 6 * MINUTE;

    // Act
    const acts = await pass(w, ladder, [event('interrupt')]);

    // Assert
    should(acts).eql(['interrupt:done']);
  });

  it('should refuse when whether the owner holds it cannot be read (fails closed)', async () => {
    // Arrange
    const w = world();
    const ladder = new WardenStuckLadder({
      remedies: {
        interrupt: async () => void w.done.push('interrupt'),
        nudge: async () => undefined,
        stop: async () => undefined,
      },
      ownerHold: async () => {
        throw new Error('no answer');
      },
      working: async () => true,
      lead: async () => 'lead',
      journal: { record: () => undefined },
      nowMs: () => w.now,
    });

    // Act
    const acts = await pass(w, ladder, [event('interrupt')]);

    // Assert
    should(acts).eql(['interrupt:held']);
    should(w.done).eql([]);
  });

  it('should leave a ferret that is no longer working alone (the owner stopped it)', async () => {
    // Arrange
    const w = world();
    w.working = false;

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(acts).eql([]);
    should(w.done).eql([]);
    should(w.state.interrupted).be.undefined();
  });

  it('should leave a ferret alone when the working check cannot be made', async () => {
    // Arrange
    const w = world();
    const ladder = new WardenStuckLadder({
      remedies: {
        interrupt: async () => void w.done.push('interrupt'),
        nudge: async () => undefined,
        stop: async () => undefined,
      },
      ownerHold: async () => undefined,
      working: async () => {
        throw new Error('fleet unreadable');
      },
      lead: async () => 'lead',
      journal: { record: () => undefined },
      nowMs: () => w.now,
    });

    // Act
    await pass(w, ladder, [event('interrupt')]);

    // Assert
    should(w.done).eql([]);
  });

  it('should take the record back when the interrupt fails, so no stop can follow it', async () => {
    // Arrange
    const w = world();
    w.failInterrupt = true;
    const ladder = w.ladder();

    // Act
    const acts = await pass(w, ladder, [event('interrupt')]);
    w.state = { ...w.state };
    const later = await pass(w, ladder, [event('unanswered')]);

    // Assert
    should(acts).eql(['interrupt:failed']);
    should(w.state.interrupted ?? {}).eql({});
    should(later).eql([]);
    should(w.done).eql([]);
    should(w.told).eql([]);
  });

  it('should keep the ladder when only its words could not be typed', async () => {
    // Arrange
    const w = world();
    w.failSay = true;

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(acts).eql(['interrupt:done']);
    should(w.state.interrupted).have.property('f1');
  });

  it('should do nothing at all while the Warden is off or may not nudge alone', async () => {
    // Arrange
    const w = world();

    // Act
    await pass(w, w.ladder(), [event('interrupt')], config(true, true, false));
    await pass(w, w.ladder(), [event('interrupt')], config(true, false));

    // Assert
    should(w.done).eql([]);
    should(w.state.interrupted).be.undefined();
  });
});

describe('step 4: stop a ferret that did not answer the interrupt', () => {
  const interrupted = (w: World): void => {
    w.state = { interrupted: { f1: { at: '2026-12-18T17:54:00.000Z' } } };
  };

  it('should stop it with the reason, list the stop and tell its lead once', async () => {
    // Arrange
    const w = world();
    interrupted(w);
    const ladder = w.ladder();

    // Act
    const acts = await pass(w, ladder, [event('unanswered')]);
    await pass(w, ladder, [event('unanswered')]);

    // Assert
    should(acts).eql(['stop:done']);
    should(w.done).eql([`stop:${LADDER_STOP_REASON}`]);
    should(LADDER_STOP_REASON).equal('no answer after a nudge and an interrupt');
    should(w.told).have.length(1);
    should(w.told[0]).eql({
      sessionId: 'f1',
      causeKey: 'unanswered:2026-12-18T17:54:00.000Z',
      cause: { kind: 'unanswered', stopped: true },
    });
  });

  it('should only tell the lead, and never stop, when mayActAlone.kill is off', async () => {
    // Arrange
    const w = world();
    interrupted(w);
    const ladder = w.ladder();

    // Act
    const acts = await pass(w, ladder, [event('unanswered')], config(false));
    await pass(w, ladder, [event('unanswered')], config(false));

    // Assert
    should(acts).eql([]);
    should(w.done).eql([]);
    should(w.told).eql([
      {
        sessionId: 'f1',
        causeKey: 'unanswered:2026-12-18T17:54:00.000Z',
        cause: { kind: 'unanswered', stopped: false },
      },
    ]);
  });

  it('should not stop it while the owner holds it, and not tell the lead it was stopped', async () => {
    // Arrange
    const w = world();
    interrupted(w);
    w.hold = 'it is waiting on a permission prompt';

    // Act
    const acts = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(acts).eql(['stop:held']);
    should(w.done).eql([]);
    should(w.told).eql([]);
  });

  it('should never stop a ferret the owner has stopped since', async () => {
    // Arrange
    const w = world();
    interrupted(w);
    w.working = false;

    // Act
    const acts = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(acts).eql([]);
    should(w.done).eql([]);
    should(w.told).eql([]);
  });

  it('should list a stop that did not take, tell nobody, and try again after a pause', async () => {
    // Arrange
    const w = world();
    interrupted(w);
    w.failStop = true;
    const ladder = w.ladder();

    // Act
    const failed = await pass(w, ladder, [event('unanswered')]);
    const paused = await pass(w, ladder, [event('unanswered')]);
    w.failStop = false;
    w.now += 6 * MINUTE;
    const retried = await pass(w, ladder, [event('unanswered')]);

    // Assert
    should(failed).eql(['stop:failed']);
    should(paused).eql([]);
    should(retried).eql(['stop:done']);
    should(w.told).have.length(1);
  });

  it('should tell again next time when the teller could not send', async () => {
    // Arrange
    const w = world();
    interrupted(w);
    let outcome: 'unsent' | 'lead' = 'unsent';
    const ladder = new WardenStuckLadder({
      remedies: { interrupt: async () => undefined, nudge: async () => undefined, stop: async () => undefined },
      ownerHold: async () => undefined,
      working: async () => true,
      lead: async request => {
        w.told.push(request);
        return outcome;
      },
      journal: { record: () => undefined },
      nowMs: () => w.now,
    });

    // Act
    await pass(w, ladder, [event('unanswered')], config(false));
    outcome = 'lead';
    await pass(w, ladder, [event('unanswered')], config(false));
    await pass(w, ladder, [event('unanswered')], config(false));

    // Assert
    should(w.told).have.length(2);
  });

  it('should not tell when the teller throws, and not throw itself', async () => {
    // Arrange
    const w = world();
    interrupted(w);
    const ladder = new WardenStuckLadder({
      remedies: { interrupt: async () => undefined, nudge: async () => undefined, stop: async () => undefined },
      ownerHold: async () => undefined,
      working: async () => true,
      lead: async () => {
        throw new Error('teller down');
      },
      journal: { record: () => undefined },
      nowMs: () => w.now,
    });

    // Act
    const acts = await pass(w, ladder, [event('unanswered')]);

    // Assert
    should(acts).eql(['stop:done']);
  });

  it('should do nothing for a ferret with no record, or while the Warden is off', async () => {
    // Arrange
    const w = world();

    // Act
    const none = await pass(w, w.ladder(), [event('unanswered')]);
    interrupted(w);
    const off = await pass(w, w.ladder(), [event('unanswered')], config(true, true, false));

    // Assert
    should(none).eql([]);
    should(off).eql([]);
    should(w.done).eql([]);
  });

  it('should stop once across a restart between step 3 and step 4, and never interrupt again', async () => {
    // Arrange
    const w = world();
    await pass(w, w.ladder(), [event('interrupt')]);
    w.done.length = 0;
    w.now += 6 * MINUTE;

    // Act
    const restarted = w.ladder();
    await pass(w, restarted, [event('interrupt')]);
    const acts = await pass(w, restarted, [event('unanswered')]);

    // Assert
    should(acts).eql(['stop:done']);
    should(w.done).eql([`stop:${LADDER_STOP_REASON}`]);
    should(w.told).have.length(1);
  });
});

describe('an answer ends the ladder', () => {
  it('should forget the record when a strong life sign came back, so a later episode starts again at step 1', async () => {
    // Arrange
    const w = world();
    const ladder = w.ladder();
    await pass(w, ladder, [event('interrupt')]);
    w.done.length = 0;

    // Act
    await pass(w, ladder, [event('answered')]);
    await pass(w, ladder, [event('interrupt')]);

    // Assert
    should(w.done).eql(['interrupt', `say:${INTERRUPT_MESSAGE}`]);
  });

  it('should write nothing for a ferret with no record', async () => {
    // Arrange
    const w = world();
    let writes = 0;

    // Act
    await w.ladder().run([event('answered')], config(), {}, async () => {
      writes += 1;
    });

    // Assert
    should(writes).equal(0);
  });
});
