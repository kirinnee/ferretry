import { describe, it } from 'bun:test';
import should from 'should';
import { instantFromEpochMs } from '@ferretry/std';
import type { StuckInboxNotice } from '../../../daemon/lib/inbox-stuck-list.ts';
import type { StuckInputNotice } from '../../../daemon/lib/input-stuck-list.ts';
import type {
  InboxSend,
  ReviveEvent,
  StuckInputPress,
  StuckInputSend,
  WardenAutoMoveService,
  WardenFleetSession,
  WardenReviveService,
  WardenStuckInboxPort,
  WardenStuckInputPort,
} from '../../../daemon/lib/index.ts';
import type { QueuedMessage } from '../../../daemon/lib/protocol.ts';
import { enabled, harness, NOW, session } from '../sweep-harness.ts';
import {
  exactlyOneRequest,
  expectOwnerHeard,
  none,
  OwnerSink,
  type ReviveBasePorts,
  runProofTest,
} from './owner-sink.ts';

/**
 * Round-2 blocker of the proof suite: the harness itself must own every owner-facing port, so a scenario cannot get a
 * green `none()` by handing the sweep a silent one. Each test below is scenario-shaped (a scene copied from a sweep test,
 * run through a sweep, ending in `expectOwnerHeard`) and goes RED if the harness's wrap is removed:
 *
 *  - revive: the harness builds the revive service over `sink.revivePorts` (the sweep test builds it with a silent
 *    `notifyOwner`);
 *  - stuck input / stuck inbox: the harness wraps `add`, so a fake whose `add` is a map write still reaches the owner;
 *  - two sinks, and a ready-built service: refused by name.
 */

const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();

/** The `it` a scenario would write: a proof test, so it must end by asking who the owner heard. */
const scene = (name: string, body: () => Promise<void> | void): void => {
  it(name, async () => await runProofTest(name, body));
};

