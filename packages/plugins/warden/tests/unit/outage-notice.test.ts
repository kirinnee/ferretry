import { describe, it } from 'bun:test';
import should from 'should';
import type { MachineRaise } from '../../daemon/lib/machine-notices.ts';
import { OUTAGE_NOTICE_AFTER_MS, OUTAGE_NOTICE_REF, OutageNotice } from '../../daemon/lib/outage-notice.ts';
import type { Outage } from '../../contract/outages.ts';

const T0 = Date.parse('2026-07-31T00:00:00.000Z');
const MINUTE = 60_000;

interface Rig {
  readonly notice: OutageNotice;
  readonly raised: { ref: string; request: MachineRaise; members: readonly string[] | undefined }[];
  readonly resolved: { ref: string; note: string | undefined }[];
  now: number;
  outages: readonly Outage[];
  waiting: number;
  down: boolean;
  tests: number;
  on: boolean;
  refuse: boolean;
}

const rig = (): Rig => {
  const state: Rig = {
    raised: [],
    resolved: [],
    now: T0,
    outages: [],
    waiting: 3,
    down: true,
    tests: 0,
    on: true,
    refuse: false,
    notice: undefined as never,
  };
  const notice = new OutageNotice({
    notices: {
      raiseOrUpdate: async (ref, request, members) => {
        if (state.refuse) throw new Error('refused');
        state.raised.push({ ref, request, members });
      },
      resolve: async (ref, note) => {
        state.resolved.push({ ref, note });
      },
    },
    outages: async () => state.outages,
    seenDown: () => state.down,
    test: async () => {
      state.tests += 1;
    },
    waiting: async () => state.waiting,
    armed: async () => state.on,
    nowMs: () => state.now,
  });
  return Object.assign(state, { notice });
};

describe('one quiet item for an outage that lasts', () => {
  it('should say nothing for an outage shorter than 30 minutes', async () => {
    // Arrange
    const subject = rig();
    subject.outages = [{ since: T0 }];
    subject.now = T0 + OUTAGE_NOTICE_AFTER_MS - 1;

    // Act
    await subject.notice.look();

    // Assert
    should(subject.raised).be.empty();
    should(subject.resolved).be.empty();
  });

  it('should raise ONE item at 30 minutes, naming the providers, the time and the ferrets that wait, and stay quiet after', async () => {
    // Arrange
    const subject = rig();
    subject.outages = [{ since: T0 }];
    subject.now = T0 + OUTAGE_NOTICE_AFTER_MS;

    // Act
    await subject.notice.look();
    subject.now += 10 * MINUTE;
    await subject.notice.look();

    // Assert
    should(subject.raised.length).equal(1);
    const [raise] = subject.raised;
    should(raise?.ref).equal(OUTAGE_NOTICE_REF);
    should(raise?.members).eql([`outage:${String(T0)}`]);
    should(raise?.request.subject).containEql('api.anthropic.com').and.containEql('api.openai.com');
    should(raise?.request.subject).containEql('Jul 30, 5:00 PM PDT');
    should(raise?.request.why).containEql('3 ferrets are open on this computer');
    should(raise?.request.howToResolve).containEql('by themselves');
    should(raise?.request.notice).be.true();
    should(raise?.request.ping).be.undefined();
  });

  it('should say "1 ferret is open on this computer", and say nothing of ferrets when none is alive', async () => {
    // Arrange
    const one = rig();
    one.outages = [{ since: T0 }];
    one.now = T0 + OUTAGE_NOTICE_AFTER_MS;
    one.waiting = 1;
    const none = rig();
    none.outages = [{ since: T0 }];
    none.now = T0 + OUTAGE_NOTICE_AFTER_MS;
    none.waiting = 0;

    // Act
    await one.notice.look();
    await none.notice.look();

    // Assert
    should(one.raised[0]?.request.why).containEql('1 ferret is open on this computer');
    should(none.raised[0]?.request.why).not.containEql('open on this computer');
  });

  it('should find the same item again after a restart in the middle: the same one member, the same words', async () => {
    // Arrange
    const first = rig();
    first.outages = [{ since: T0 }];
    first.now = T0 + OUTAGE_NOTICE_AFTER_MS + 5 * MINUTE;
    await first.notice.look();
    const restarted = rig();
    restarted.outages = first.outages;
    restarted.now = first.now + 20 * MINUTE;

    // Act
    await restarted.notice.look();

    // Assert
    should(restarted.raised[0]?.members).eql(first.raised[0]?.members);
    should(restarted.raised[0]?.request).eql(first.raised[0]?.request);
  });

  it('should close the item once, when the outage is over, and again after a restart that finds none', async () => {
    // Arrange
    const subject = rig();
    subject.outages = [{ since: T0 }];
    subject.now = T0 + 40 * MINUTE;
    await subject.notice.look();
    subject.outages = [{ since: T0, until: T0 + 45 * MINUTE }];

    // Act
    await subject.notice.look();
    await subject.notice.look();

    // Assert
    should(subject.resolved).eql([{ ref: OUTAGE_NOTICE_REF, note: 'The outage is over.' }]);
  });

  it('should raise again for a LATER outage in the same process', async () => {
    // Arrange
    const subject = rig();
    subject.outages = [{ since: T0 }];
    subject.now = T0 + 40 * MINUTE;
    await subject.notice.look();
    subject.outages = [{ since: T0, until: T0 + 45 * MINUTE }];
    await subject.notice.look();
    const later = T0 + 10 * 60 * MINUTE;
    subject.outages = [{ since: T0, until: T0 + 45 * MINUTE }, { since: later }];
    subject.now = later + 31 * MINUTE;

    // Act
    await subject.notice.look();

    // Assert
    should(subject.raised.map(raise => raise.members)).eql([[`outage:${String(T0)}`], [`outage:${String(later)}`]]);
  });

  it('should raise nothing while the Warden is off, and raise it at a later look once it is on', async () => {
    // Arrange
    const subject = rig();
    subject.outages = [{ since: T0 }];
    subject.now = T0 + 40 * MINUTE;
    subject.on = false;

    // Act
    await subject.notice.look();
    subject.on = true;
    await subject.notice.look();

    // Assert
    should(subject.raised.length).equal(1);
  });

  it('should try again at the next look when Asks refused the item', async () => {
    // Arrange
    const subject = rig();
    subject.outages = [{ since: T0 }];
    subject.now = T0 + 40 * MINUTE;
    subject.refuse = true;
    await subject.notice.look().catch(() => undefined);
    subject.refuse = false;

    // Act
    await subject.notice.look();

    // Assert
    should(subject.raised.length).equal(1);
  });

  it('should NOT raise from a ledger a restart left open until this process has seen the outage itself: unknown raises and closes nothing', async () => {
    // Arrange
    const subject = rig();
    subject.outages = [{ since: T0 }];
    subject.now = T0 + 40 * MINUTE;
    subject.down = false;

    // Act
    await subject.notice.look();

    // Assert
    should(subject.tests).equal(1);
    should(subject.raised).be.empty();
    should(subject.resolved).be.empty();
  });

  it('should raise after a restart when its own test says the connection is still down', async () => {
    // Arrange
    const subject = rig();
    subject.outages = [{ since: T0 }];
    subject.now = T0 + 40 * MINUTE;
    subject.down = false;
    const test = subject.notice as unknown as { ports: { test: () => Promise<void> } };
    test.ports.test = async () => {
      subject.tests += 1;
      subject.down = true;
    };

    // Act
    await subject.notice.look();

    // Assert
    should(subject.tests).equal(1);
    should(subject.raised.length).equal(1);
  });
});
