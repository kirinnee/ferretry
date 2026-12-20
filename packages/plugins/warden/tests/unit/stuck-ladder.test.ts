import { describe, it } from 'bun:test';
import should from 'should';
import { withLaunch } from '../../daemon/lib/stuck-ladder-sweep.ts';
import { DEFAULT_WARDEN_CONFIG as BASE_CONFIG, type WardenConfig } from '../../contract/index.ts';
import {
  INTERRUPT_MESSAGE,
  type InterruptEpisode,
  LADDER_STOP_REASON,
  type LadderAct,
  type LadderEvent,
  type LeadOutcome,
  type LeadRequest,
  type WardenRuntimeState,
  WardenStuckLadder,
} from '../../daemon/lib/index.ts';

const DEFAULT_WARDEN_CONFIG = { ...BASE_CONFIG, mayActAlone: { ...BASE_CONFIG.mayActAlone, restart: false } };
const NOW = Date.parse('2026-12-18T18:00:00.000Z');
const MINUTE = 60_000;
const AT = '2026-12-18T18:00:00.000Z';

interface World {
  readonly ladder: () => WardenStuckLadder;
  /** The durable state document, as the ladder left it. */
  state: WardenRuntimeState;
  now: number;
  /** What was done, in order: `interrupt`, `say:<words>`, `stop:<reason>`. */
  readonly done: string[];
  /** The episode as it stood at the moment each side effect happened (what a crash there would have left). */
  readonly duringAct: Record<string, InterruptEpisode | undefined>;
  readonly told: LeadRequest[];
  readonly journal: string[];
  /** Every gate asked, in order: `<act>`. */
  readonly gated: LadderAct[];
  /** Why the gate refuses this act on its n-th asking (1-based), or nothing. */
  refuse: (act: LadderAct, nth: number) => string | undefined;
  launch: string | undefined;
  ended: 'ended' | 'live' | 'unknown';
  /** What the runner says: key pressed, withheld (Mailbox ok, `pressed: false`), or the call refused. */
  key: 'pressed' | 'withheld' | 'refused';
  failStop: boolean;
  refuseStop: boolean;
  failSay: boolean;
  /** What Mailbox said of the words: delivered, only queued, or that it has no receipt to give. */
  receipt: 'delivered' | 'queued' | 'none';
  lead: LeadOutcome;
}

