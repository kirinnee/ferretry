import { describe, it } from 'bun:test';
import should from 'should';
import {
  nextLookDelayMs,
  PacedTurnWatcher,
  type PacedTurnPorts,
  TURN_WATCH_QUIET_MAX_MS,
} from '../../../../../daemon/lib/session/observer/turn-watch.ts';
import type { TurnFacts, TurnStateChange } from '../../../../../daemon/lib/session/observer/turn.ts';
import { TURN_WATCH_INTERVAL_MS, type TurnPaneEvidence } from '../../../../../daemon/lib/session/peers/turn.ts';
import type { TranscriptEvent } from '../../../../../daemon/lib/session/peers/transcript.ts';
import { parseSessionId, type SessionId } from '../../../../../daemon/lib/session-id.ts';

const T0 = Date.parse('2026-11-08T10:00:00.000Z');
const IDLE: TurnPaneEvidence = { working: false, atPrompt: true, permission: false, frame: 'idle' };
/** A transcript whose newest record is the agent mid-turn: the record the pane's idle prompt disagrees with. */
const MID_TURN: readonly TranscriptEvent[] = [
  { kind: 'reasoning', harness: 'claude', role: 'assistant', text: '', format: 'thinking' },
];
const DRAWING = (n: number): TurnPaneEvidence => ({
  working: true,
  atPrompt: false,
  permission: false,
  frame: `w${n}`,
});

/** A fleet in memory: facts per session, the pane each shows, a clock the test moves, and what was looked at. */
function fleet(
  ids: readonly string[],
  facts: TurnFacts = { status: 'running', turn: 1, turnState: 'your-turn' },
  /** Whether the host answers the `turn.question-open` probe at all (a host with no Conversation does not). */
  withProbe = false,
) {
  let nowMs = T0;
  const state = new Map<SessionId, TurnFacts>(ids.map(id => [parseSessionId(id), facts]));
  const panes = new Map<SessionId, TurnPaneEvidence | undefined>();
  const transcripts = new Map<SessionId, readonly TranscriptEvent[] | undefined>();
  const looked: SessionId[] = [];
  const recorded: { readonly id: SessionId; readonly change: TurnStateChange }[] = [];
  const failed: SessionId[] = [];
  /** The sessions whose owner stores an open question, the ones the probe throws for, and each time it was asked. */
  const open = new Set<SessionId>();
  const unreadable = new Set<SessionId>();
  const asked: SessionId[] = [];
  let yields = 0;
  /** The second each pane last drew, and who was asked about in each asking; `undefined`: the host cannot say. */
  let drew: Map<SessionId, number> | 'silent' | 'broken' | undefined;
  const drewAsked: (readonly SessionId[])[] = [];
  /** The next answer which panes drew waits for this. */
  let answerGate: Promise<void> | undefined;
  const broken = new Set<SessionId>();
  /** A session whose writer throws a failure carrying this key (a damaged document, named by its damage). */
  const damaged = new Map<SessionId, string>();
  /** The next look waits for this before it answers (a look in flight). */
  let gate: Promise<void> | undefined;
  const ports: PacedTurnPorts = {
    sessions: async () => [...state].map(([id, each]) => ({ id, state: each })),
    transcript: async id => transcripts.get(id),
    pane: async id => {
      looked.push(id);
      const waiting = gate;
      gate = undefined;
      await waiting;
      if (broken.has(id)) throw new Error('the pane could not be read');
      return panes.has(id) ? panes.get(id) : IDLE;
    },
    record: async (id, change) => {
      const damage = damaged.get(id);
      if (damage !== undefined) throw Object.assign(new Error('the document is damaged'), { damage });
      recorded.push({ id, change });
      state.set(id, { ...(state.get(id) as TurnFacts), turnState: change.to });
      return true;
    },
    clock: { now: () => new Date(nowMs).toISOString() },
    ...(withProbe
      ? {
          questionOpen: async (id: SessionId) => {
            asked.push(id);
            if (unreadable.has(id)) throw new Error('the question could not be read');
            return open.has(id);
          },
        }
      : {}),
    yieldToLoop: async () => {
      yields += 1;
    },
    drewAt: async ids => {
      drewAsked.push(ids);
      const waiting = answerGate;
      answerGate = undefined;
      await waiting;
      if (drew === 'broken') throw new Error('nobody can say who drew');
      return drew === 'silent' ? undefined : drew;
    },
    failed: id => void failed.push(id),
    failureKey: error => (error as { damage?: string }).damage,
  };
  const watcher = new PacedTurnWatcher(ports);
  const tick = async () => {
    const report = await watcher.tick();
    nowMs += TURN_WATCH_INTERVAL_MS;
    return report;
  };
  return {
    watcher,
    tick,
    state,
    panes,
    transcripts,
    looked,
    recorded,
    failed,
    open,
    unreadable,
    asked,
    broken,
    damaged,
    drewAsked,
    /** The pane draws now (`frame`), `afterMs` into the running tick, and the host knows its second. */
    draw: (id: SessionId, evidence: TurnPaneEvidence, afterMs = 0) => {
      panes.set(id, evidence);
      if (!(drew instanceof Map)) drew = new Map();
      drew.set(id, Math.floor((nowMs + afterMs) / 1_000));
    },
    /** Holds the next answer which panes drew until the answer is called. */
    holdNextAnswer: () => {
      let release = () => {};
      answerGate = new Promise<void>(resolve => (release = resolve));
      return () => release();
    },
    drewIs: (next: 'silent' | 'broken') => {
      drew = next;
    },
    /** Holds the next look open until the answer is called. */
    holdNextLook: () => {
      let release = () => {};
      gate = new Promise<void>(resolve => (release = resolve));
      return () => release();
    },
    yields: () => yields,
    id: (raw: string) => parseSessionId(raw),
  };
}