describe('a scenario cannot hand the sweep a silent owner port', () => {
  // The breaker scene of revive-service.test.ts, through the sweep: a second death within two minutes opens the breaker.
  const dyingAgain = (): ReviveEvent => ({
    type: 'session.exited',
    time: iso(NOW - 20_000),
    data: { status: 'failed', pane: 'gone', exitCode: null },
  });
  const revivePorts = (): ReviveBasePorts => ({
    events: { read: async () => [dyingAgain()], emit: async () => {} },
    resume: async () => ({ ok: true }),
    tmuxReady: async () => true,
    autoResume: async () => true,
    sleep: async () => {},
    journal: { record: () => {} },
  });
  const died = (): WardenFleetSession =>
    session({ id: 's1', status: 'failed', state: { finishedAt: iso(NOW - 20_000) } });

  scene(
    'should hear the quiet notice of a revive breaker that opened, which a silent notifyOwner never said',
    async () => {
      // Arrange
      const subject = harness({
        config: enabled(),
        fleet: [died()],
        revive: revivePorts(),
        state: { revive: { sessions: { s1: { revivedAt: iso(NOW - 100_000), attempts: 1, crashRevives: 0 } } } },
      });

      // Act
      await subject.service.run({ force: false });

      // Assert
      should(subject.state().revive?.breaker).not.be.undefined();
      expectOwnerHeard(subject, exactlyOneRequest('warden-revive-breaker'));
    },
  );

  // The stuck-input scene of sweep-input-stuck.test.ts with its own fake, whose `add` is a map write.
  class SilentStuckInput implements WardenStuckInputPort {
    readonly notices = new Map<string, StuckInputNotice>();
    constructor(private readonly press: StuckInputPress) {}
    async sends(): Promise<readonly StuckInputSend[]> {
      return [
        {
          sendId: 'send-63',
          path: 'turn-file',
          fate: 'unaccounted',
          unaccountedReason: 'landing_unconfirmed',
          typedNotSent: true,
          acceptedAt: iso(NOW - 10 * MINUTE),
          attemptAt: iso(NOW - 10 * MINUTE),
          fateAt: iso(NOW - 10 * MINUTE + 25_000),
        },
      ];
    }
    async resubmit(): Promise<StuckInputPress> {
      return this.press;
    }
    async markStalled(): Promise<void> {}
    async clearStalled(): Promise<void> {}
    async add(notice: StuckInputNotice): Promise<void> {
      this.notices.set(notice.sessionId, notice);
    }
    async remove(sessionId: string): Promise<void> {
      this.notices.delete(sessionId);
    }
  }
  const annabeth = (): WardenFleetSession => {
    const base = session({
      id: 'annabeth',
      state: { turnState: 'your-turn', turnStateAt: iso(NOW - 20 * MINUTE) },
    });
    return { ...base, config: { ...base.config, teammate: 'annabeth' } };
  };

  scene(
    'should hear the pinging stuck-input notice of an Enter that did not take, though the fake only writes a map',
    async () => {
      // Arrange
      let now = NOW;
      const stuckInput = new SilentStuckInput('holding');
      const subject = harness({ config: enabled(), fleet: [annabeth()], stuckInput, now: () => now });

      // Act: the first sweep presses Enter once; five minutes on it is still there, so it is named on the notice.
      await subject.service.run({ force: false });
      now = NOW + 5 * MINUTE;
      await subject.service.run({ force: false });

      // Assert: the real list pings (input-stuck-list.ts), so the owner's phone buzzes once.
      should(stuckInput.notices.size).equal(1);
      expectOwnerHeard(subject, exactlyOneRequest('warden:input-stuck'));
      should(subject.sink.pushes).have.length(1);
    },
  );

  // The stuck-inbox scene of sweep-inbox-stuck.test.ts.
  const stamp = instantFromEpochMs;
  const queued = (id: string, agoMin: number, over: Partial<QueuedMessage> = {}): QueuedMessage => ({
    v: 1,
    id,
    sender: 'agent',
    from: 'mvyuf0a3-d78ece66',
    fromName: 'maryjane',
    text: `message ${id}`,
    attachmentIds: [],
    enqueuedAt: stamp(NOW - agoMin * MINUTE),
    state: 'queued',
    stateAt: stamp(NOW - agoMin * MINUTE),
    revision: 1,
    ...over,
  });
  class SilentStuckInbox implements WardenStuckInboxPort {
    readonly notices = new Map<string, StuckInboxNotice>();
    async queueWrittenAt(): Promise<number> {
      return NOW - MINUTE;
    }
    async queue(): Promise<readonly QueuedMessage[]> {
      return [queued('8e8d7aaf', 30, { state: 'typing' }), queued('622a6e69', 28)];
    }
    async sends(): Promise<readonly InboxSend[]> {
      return [{ sendId: '8e8d7aaf', path: 'turn-file', fate: 'accepted' }];
    }
    async trackerLook(): Promise<void> {}
    async finishOwnDraft(): Promise<'clear' | 'foreign' | 'stuck'> {
      return 'foreign';
    }
    async deliveryLook(): Promise<void> {}
    async add(notice: StuckInboxNotice): Promise<void> {
      this.notices.set(notice.sessionId, notice);
    }
    async remove(sessionId: string): Promise<void> {
      this.notices.delete(sessionId);
    }
  }
  const ryu = (): WardenFleetSession => {
    const base = session({ id: 'ryu', state: { turnState: 'your-turn', turnStateAt: stamp(NOW - MINUTE) } });
    return { ...base, config: { ...base.config, teammate: 'ryu' } };
  };

  scene(
    'should hear the pinging stuck-inbox notice of a queue that did not move, though the fake only writes a map',
    async () => {
      // Arrange
      let now = NOW;
      const stuckInbox = new SilentStuckInbox();
      const subject = harness({ config: enabled(), fleet: [ryu()], stuckInbox, now: () => now });

      // Act
      await subject.service.run({ force: false });
      now = NOW + 5 * MINUTE;
      await subject.service.run({ force: false });

      // Assert
      should(stuckInbox.notices.size).equal(1);
      expectOwnerHeard(subject, exactlyOneRequest('warden:inbox-stuck'));
      should(subject.sink.pushes).have.length(1);
    },
  );

  scene('should refuse a notice the port never took: nobody is told when its add throws', async () => {
    // Arrange
    let now = NOW;
    const stuckInbox = new SilentStuckInbox();
    stuckInbox.add = async () => {
      throw new Error('agenda refused');
    };
    const subject = harness({ config: enabled(), fleet: [ryu()], stuckInbox, now: () => now });

    // Act
    await subject.service.run({ force: false });
    now = NOW + 5 * MINUTE;
    await subject.service.run({ force: false });

    // Assert
    expectOwnerHeard(subject, none());
  });

  scene(
    'should refuse a test that built a second sink for its own ports and forgot to share it with the harness',
    () => {
      // Arrange: the notice list reports to one sink, the harness records into another.
      const forgotten = new OwnerSink();
      forgotten.machineAgenda();
      const subject = harness({ config: enabled(), fleet: [annabeth()] });
      subject.tally.sweeps = 1;

      // Act and assert
      should(() => expectOwnerHeard(subject, none())).throw(/more than one OwnerSink/);
    },
  );
});

describe('what a proof scenario cannot do', () => {
  const readyBuilt = {} as unknown as WardenReviveService;
  const readyMover = {} as unknown as WardenAutoMoveService;

  it('should refuse any assertion on a sink a ready-built service was handed past', async () => {
    // Arrange
    const sink = new OwnerSink();
    const subject = harness({ config: enabled(), unobservedRevive: readyBuilt, unobservedAutoMove: readyMover, sink });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(() => expectOwnerHeard(subject, none())).throw(/bypassed \(revive, auto-move\)/);
  });

  it('should refuse base ports and a ready-built service for the same service', () => {
    should(() => harness({ revive: revivePortsOf(), unobservedRevive: readyBuilt })).throw(/not both/);
    should(() => harness({ autoMove: {} as never, unobservedAutoMove: readyMover })).throw(/not both/);
  });

  it('should refuse an assertion on a harness that ran no sweep since its last one, though a sibling sharing the sink did', async () => {
    // Arrange: two harnesses over one sink; only the first sweeps.
    const sink = new OwnerSink();
    const first = harness({ config: enabled(), sink });
    const second = harness({ config: enabled(), sink });
    await first.service.run({ force: false });

    // Act and assert
    expectOwnerHeard(first, none());
    should(() => expectOwnerHeard(second, none())).throw(/ran no sweep since the last assertion/);
    should(() => expectOwnerHeard(first, none())).throw(/ran no sweep since the last assertion/);
    await first.service.run({ force: false });
    expectOwnerHeard(first, none());
  });
});

function revivePortsOf(): ReviveBasePorts {
  return {
    events: { read: async () => [], emit: async () => {} },
    resume: async () => ({ ok: true }),
    tmuxReady: async () => true,
    autoResume: async () => true,
    sleep: async () => {},
    journal: { record: () => {} },
  };
}