function world(): World {
  const w: World = {
    state: {},
    now: NOW,
    done: [],
    duringAct: {},
    told: [],
    journal: [],
    gated: [],
    refuse: () => undefined,
    launch: 'L1',
    ended: 'ended',
    key: 'pressed',
    failStop: false,
    refuseStop: false,
    failSay: false,
    receipt: 'delivered',
    lead: 'lead',
    ladder: () =>
      new WardenStuckLadder({
        stopBaseline: async () => ({ count: 0, last: 'null' }),
        monotonicMs: () => w.now,
        remedies: {
          ...(w.receipt === 'none'
            ? {}
            : {
                nudgeReceipt: async (_id: string, words: string) => {
                  if (w.failSay) throw new Error('unreachable');
                  w.done.push(`say:${words}`);
                  return { delivered: w.receipt === 'delivered' };
                },
              }),
          interrupt: async () => {
            w.duringAct.interrupt = w.state.recoveryEpisodes?.f1;
            w.done.push('interrupt');
            if (w.key === 'refused') throw new Error('the interrupt was refused');
            return { pressed: w.key === 'pressed' };
          },
          stop: async (_id, reason) => {
            w.duringAct.stop = w.state.recoveryEpisodes?.f1;
            if (w.failStop) throw new Error('would not stop');
            w.done.push(`stop:${reason}`);
          },
        },
        present: async () => true,
        startCheck: async () => {
          throw Error('unexpected restart');
        },
        stopped: async () => (w.ended === 'ended' ? { state: 'stopped', cause: 'own-stop' } : { state: w.ended }),
        start: async () => {
          throw Error('unexpected resume');
        },
        stop: async (_id, reason) => {
          w.duringAct.stop = w.state.recoveryEpisodes?.f1;
          if (w.refuseStop) return false;
          if (w.failStop) throw Error('would not stop');
          w.done.push(`stop:${reason}`);
          return true;
        },
        gate: async (_id, act) => {
          w.gated.push(act);
          return w.refuse(act, w.gated.filter(asked => asked === act).length);
        },
        launch: async () => w.launch,

        lead: async request => {
          w.told.push(request);
          return w.lead;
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

const episode = (overrides: Partial<InterruptEpisode> = {}): InterruptEpisode => ({
  episode: AT,
  at: AT,
  launch: 'L1',
  phase: 'pressed',
  pressedAt: AT,
  messaged: 'delivered',
  attempts: 1,
  ...overrides,
});
/** A pressed episode whose words have no receipt written (a crash between the key and it, or an older record). */
const unwritten = (): InterruptEpisode => {
  const { messaged: _none, ...rest } = episode();
  return rest;
};
const withEpisode = (w: World, record: InterruptEpisode): void => {
  w.state = { recoveryEpisodes: { f1: record } };
};

describe('step 3: interrupt a ferret that did not answer a delivered nudge', () => {
  it('should write the intent, press Escape, confirm it, then say the words — once', async () => {
    // Arrange
    const w = world();

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.done).eql(['interrupt', `say:${INTERRUPT_MESSAGE}`]);
    should(w.state.recoveryEpisodes).eql({
      f1: {
        at: AT,
        episode: AT,
        launch: 'L1',
        phase: 'pressed',
        pressedAt: AT,
        lastActAt: AT,
        messaged: 'delivered',
        attempts: 1,
      },
    });
    should(w.told).eql([]);
    should(acts).eql(['interrupt:done']);
    should(INTERRUPT_MESSAGE).equal('You looked stuck. Resume, or retry the last step.');
  });

  it('should have only an INTENT on disk at the moment the key is pressed', async () => {
    // Arrange
    const w = world();

    // Act
    await pass(w, w.ladder(), [event('interrupt')]);

    // Assert: a crash at the key leaves this, which can never lead to a stop
    should(w.duringAct.interrupt).eql({ at: AT, episode: AT, launch: 'L1', phase: 'intended', attempts: 1 });
  });

  it('should ask the live gate before the key and again, after the intent is on disk, right before it', async () => {
    // Arrange
    const w = world();

    // Act
    await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.gated).eql(['interrupt', 'interrupt', 'message']);
  });

  it('should press nothing when the gate refuses before anything is written', async () => {
    // Arrange
    const w = world();
    w.refuse = () => 'it is in a wait';

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.done).eql([]);
    should(w.state.recoveryEpisodes).be.undefined();
    should(acts).eql(['interrupt:held']);
  });

  it('should press nothing, and keep no record, when the owner takes it BETWEEN the check and the key', async () => {
    // Arrange: the first look passes; a hold appears while the intent was being written
    const w = world();
    w.refuse = (act, nth) => (act === 'interrupt' && nth === 2 ? 'the owner took its terminal' : undefined);

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.done).eql([]);
    should(w.state.recoveryEpisodes).eql({});
    should(acts).eql(['interrupt:held']);
  });

  it('should not type the words when the gate refuses them after the key — the key stands', async () => {
    // Arrange
    const w = world();
    w.refuse = act => (act === 'message' ? 'a dialog came up' : undefined);

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.done).eql(['interrupt']);
    should(w.state.recoveryEpisodes?.f1?.phase).equal('pressed');
    should(acts).eql(['interrupt:done']);
  });

  it('should keep the key when the words cannot be typed after it, and say so', async () => {
    // Arrange
    const w = world();
    w.failSay = true;

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.state.recoveryEpisodes?.f1?.phase).equal('pressed');
    should(acts).eql(['interrupt:done']);
  });

  it('should tell the lead once, and NEVER stop, when the words were refused by the gate after the key', async () => {
    // Arrange: the owner opened its terminal between the key and the words
    const w = world();
    w.refuse = act => (act === 'message' ? 'someone has a terminal of it open' : undefined);
    const ladder = w.ladder();

    // Act: the key goes, then the monitor (which would count silence) says it is unanswered, again and again
    await pass(w, ladder, [event('interrupt')]);
    w.now += 6 * MINUTE;
    const later = [await pass(w, ladder, [event('unanswered')]), await pass(w, ladder, [event('unanswered')])];

    // Assert
    should(w.state.recoveryEpisodes?.f1).containDeep({ phase: 'pressed', messaged: 'undelivered', told: true });
    should(w.done).eql(['interrupt']);
    should(later).eql([[], []]);
    should(w.told).have.length(1);
    should(w.told[0]?.cause).eql({ kind: 'unanswered', stopped: false, wordsUndelivered: true });
  });

  it('should tell the lead once, and NEVER stop, when the words failed, were only queued, or have no receipt', async () => {
    for (const how of ['failed', 'queued', 'none'] as const) {
      // Arrange
      const w = world();
      w.failSay = how === 'failed';
      w.receipt = how === 'queued' ? 'queued' : how === 'none' ? 'none' : 'delivered';
      const ladder = w.ladder();

      // Act
      await pass(w, ladder, [event('interrupt')]);
      w.now += 6 * MINUTE;
      await pass(w, ladder, [event('unanswered')]);

      // Assert
      should(w.state.recoveryEpisodes?.f1).containDeep({ phase: 'pressed', messaged: 'undelivered', told: true });
      should(w.done.filter(done => done.startsWith('stop'))).eql([]);
      should(w.told).have.length(1);
    }
  });

  it('should never stop a pressed episode whose words have no delivered receipt, and tell the lead once', async () => {
    // Arrange: a record whose words were never confirmed (older, or a crash between the key and the receipt) — and kill is on
    for (const messaged of [undefined, 'undelivered' as const]) {
      const w = world();
      withEpisode(w, episode(messaged === undefined ? { messaged: undefined } : { messaged }));
      const record = w.state.recoveryEpisodes?.f1;
      if (record !== undefined && messaged === undefined) delete (record as { messaged?: string }).messaged;
      const ladder = w.ladder();

      // Act
      const first = await pass(w, ladder, [event('unanswered')]);
      const second = await pass(w, ladder, [event('unanswered')]);

      // Assert
      should([first, second]).eql([[], []]);
      should(w.done).eql([]);
      should(w.told).have.length(1);
      should(w.told[0]?.cause).eql({ kind: 'unanswered', stopped: false, wordsUndelivered: true });
    }
  });

  it('should not stop on an unanswered event even while the lead cannot yet be told that the words never arrived', async () => {
    // Arrange: nobody could be told, so the episode is still owing a notice when the monitor's event arrives
    const w = world();
    withEpisode(w, unwritten());
    w.lead = 'unsent';

    // Act
    const acts = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(acts).eql([]);
    should(w.done).eql([]);
    should(w.told.length).be.above(0);
  });

  it('should tell the lead of words that were never confirmed after a crash, retry an unsent notice, and wait while the Warden is off', async () => {
    // Arrange: pressed, no receipt written, nobody told
    const w = world();
    withEpisode(w, unwritten());
    w.lead = 'unsent';
    const ladder = w.ladder();

    // Act
    await pass(w, ladder, [], config(true, true, false));
    const off = w.told.length;
    await pass(w, ladder, []);
    const unsent = w.state.recoveryEpisodes?.f1?.told;
    w.lead = 'lead';
    await pass(w, ladder, []);
    await pass(w, ladder, []);

    // Assert
    should(off).equal(0);
    should(unsent).be.undefined();
    should(w.state.recoveryEpisodes?.f1?.told).be.true();
    should(w.told).have.length(2);
    should(w.done).eql([]);
  });

  it('should refuse the whole step when its launch cannot be told', async () => {
    // Arrange
    const w = world();
    w.launch = undefined;

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.done).eql([]);
    should(acts).eql(['interrupt:held']);
  });

  it('should leave the intent standing, never a pressed one, when Mailbox says ok but pressed nothing', async () => {
    // Arrange: a permission dialog is on screen, so the runner withheld the key
    const w = world();
    w.key = 'withheld';

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);
    const stop = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(w.done).eql(['interrupt']);
    should(w.state.recoveryEpisodes?.f1?.phase).equal('intended');
    should(acts).eql(['interrupt:failed']);
    should(stop).eql([]);
    should(w.done.some(step => step.startsWith('stop'))).be.false();
  });

  it('should leave the intent standing when the interrupt itself is refused', async () => {
    // Arrange
    const w = world();
    w.key = 'refused';

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(acts).eql(['interrupt:failed']);
    should(w.state.recoveryEpisodes?.f1?.phase).equal('intended');
  });

  it('should never stop after a crash in the gap between the intent and the key', async () => {
    // Arrange: the daemon died with the intent written and no key pressed
    const w = world();
    withEpisode(w, { episode: AT, at: AT, launch: 'L1', phase: 'intended', attempts: 1 });

    // Act: a restarted ladder is told the ferret stayed silent
    const acts = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(acts).eql([]);
    should(w.done).eql([]);
  });

  it('should spend its one resume intent even when Escape is unconfirmed, and tell the lead once', async () => {
    // Arrange
    const w = world();
    w.key = 'withheld';
    const ladder = w.ladder();
    await pass(w, ladder, [event('interrupt')]);

    // Act: too soon, then a later tick, then a third try
    w.now += 1 * MINUTE;
    const soon = await pass(w, ladder, [event('interrupt')]);
    w.now += 6 * MINUTE;
    const retried = await pass(w, ladder, [event('interrupt')]);
    w.now += 6 * MINUTE;
    const third = await pass(w, ladder, [event('interrupt')]);
    const again = await pass(w, ladder, [event('interrupt')]);

    // Assert
    should(soon).eql([]);
    should(retried).eql([]);
    should(w.done.filter(step => step === 'interrupt')).have.length(1);
    should(third).eql([]);
    should(again).eql([]);
    should(w.told).have.length(1);
    should(w.told[0]?.cause).eql({ kind: 'unanswered', stopped: false, unconfirmed: true });
    should(w.state.recoveryEpisodes?.f1?.told).be.true();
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
    await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(w.done).eql([]);
  });

  it('should drop an episode that belongs to another launch: a same-id relaunch while it waited', async () => {
    // Arrange: the ferret was relaunched (L2) since the Escape on L1
    const w = world();
    withEpisode(w, episode());
    w.launch = 'L2';

    // Act
    const acts = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(acts).eql([]);
    should(w.done).eql([]);
    should(w.state.recoveryEpisodes).eql({});
  });

  it('should keep an episode whose launch cannot be told right now', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());
    w.launch = undefined;

    // Act
    await pass(w, w.ladder(), []);

    // Assert
    should(w.state.recoveryEpisodes?.f1?.phase).equal('pressed');
  });

  it('should do nothing where the Warden is off or may not nudge', async () => {
    // Arrange
    const w = world();

    // Act
    const off = await pass(w, w.ladder(), [event('interrupt')], config(true, true, false));
    const noNudge = await pass(w, w.ladder(), [event('interrupt')], config(true, false));

    // Assert
    should([off, noNudge, w.done]).eql([[], [], []]);
  });

  it('should not retry an act a refusal paused, until the pause is over', async () => {
    // Arrange
    const w = world();
    w.refuse = () => 'held';
    const ladder = w.ladder();
    await pass(w, ladder, [event('interrupt')]);
    w.refuse = () => undefined;

    // Act
    const paused = await pass(w, ladder, [event('interrupt')]);
    w.now += 6 * MINUTE;
    const after = await pass(w, ladder, [event('interrupt')]);

    // Assert
    should(paused).eql([]);
    should(after).eql(['interrupt:done']);
  });
});