describe('nextLookDelayMs (RULING #44 idle back-off)', () => {
  it('should lengthen a quiet pane one tick at a time up to 10 s, and go back to 2 s on any change', () => {
    // Arrange
    const quiet: number[] = [];
    let delay = TURN_WATCH_INTERVAL_MS;

    // Act
    for (let index = 0; index < 6; index += 1) {
      delay = nextLookDelayMs(delay, true);
      quiet.push(delay);
    }
    const moved = nextLookDelayMs(TURN_WATCH_QUIET_MAX_MS, false);

    // Assert
    should(quiet).deepEqual([4_000, 6_000, 8_000, 10_000, 10_000, 10_000]);
    should(moved).equal(2_000);
  });
});

describe('PacedTurnWatcher', () => {
  it('should record needs-input while the host says a question is open, and working again once it is answered', async () => {
    // Arrange: the pane draws and the transcript says mid-turn, which alone reads as working (the question form is no permission prompt).
    const subject = fleet(['asks-1'], { status: 'running', turn: 1, turnState: 'working' }, true);
    const id = subject.id('asks-1');
    subject.transcripts.set(id, MID_TURN);
    subject.panes.set(id, DRAWING(1));

    // Act
    subject.open.add(id);
    const opened = await subject.tick();
    subject.open.delete(id);
    const answered = await subject.tick();

    // Assert
    should(opened.changed.get(id)).containEql({ from: 'working', to: 'needs-input' });
    should(answered.changed.get(id)).containEql({ from: 'needs-input', to: 'working' });
  });

  it('should ask the probe once per look, and not at all for a session that is not live', async () => {
    // Arrange
    const live = fleet(['live-1'], { status: 'running', turn: 1, turnState: 'working' }, true);
    const gone = fleet(['gone-1'], { status: 'stopped', turn: 1 }, true);

    // Act
    await live.tick();
    await gone.tick();

    // Assert
    should(live.asked).deepEqual([live.id('live-1')]);
    should(gone.asked).deepEqual([]);
  });

  it('should decide as before when the probe throws, and when the host has no probe', async () => {
    // Arrange
    const throwing = fleet(['broken-1'], { status: 'running', turn: 1, turnState: 'your-turn' }, true);
    throwing.unreadable.add(throwing.id('broken-1'));
    const absent = fleet(['bare-1'], { status: 'running', turn: 1, turnState: 'your-turn' });

    // Act
    const first = await throwing.tick();
    const second = await absent.tick();

    // Assert: an idle pane is still an idle turn, and the look did not fail.
    should(first.failures.size).equal(0);
    should(first.changed.size).equal(0);
    should(second.changed.size).equal(0);
  });

  it('J-0260 should look at a quiet pane less often, at most every 10 s', async () => {
    // Arrange
    const subject = fleet(['quiet-1']);

    // Act: one minute of 2 s ticks over an idle pane.
    for (let index = 0; index < 30; index += 1) await subject.tick();

    // Assert: today's inline tick would have looked 30 times; a quiet pane is looked at about every 10 s.
    should(subject.looked.length).be.within(6, 10);
    should(subject.watcher.delayOf(subject.id('quiet-1'))).equal(TURN_WATCH_QUIET_MAX_MS);
  });

  it('J-0260 should look at a drawing pane every 2 s, as today', async () => {
    // Arrange
    const subject = fleet(['busy-1'], { status: 'running', turn: 1, turnState: 'working' });
    const id = subject.id('busy-1');

    // Act
    for (let index = 0; index < 10; index += 1) {
      subject.panes.set(id, DRAWING(index));
      await subject.tick();
    }

    // Assert
    should(subject.looked.length).equal(10);
    should(subject.watcher.delayOf(id)).equal(TURN_WATCH_INTERVAL_MS);
  });

  it('should come back to 2 s at once when the pane redraws after backing off', async () => {
    // Arrange
    const subject = fleet(['wake-1']);
    const id = subject.id('wake-1');
    for (let index = 0; index < 20; index += 1) await subject.tick();
    const before = subject.looked.length;

    // Act: the pane starts drawing; within one back-off it is looked at, and then every tick.
    for (let index = 0; index < 10; index += 1) {
      subject.panes.set(id, DRAWING(index));
      await subject.tick();
    }

    // Assert
    should(subject.recorded.map(each => each.change.to)).deepEqual(['working']);
    should(subject.looked.length - before).be.aboveOrEqual(6);
    should(subject.watcher.delayOf(id)).equal(TURN_WATCH_INTERVAL_MS);
  });

  const ASKING: TurnPaneEvidence = { working: false, atPrompt: false, permission: true, frame: 'asks' };

  it('should look on the next tick at a pane that drew after it stood quiet for minutes', async () => {
    // Arrange: a minute of quiet, so its looks are 10 s apart, and the last one is just over.
    const subject = fleet(['quiet-1', 'quiet-2']);
    const [id, other] = [subject.id('quiet-1'), subject.id('quiet-2')];
    for (let index = 0; index < 31; index += 1) await subject.tick();
    for (let before = subject.looked.length; subject.looked.length === before; ) await subject.tick();
    subject.looked.length = 0;

    // Act: a permission prompt is drawn.
    subject.draw(id, ASKING);
    const report = await subject.tick();

    // Assert: seen in that tick, and nobody else was looked at for it.
    should(report.changed.get(id)).containEql({ from: 'your-turn', to: 'needs-input' });
    should(subject.looked).deepEqual([id]);
    should(subject.looked).not.containEql(other);
  });

  it('should look at every pane that is due before it asks who drew, so a slow answer holds none of them up', async () => {
    // Arrange: one draws all the time and is due each tick, one stands quiet.
    const subject = fleet(['busy-1', 'quiet-1']);
    const [busy, quiet] = [subject.id('busy-1'), subject.id('quiet-1')];
    const quietLooks = () => subject.looked.filter(id => id === quiet).length;
    const drawing = async (index: number) => {
      subject.panes.set(busy, DRAWING(index));
      await subject.tick();
    };
    for (let index = 0; index < 20; index += 1) await drawing(index);
    // To just after a look at the quiet one, so the next tick leaves it waiting.
    for (let looks = quietLooks(), index = 20; quietLooks() === looks; index += 1) await drawing(index);
    const release = subject.holdNextAnswer();
    const before = subject.looked.length;
    const asked = subject.drewAsked.length;

    // Act: the answer does not come yet.
    subject.panes.set(busy, DRAWING(99));
    const ticking = subject.tick();
    for (let turn = 0; turn < 50 && subject.drewAsked.length === asked; turn += 1) await Promise.resolve();

    // Assert
    should(subject.drewAsked.slice(asked)).deepEqual([[quiet]]);
    should(subject.looked.slice(before)).deepEqual([busy]);
    release();
    await ticking;
  });

  it('should count a pane that drew in the very second of its last look', async () => {
    // Arrange: it is looked at, and draws half a second after that look: both have the same whole second.
    const subject = fleet(['same-second']);
    const id = subject.id('same-second');
    for (let index = 0; index < 31; index += 1) await subject.tick();
    for (let before = subject.looked.length; subject.looked.length === before; ) await subject.tick();
    subject.draw(id, ASKING, -TURN_WATCH_INTERVAL_MS + 500);

    // Act
    const report = await subject.tick();

    // Assert
    should(report.changed.get(id)).containEql({ from: 'your-turn', to: 'needs-input' });
  });

  /** One pane that draws the same picture again on every tick (a cursor, a repaint), `ticks` long. */
  const repainting = async (ticks: number) => {
    const subject = fleet(['repaints']);
    const id = subject.id('repaints');
    const repaint = async () => {
      subject.draw(id, IDLE);
      await subject.tick();
    };
    for (let index = 0; index < 20; index += 1) await subject.tick();
    for (let index = 0; index < ticks; index += 1) await repaint();
    subject.looked.length = 0;
    return { subject, id, repaint };
  };

  it('should look at a pane that only repaints the same picture as seldom as at a still one', async () => {
    // Arrange
    const { subject, repaint } = await repainting(10);

    // Act: a minute more of it.
    for (let index = 0; index < 30; index += 1) await repaint();

    // Assert: one look in 10 s.
    should(subject.looked.length).equal(6);
  });

  it('should know a prompt drawn on such a pane no later than on a still one before, and be quick there again', async () => {
    // Arrange
    const { subject, id } = await repainting(10);

    // Act: the prompt, drawn again on every tick.
    let ticks = 0;
    for (let seen = false; !seen && ticks < 20; ticks += 1) {
      subject.draw(id, ASKING);
      seen = (await subject.tick()).changed.has(id);
    }
    // It is answered, the pane comes to rest for a minute, and asks once more.
    for (let index = 0; index < 30; index += 1) {
      if (index === 0) subject.draw(id, IDLE);
      await subject.tick();
    }
    subject.draw(id, ASKING);
    const again = await subject.tick();

    // Assert: within the 10 s of a still pane, then in the next round.
    should(ticks).be.belowOrEqual(5);
    should(again.changed.get(id)).containEql({ to: 'needs-input' });
  });

  it('should be quick again once the picture changed, though the pane never stood still', async () => {
    // Arrange: it repaints for long, then another picture, until a look has seen that one and the next has found it again: the
    // look after those two is 4 s away by itself.
    const { subject, id } = await repainting(10);
    const another = async () => {
      subject.draw(id, { ...IDLE, frame: 'another idle picture' });
      await subject.tick();
    };
    for (let looks = subject.looked.length; subject.looked.length === looks; ) await another();
    await another();

    // Act
    subject.draw(id, ASKING);
    const report = await subject.tick();

    // Assert
    should(report.changed.get(id)).containEql({ to: 'needs-input' });
  });

  it('should stay quick for a pane that repaints now and then, however often that was', async () => {
    // Arrange: a hundred repaints, each with quiet rounds before the next.
    const subject = fleet(['now-and-then']);
    const id = subject.id('now-and-then');
    for (let index = 0; index < 400; index += 1) {
      if (index % 4 === 0) subject.draw(id, IDLE);
      await subject.tick();
    }

    // Act
    subject.draw(id, ASKING);
    const report = await subject.tick();

    // Assert
    should(report.changed.get(id)).containEql({ to: 'needs-input' });
  });

  it('should keep the full wait of a pane whose look fails, however often it draws', async () => {
    // Arrange
    const subject = fleet(['fails']);
    const id = subject.id('fails');
    for (let index = 0; index < 20; index += 1) await subject.tick();
    subject.broken.add(id);
    for (let index = 0; index < 10; index += 1) await subject.tick();
    subject.looked.length = 0;

    // Act: a minute of drawing, each time another picture.
    for (let index = 0; index < 30; index += 1) {
      subject.draw(id, DRAWING(index));
      await subject.tick();
    }

    // Assert: one look in 10 s.
    should(subject.looked.length).equal(6);
  });

  it('should be quick again for a pane that repainted for long and then stood still', async () => {
    // Arrange
    const { subject, id } = await repainting(30);
    for (let index = 0; index < 15; index += 1) await subject.tick();

    // Act
    subject.draw(id, ASKING);
    const report = await subject.tick();

    // Assert
    should(report.changed.get(id)).containEql({ to: 'needs-input' });
  });

  it('should keep the quiet wait when nobody can say who drew, and never fail for it', async () => {
    for (const host of ['silent', 'broken'] as const) {
      // Arrange
      const subject = fleet(['quiet-1']);
      subject.drewIs(host);

      // Act: a minute after it came to rest.
      for (let index = 0; index < 20; index += 1) await subject.tick();
      subject.looked.length = 0;
      for (let index = 0; index < 30; index += 1) await subject.tick();

      // Assert: one look in 10 s.
      should(subject.looked.length).equal(6);
      should(subject.failed).deepEqual([]);
    }
  });

  it('should ask once a tick for all waiting panes together, and not at all while none waits', async () => {
    // Arrange
    const subject = fleet(['quiet-1', 'quiet-2', 'quiet-3']);
    await subject.tick();
    should(subject.drewAsked).deepEqual([]);

    // Act
    for (let index = 0; index < 20; index += 1) await subject.tick();

    // Assert
    should(subject.drewAsked.length).be.belowOrEqual(20);
    should(subject.drewAsked.every(ids => ids.length === 3)).be.true();
  });

  it('should look again at once when what is recorded about a ferret changes (a send recorded working)', async () => {
    // Arrange
    const subject = fleet(['sent-1']);
    const id = subject.id('sent-1');
    for (let index = 0; index < 10; index += 1) await subject.tick();
    const before = subject.looked.length;

    // Act: another writer (the send repository) records `working`; the pane is still idle.
    subject.state.set(id, { status: 'running', turn: 2, turnState: 'working' });
    await subject.tick();

    // Assert
    should(subject.looked.length).equal(before + 1);
  });

  it('should look again on the next tick once woken (Ferrets typed into the pane), and start the wait over at 2 s', async () => {
    // Arrange: a quiet pane, backed off to 10 s.
    const subject = fleet(['quiet-1']);
    for (let at = 0; at < 16; at += 1) await subject.tick();
    const id = subject.id('quiet-1');
    const backedOff = subject.watcher.delayOf(id);
    const lookedBefore = subject.looked.length;

    // Act
    subject.watcher.wake(id);
    await subject.tick();

    // Assert
    should(backedOff).equal(TURN_WATCH_QUIET_MAX_MS);
    should(subject.looked.length).equal(lookedBefore + 1);
    should(subject.watcher.delayOf(id)).equal(TURN_WATCH_INTERVAL_MS);
  });

  it('BG-040 should not lose a wake that lands while that pane’s look is in flight: the next tick looks again', async () => {
    // Arrange: a quiet pane, backed off to 10 s, its due look held open.
    const subject = fleet(['woken-2']);
    for (let at = 0; at < 16; at += 1) await subject.tick();
    const id = subject.id('woken-2');
    while (subject.watcher.delayOf(id) === TURN_WATCH_QUIET_MAX_MS) {
      const before = subject.looked.length;
      const release = subject.holdNextLook();
      const ticking = subject.tick();
      await Bun.sleep(0);
      if (subject.looked.length === before) {
        // Not due on this tick: nothing was held.
        release();
        await ticking;
        continue;
      }

      // Act: Ferrets typed into the pane while the look was out, then the look lands.
      subject.watcher.wake(id);
      release();
      await ticking;
      break;
    }
    const lookedAfter = subject.looked.length;
    await subject.tick();

    // Assert: the wake was kept: the wait starts over at 2 s and the very next tick looks.
    should(subject.looked.length).equal(lookedAfter + 1);
    should(subject.watcher.delayOf(id)).equal(TURN_WATCH_INTERVAL_MS);
  });

  it('should never slow the second look an unconfirmed end of turn waits for', async () => {
    // Arrange: the record says working and the transcript's newest record is the agent mid-turn; the pane now shows
    // only an idle prompt, so the end of turn is unconfirmed.
    const subject = fleet(['ends-1'], { status: 'running', turn: 1, turnState: 'working' });
    subject.transcripts.set(subject.id('ends-1'), MID_TURN);

    // Act
    await subject.tick();
    await subject.tick();

    // Assert: two looks, two ticks apart, and the turn ended on the second.
    should(subject.looked.length).equal(2);
    should(subject.recorded.map(each => each.change.to)).deepEqual(['your-turn']);
  });

  it("should end a turn on the pane alone, on sight, while no transcript is proved (the fold's own rule)", async () => {
    // Arrange: no transcript is proved to be this ferret's, so nothing disagrees with the idle prompt.
    const subject = fleet(['bare-1'], { status: 'running', turn: 1, turnState: 'working' });

    // Act
    await subject.tick();

    // Assert
    should(subject.recorded.map(each => each.change.to)).deepEqual(['your-turn']);
  });

  it('should not end a turn on one idle-looking frame between two spinner frames while the transcript says it works', async () => {
    // Arrange
    const subject = fleet(['flick-1'], { status: 'running', turn: 1, turnState: 'working' });
    const id = subject.id('flick-1');
    subject.transcripts.set(id, MID_TURN);

    // Act: drawing, one frame with no spinner, drawing again.
    subject.panes.set(id, DRAWING(1));
    await subject.tick();
    subject.panes.set(id, { working: false, atPrompt: true, permission: false, frame: 'between' });
    await subject.tick();
    subject.panes.set(id, DRAWING(2));
    await subject.tick();

    // Assert
    should(subject.recorded).deepEqual([]);
  });

  it('should hand the loop back after every ferret, so a tick is never one long slice', async () => {
    // Arrange
    const subject = fleet(['y-1', 'y-2', 'y-3']);

    // Act
    await subject.tick();

    // Assert
    should(subject.yields()).equal(3);
  });

  it('should report a ferret it could not look at and keep watching the others', async () => {
    // Arrange
    const subject = fleet(['bad-1', 'good-1'], { status: 'running', turn: 1, turnState: 'working' });
    subject.broken.add(subject.id('bad-1'));
    subject.transcripts.set(subject.id('good-1'), MID_TURN);

    // Act: the good one needs its second look to end its turn.
    const first = await subject.tick();
    await subject.tick();

    // Assert
    should([...first.failures.keys()]).deepEqual([subject.id('bad-1')]);
    should(subject.failed).deepEqual([subject.id('bad-1')]);
    should(subject.recorded.map(each => each.id)).deepEqual([subject.id('good-1')]);
  });

  it('should back a ferret it could not decide off to 10 s, not report it on every 2 s tick', async () => {
    // Arrange: a failure at t0; the ticks that follow are 2 s apart.
    const subject = fleet(['bad-2'], { status: 'running', turn: 1, turnState: 'working' });
    subject.broken.add(subject.id('bad-2'));
    await subject.tick();

    // Act: four more ticks (2, 4, 6, 8 s), then the one at 10 s.
    const inside: number[] = [];
    for (let at = 0; at < 4; at += 1) inside.push((await subject.tick()).failures.size);
    const due = await subject.tick();

    // Assert: nothing is looked at or reported inside the wait, and it is reported again once it is due.
    should(inside).deepEqual([0, 0, 0, 0]);
    should(subject.failed).have.length(2);
    should(subject.looked).have.length(2);
    should([...due.failures.keys()]).deepEqual([subject.id('bad-2')]);
    should(subject.watcher.delayOf(subject.id('bad-2'))).equal(TURN_WATCH_QUIET_MAX_MS);
  });

  it('should tell a keyed failure once, again only when its key changes or after the ferret recorded a turn', async () => {
    // Arrange: the pane says the turn ended, but the writer meets a damaged document every time it is due.
    const subject = fleet(['damaged-7'], { status: 'running', turn: 1, turnState: 'working' });
    const id = subject.id('damaged-7');
    subject.damaged.set(id, 'damage-a');

    // Act + Assert: a minute of ticks (six due looks, each meeting the same damage) is told once.
    for (let at = 0; at < 30; at += 1) await subject.tick();
    should(subject.failed).deepEqual([id]);

    // Act + Assert: the damage changes: told once more, at its next due look, and not again.
    subject.damaged.set(id, 'damage-b');
    for (let at = 0; at < 30; at += 1) await subject.tick();
    should(subject.failed).deepEqual([id, id]);

    // Act + Assert: mended (the turn is recorded), then damaged again the same way: told again.
    subject.damaged.delete(id);
    for (let at = 0; at < 6; at += 1) await subject.tick();
    should(subject.recorded.map(each => each.change.to)).deepEqual(['your-turn']);
    subject.state.set(id, { status: 'running', turn: 2, turnState: 'working' });
    subject.damaged.set(id, 'damage-b');
    for (let at = 0; at < 6; at += 1) await subject.tick();
    should(subject.failed).deepEqual([id, id, id]);
  });

  it('should clear a stopped ferret without looking at its pane', async () => {
    // Arrange
    const subject = fleet(['gone-1'], { status: 'stopped', turn: 3, turnState: 'working' });

    // Act
    await subject.tick();

    // Assert
    should(subject.looked).deepEqual([]);
    should(subject.recorded.map(each => each.change.to)).deepEqual([undefined]);
  });

  describe('BG-040 a session that leaves the roster leaves nothing of itself behind', () => {
    it('BG-040 its pace is forgotten, so it has no wait on its way back', async () => {
      // Arrange
      const subject = fleet(['leaves-1']);
      const id = subject.id('leaves-1');
      for (let at = 0; at < 3; at += 1) await subject.tick();
      should(subject.watcher.delayOf(id)).not.be.undefined();

      // Act: the ferret is no longer held by the registry (it is not in the roster for a tick).
      subject.state.delete(id);
      await subject.tick();

      // Assert
      should(subject.watcher.delayOf(id)).be.undefined();
    });

    it('BG-040 its told failure is forgotten, so the same damage is said again when it comes back', async () => {
      // Arrange: told once, and not again while it stays.
      const subject = fleet(['leaves-2'], { status: 'running', turn: 1, turnState: 'working' });
      const id = subject.id('leaves-2');
      const facts = subject.state.get(id) as TurnFacts;
      subject.damaged.set(id, 'damage-a');
      for (let at = 0; at < 6; at += 1) await subject.tick();
      should(subject.failed).deepEqual([id]);

      // Act: it leaves the roster for a tick and returns with the same damage.
      subject.state.delete(id);
      await subject.tick();
      subject.state.set(id, facts);
      for (let at = 0; at < 6; at += 1) await subject.tick();

      // Assert
      should(subject.failed).deepEqual([id, id]);
    });

    it('BG-040 its previous observation is forgotten, so an unconfirmed end of turn is confirmed afresh', async () => {
      // Arrange: one idle-looking frame over a transcript that says it works: unconfirmed, nothing recorded.
      const subject = fleet(['leaves-3'], { status: 'running', turn: 1, turnState: 'working' });
      const id = subject.id('leaves-3');
      const facts = subject.state.get(id) as TurnFacts;
      subject.transcripts.set(id, MID_TURN);
      await subject.tick();
      should(subject.recorded).deepEqual([]);

      // Act: it leaves and returns; the first look back is not the confirming second look of a stale first.
      subject.state.delete(id);
      await subject.tick();
      subject.state.set(id, facts);
      await subject.tick();
      const afterReturn = subject.recorded.length;
      await subject.tick();

      // Assert: it takes its own two looks.
      should(afterReturn).equal(0);
      should(subject.recorded.map(each => each.change.to)).deepEqual(['your-turn']);
    });

    it('BG-040 its wake count is forgotten, so a wake for a ferret that never came back is not kept forever', async () => {
      // Arrange: the wake count is only ever COMPARED within one look, so a stale entry changes no behaviour a caller
      // can see; what a leak costs is memory, and the only thing that can show it is the map itself (hence the cast).
      const subject = fleet(['leaves-4']);
      const id = subject.id('leaves-4');
      const wakes = (subject.watcher as unknown as { readonly wakes: ReadonlyMap<SessionId, number> }).wakes;
      await subject.tick();
      subject.watcher.wake(id);
      should(wakes.has(id)).be.true();

      // Act
      subject.state.delete(id);
      await subject.tick();

      // Assert
      should(wakes.has(id)).be.false();
    });
  });
});
