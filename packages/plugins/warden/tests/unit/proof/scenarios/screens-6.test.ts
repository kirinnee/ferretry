import should from 'should';
import { type StuckInputNotice, StuckInputList } from '../../../../daemon/lib/input-stuck-list.ts';
import type {
  StuckInputPress,
  StuckInputSend,
  WardenFleetSession,
  WardenStuckInputPort,
} from '../../../../daemon/lib/index.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none, OwnerSink } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case screens-6, "Typed text not sent" (site-warden screens.mdx). Test: "our text in the box: sent once. Your draft in
 * the box: untouched." Copied from `sweep-input-stuck.test.ts` (the original still runs there). The owner hears nothing either way: an Enter that
 * takes is the end of it, and a draft Ferretry did not type is never pressed.
 */

const MINUTE = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const idle = (): WardenFleetSession => {
  const base = session({
    id: 'annabeth',
    state: { turnState: 'your-turn', turnStateAt: iso(NOW - 20 * MINUTE) },
  });
  return { ...base, config: { ...base.config, teammate: 'annabeth' } };
};

/** Our own message, typed into the box and never submitted. */
const typedByUs: StuckInputSend = {
  sendId: 'send-63',
  path: 'turn-file',
  fate: 'unaccounted',
  unaccountedReason: 'landing_unconfirmed',
  typedNotSent: true,
  acceptedAt: iso(NOW - 10 * MINUTE),
  attemptAt: iso(NOW - 10 * MINUTE),
  fateAt: iso(NOW - 10 * MINUTE + 25_000),
};

/** The stuck-input port over the REAL notice list, whose agenda is the sink: the `ping` it sets is the real one. */
class ListedStuckInput implements WardenStuckInputPort {
  readonly pressed: string[] = [];
  private readonly list: StuckInputList;
  private held: Readonly<Record<string, readonly string[]>> = {};

  constructor(
    sink: OwnerSink,
    public sendsBy: Record<string, readonly StuckInputSend[]>,
    private readonly press: StuckInputPress,
  ) {
    this.list = new StuckInputList(
      {
        read: async () => this.held,
        write: async next => {
          this.held = next;
        },
      },
      sink.machineAgenda(),
      () => iso(NOW),
    );
  }

  async sends(sessionId: string): Promise<readonly StuckInputSend[]> {
    return this.sendsBy[sessionId] ?? [];
  }

  async resubmit(sessionId: string, sendId: string): Promise<StuckInputPress> {
    this.pressed.push(`${sessionId}:${sendId}`);
    return this.press;
  }

  async retracted(): Promise<string | undefined> {
    return undefined;
  }

  async markStalled(): Promise<void> {}

  async clearStalled(): Promise<void> {}

  async add(notice: StuckInputNotice): Promise<void> {
    await this.list.add(notice);
  }

  async remove(sessionId: string): Promise<void> {
    await this.list.remove(sessionId);
  }
}

proofScenario('screens-6', 'typed text not sent', () => {
  proofTest(
    'should press Enter once on our own text, and tell the owner nothing once the ferret takes it',
    async () => {
      // Arrange
      const sink = new OwnerSink();
      const stuckInput = new ListedStuckInput(sink, { annabeth: [typedByUs] }, 'submitted');
      const subject = harness({ config: enabled(), fleet: [idle()], stuckInput, sink });

      // Act: the Enter takes, so the ferret is working on the next sweep and its ledger says delivered.
      await subject.service.run({ force: false });
      const working = idle();
      stuckInput.sendsBy = { annabeth: [{ ...typedByUs, fate: 'delivered', typedNotSent: undefined }] };
      const recovered = harness({
        config: enabled(),
        fleet: [{ ...working, state: { ...working.state, turnState: 'working', turnStateAt: iso(NOW + MINUTE) } }],
        stuckInput,
        now: () => NOW + 5 * MINUTE,
        state: subject.state(),
        sink,
      });
      await recovered.service.run({ force: false });

      // Assert
      should(stuckInput.pressed).eql(['annabeth:send-63']);
      expectOwnerHeard(recovered, none());
    },
  );

  proofTest('should press nothing for a draft Ferretry did not type, and tell the owner nothing', async () => {
    // Arrange: the box holds the owner's own draft; the send ledger has no text of ours in it.
    const sink = new OwnerSink();
    const stuckInput = new ListedStuckInput(sink, {}, 'holding');
    const subject = harness({ config: enabled(), fleet: [idle()], stuckInput, sink });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(stuckInput.pressed).eql([]);
    expectOwnerHeard(subject, none());
  });
});