describe('step 4: stop a ferret that did not answer a CONFIRMED interrupt', () => {
  it('should write stop-requested before the stop and stopped after it, and tell the lead once', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());

    // Act
    const acts = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(w.done).eql([`stop:${LADDER_STOP_REASON}`]);
    should(w.duringAct.stop?.phase).equal('stop-requested');
    should(w.state.recoveryEpisodes?.f1).containDeep({ phase: 'stopped', told: true });
    should(acts).eql(['stop:done']);
    should(w.told).have.length(1);
    should(w.told[0]).containDeep({ sessionId: 'f1', cause: { kind: 'unanswered', stopped: true } });
  });

  it('should ask the live gate before the stop, and again once stop-requested is on disk', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());

    // Act
    await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(w.gated).eql(['stop', 'stop']);
  });

  it('should not stop when the gate refuses — a hold taken between the check and the stop', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());
    w.refuse = (_act, nth) => (nth === 2 ? 'the owner took its browser' : undefined);

    // Act
    const acts = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(w.done).eql([]);
    should(w.state.recoveryEpisodes?.f1?.phase).equal('pressed');
    should(acts).eql(['stop:held']);
  });

  it('should not stop when the gate refuses at once', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());
    w.refuse = () => 'it declared long work';

    // Act
    const acts = await pass(w, w.ladder(), [event('unanswered')]);

    // Assert
    should(acts).eql(['stop:held']);
    should(w.done).eql([]);
  });

  it('should never stop an intended-only episode, and never one whose phase is not pressed', async () => {
    // Arrange / Act / Assert
    for (const phase of ['intended', 'stop-requested', 'stopped'] as const) {
      const w = world();
      withEpisode(w, episode({ phase, told: true }));
      w.ended = 'unknown';
      const acts = await pass(w, w.ladder(), [event('unanswered')]);
      should(acts).eql([]);
      should(w.done).eql([]);
    }
  });

  it('should only tell the lead, once, and never stop, when mayActAlone.kill is off', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());
    const ladder = w.ladder();

    // Act
    await pass(w, ladder, [event('unanswered')], config(false));
    await pass(w, ladder, [event('unanswered')], config(false));

    // Assert
    should(w.done).eql([]);
    should(w.told).have.length(1);
    should(w.told[0]?.cause).eql({ kind: 'unanswered', stopped: false });
    should(w.state.recoveryEpisodes?.f1?.told).be.true();
  });

  it('should tell a kill-off episode once across restarts, whatever the teller has forgotten', async () => {
    // Arrange: told, then the daemon restarts (a new ladder), then the teller's own receipts have expired (it would tell again)
    const w = world();
    withEpisode(w, episode());
    await pass(w, w.ladder(), [event('unanswered')], config(false));
    w.lead = 'lead';

    // Act
    await pass(w, w.ladder(), [event('unanswered')], config(false));
    await pass(w, w.ladder(), [event('unanswered')], config(false));

    // Assert
    should(w.told).have.length(1);
  });

  it('should retry telling a lead who could not be reached, and stop telling once it is told', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());
    w.lead = 'unsent';
    const ladder = w.ladder();
    await pass(w, ladder, [event('unanswered')]);
    should(w.state.recoveryEpisodes?.f1).containDeep({ phase: 'stopped' });
    should(w.state.recoveryEpisodes?.f1?.told).be.undefined();

    // Act: the next passes, even with no news, settle what is owed
    w.lead = 'lead';
    await pass(w, ladder, []);
    await pass(w, ladder, []);

    // Assert
    should(w.state.recoveryEpisodes?.f1?.told).be.true();
    should(w.told).have.length(2);
    should(w.done).eql([`stop:${LADDER_STOP_REASON}`]);
  });

  it('should tell the lead exactly once for a saved stop with confirmed own-cause proof', async () => {
    // Arrange: the stop was asked for and the daemon died before it wrote "stopped" — only stop-requested is on disk
    const w = world();
    withEpisode(w, episode({ phase: 'stop-requested' }));
    w.ended = 'ended';

    // Act
    const acts = await pass(w, w.ladder(), []);
    await pass(w, w.ladder(), []);

    // Assert
    should(w.state.recoveryEpisodes?.f1).containDeep({ phase: 'stopped', told: true });
    should(w.told).have.length(1);
    should(w.told[0]?.cause).eql({ kind: 'unanswered', stopped: true });
    should(acts).eql(['stop:done']);
    should(w.done).eql([]);
  });

  it('should leave an unconfirmed live stop unresolved and tell the lead once', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode({ phase: 'stop-requested' }));
    w.ended = 'live';

    // Act
    await pass(w, w.ladder(), []);

    // Assert
    should(w.state.recoveryEpisodes?.f1).containDeep({ phase: 'stop-requested', told: true });
    should(w.told).have.length(1);
    should(w.told[0]?.cause).containDeep({ kind: 'unanswered', stopped: false, stopUnknown: true });
  });

  it('should leave a stop it cannot read about as it was', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode({ phase: 'stop-requested' }));
    w.ended = 'unknown';

    // Act
    await pass(w, w.ladder(), []);

    // Assert
    should(w.state.recoveryEpisodes?.f1?.phase).equal('stop-requested');
  });

  it('should keep a stopped episode until the lead is told, even when the monitor says the ferret is gone', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode({ phase: 'stopped' }));
    w.lead = 'unsent';

    // Act
    await pass(w, w.ladder(), [event('answered')]);

    // Assert
    should(w.state.recoveryEpisodes?.f1?.phase).equal('stopped');
  });

  it('should count refused stops, and give up with a message to the lead after the second', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());
    w.refuseStop = true;
    const ladder = w.ladder();

    // Act
    const first = await pass(w, ladder, [event('unanswered')]);
    w.now += 6 * MINUTE;
    const second = await pass(w, ladder, [event('unanswered')]);
    w.now += 6 * MINUTE;
    const third = await pass(w, ladder, [event('unanswered')]);

    // Assert
    should([first, second, third]).eql([['stop:held'], ['stop:held'], []]);
    should(w.state.recoveryEpisodes?.f1).containDeep({ phase: 'pressed', stopAttempts: 2, told: true });
    should(w.told[0]?.cause).eql({ kind: 'unanswered', stopped: false });
    should(w.told).have.length(1);
  });

  it('should let a ferret revived on a new launch be laddered again once its stopped episode was told', async () => {
    // Arrange: stopped on L1 and the lead was told; the owner revived it, so it is on L2 now
    const w = world();
    withEpisode(w, episode({ phase: 'stopped', told: true, stopResult: 'Stopped.' }));
    w.launch = 'L2';
    w.state = withLaunch(w.state, 'f1');

    // Act
    const acts = await pass(w, w.ladder(), [event('interrupt')]);

    // Assert
    should(acts).eql(['interrupt:done']);
    should(w.state.recoveryEpisodes?.f1).containDeep({ launch: 'L2', phase: 'pressed', messaged: 'delivered' });
    should(w.state.recoveryEpisodes?.f1?.told).be.undefined();
  });

  it('should keep a stopped episode on the SAME launch, or one the lead was not yet told of, or one whose launch cannot be told', async () => {
    // Arrange / Act / Assert
    const cases: [InterruptEpisode, string | undefined][] = [
      [episode({ phase: 'stopped', told: true }), 'L1'],
      [episode({ phase: 'stopped' }), 'L2'],
      [episode({ phase: 'stopped', told: true }), undefined],
    ];
    for (const [record, launch] of cases) {
      const w = world();
      withEpisode(w, record);
      w.launch = launch;
      w.lead = 'unsent';
      await pass(w, w.ladder(), [event('interrupt')]);
      should(w.state.recoveryEpisodes?.f1?.phase).equal('stopped');
      should(w.done).eql([]);
    }
  });

  it('should do nothing at all where the Warden is off', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode({ phase: 'stopped' }));

    // Act
    const acts = await pass(w, w.ladder(), [event('unanswered')], config(true, true, false));

    // Assert
    should(acts).eql([]);
    should(w.told).eql([]);
  });

  it('should never enter for a ferret the owner stopped: no record, no stop', async () => {
    // Arrange: the monitor reports a ferret that is gone as answered, and nothing else
    const w = world();

    // Act
    const acts = await pass(w, w.ladder(), [event('answered'), event('unanswered')]);

    // Assert
    should(acts).eql([]);
    should(w.done).eql([]);
  });

  it('should tell a ferret with no lead to the owner and leave one that answered alone', async () => {
    // Arrange
    const w = world();
    withEpisode(w, episode());

    // Act
    const answered = await pass(w, w.ladder(), [event('answered')]);

    // Assert
    should(answered).eql([]);
    should(w.state.recoveryEpisodes).eql({});
    should(w.told).eql([]);
  });
});
