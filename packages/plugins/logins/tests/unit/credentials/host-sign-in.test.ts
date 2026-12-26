/**
 * Which sign-in a status-line number of a login kept in the terminal was taken under: the pure rule. A number of an account the terminal
 * has left must not come back through an idle ferret's redraw, and a renewed token of the same account must not lose the number for good.
 * Digests and windows here are made up.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  HOST_BEFORE_MAX,
  lookAtHostPassive,
  type SeenSignIn,
  seenWindowsOf,
} from '../../../daemon/lib/credentials/host-sign-in.ts';
import type { PassiveUsageRecord } from '../../../daemon/lib/credentials/usage.ts';

const NOW = 1_786_000_000_000;
const HOUR = 3_600_000;
const A = 'a'.repeat(32);
const B = 'b'.repeat(32);

const record = (
  five: { usedPercent: number; resetAt?: number } | undefined,
  week?: { usedPercent: number; resetAt?: number },
  at = NOW - 1_000,
): PassiveUsageRecord => ({
  version: 1,
  source: 'claude-statusline',
  at,
  ...(five === undefined ? {} : { fiveHour: five }),
  ...(week === undefined ? {} : { weekly: week }),
});

const countedFor = (digest: string, five: number, resetAt: number): SeenSignIn => ({
  format: 1,
  signIn: digest,
  counted: [{ resetAt, usedPercent: five }],
  before: [],
  settled: false,
});

describe('a number and the sign-in it was taken under', () => {
  it('should count a number of the sign-in it was counted under, and remember its windows', () => {
    const look = lookAtHostPassive({
      kept: { format: 1, signIn: A, counted: [], before: [], settled: false },
      signIn: A,
      record: record({ usedPercent: 64, resetAt: NOW + HOUR }),
      now: NOW,
    });

    should(look.record?.fiveHour?.usedPercent).equal(64);
    should(look.refuse).be.false();
    should(look.seen.counted).eql([{ resetAt: NOW + HOUR, usedPercent: 64 }]);
    should(look.write).be.true();
  });

  it('(a) should not take the old account\u2019s 96 back when an idle ferret writes it again with a new time, and take the new account\u2019s lower one with an EARLIER reset after it', () => {
    const kept = countedFor(A, 96, NOW + 2 * HOUR);

    const redraw = lookAtHostPassive({
      kept,
      signIn: B,
      record: record({ usedPercent: 96, resetAt: NOW + 2 * HOUR }, undefined, NOW - 10),
      now: NOW,
    });
    should(redraw.record).be.undefined();
    should(redraw.refuse).be.true();
    should(redraw.seen.before).eql([{ resetAt: NOW + 2 * HOUR, usedPercent: 96 }]);

    const second = lookAtHostPassive({
      kept: redraw.seen,
      signIn: B,
      record: record({ usedPercent: 12, resetAt: NOW + HOUR }),
      now: NOW,
    });
    should(second.record?.fiveHour?.usedPercent).equal(12);
    should(second.refuse).be.false();
    should(second.seen.settled).be.true();
  });

  it('(M3) should refuse a record of the old account also when it is higher, once a record of the new account has counted', () => {
    const settled: SeenSignIn = {
      ...countedFor(B, 12, NOW + HOUR),
      before: [{ resetAt: NOW + 2 * HOUR, usedPercent: 96 }],
      settled: true,
    };

    const look = lookAtHostPassive({
      kept: settled,
      signIn: B,
      record: record({ usedPercent: 99, resetAt: NOW + 2 * HOUR }),
      now: NOW,
    });

    should(look.record).be.undefined();
    should(look.refuse).be.true();
  });

  it('(b) should not show the same number again after a token renewal, and show and remember the next higher one as the same account', () => {
    const kept = countedFor(A, 96, NOW + HOUR);

    const again = lookAtHostPassive({
      kept,
      signIn: B,
      record: record({ usedPercent: 96, resetAt: NOW + HOUR }),
      now: NOW,
    });
    should(again.record).be.undefined();

    const higher = lookAtHostPassive({
      kept: again.seen,
      signIn: B,
      record: record({ usedPercent: 97, resetAt: NOW + HOUR }),
      now: NOW,
    });
    should(higher.record?.fiveHour?.usedPercent).equal(97);
    should(higher.seen.before).eql([]);
  });

  it('(c) should find the old account\u2019s windows again after a switch while the daemon was off, and take a number of the new account that landed before the first look', () => {
    const kept = countedFor(A, 96, NOW + 2 * HOUR);

    const old = lookAtHostPassive({
      kept,
      signIn: B,
      record: record({ usedPercent: 96, resetAt: NOW + 2 * HOUR }),
      now: NOW,
    });
    const landed = lookAtHostPassive({
      kept,
      signIn: B,
      record: record({ usedPercent: 12, resetAt: NOW + HOUR }),
      now: NOW,
    });

    should(old.record).be.undefined();
    should(landed.record?.fiveHour?.usedPercent).equal(12);
  });

  it('(d) should refuse a mixed record whole: one window of the old account, one of the new', () => {
    const kept = countedFor(A, 96, NOW + 2 * HOUR);

    const look = lookAtHostPassive({
      kept,
      signIn: B,
      record: record({ usedPercent: 96, resetAt: NOW + 2 * HOUR }, { usedPercent: 5, resetAt: NOW + 5 * HOUR }),
      now: NOW,
    });

    should(look.record).be.undefined();
    should(look.refuse).be.true();
  });

  it('should treat what stands in usage.json when nothing is remembered yet as "before", and count the next number that grows', () => {
    const first = lookAtHostPassive({
      kept: undefined,
      signIn: A,
      record: record({ usedPercent: 64, resetAt: NOW + HOUR }),
      now: NOW,
    });
    should(first.record).be.undefined();
    should(first.refuse).be.true();

    const grown = lookAtHostPassive({
      kept: first.seen,
      signIn: A,
      record: record({ usedPercent: 65, resetAt: NOW + HOUR }),
      now: NOW,
    });
    should(grown.record?.fiveHour?.usedPercent).equal(65);
  });

  it('should count anything while nothing is "before", and read a window within a minute as the same one', () => {
    const none = lookAtHostPassive({
      kept: { format: 1, signIn: A, counted: [], before: [], settled: false },
      signIn: A,
      record: record({ usedPercent: 3, resetAt: NOW + HOUR }),
      now: NOW,
    });
    should(none.record).not.be.undefined();

    const near = lookAtHostPassive({
      kept: countedFor(A, 50, NOW + HOUR),
      signIn: B,
      record: record({ usedPercent: 50, resetAt: NOW + HOUR + 59_000 }),
      now: NOW,
    });
    should(near.record).be.undefined();
    const far = lookAtHostPassive({
      kept: countedFor(A, 50, NOW + HOUR),
      signIn: B,
      record: record({ usedPercent: 50, resetAt: NOW + HOUR + 61_000 }),
      now: NOW,
    });
    should(far.record).not.be.undefined();
  });

  it('should let an ended window fall out of "before", and keep at most four', () => {
    const kept: SeenSignIn = {
      format: 1,
      signIn: A,
      counted: [
        { resetAt: NOW - 1, usedPercent: 90 },
        { resetAt: NOW + 10 * HOUR, usedPercent: 10 },
      ],
      before: [1, 2, 3, 4].map(n => ({ resetAt: NOW + n * HOUR, usedPercent: 50 })),
      settled: false,
    };

    const look = lookAtHostPassive({ kept, signIn: B, record: undefined, now: NOW });

    should(look.seen.before).have.length(HOST_BEFORE_MAX);
    should(look.seen.before.some(window => window.resetAt < NOW)).be.false();
    should(look.seen.before[0]?.resetAt).equal(NOW + 10 * HOUR);
  });

  it('should be in doubt about a record with no reset while something is "before"', () => {
    const look = lookAtHostPassive({
      kept: countedFor(A, 96, NOW + HOUR),
      signIn: B,
      record: record({ usedPercent: 12 }),
      now: NOW,
    });

    should(look.record).be.undefined();
    should(look.refuse).be.true();
  });

  it('(f/M5) should take a Check now of the account the terminal holds now as proof: its windows are the account\u2019s own', () => {
    const kept = countedFor(A, 96, NOW + HOUR);

    const same = lookAtHostPassive({
      kept,
      signIn: B,
      record: undefined,
      proof: seenWindowsOf({ fiveHour: { usedPercent: 97, resetAt: NOW + HOUR } }, NOW),
      now: NOW,
    });
    should(same.seen.before).eql([]);
    should(same.seen.counted).eql([{ resetAt: NOW + HOUR, usedPercent: 97 }]);

    const other = lookAtHostPassive({
      kept,
      signIn: B,
      record: undefined,
      proof: seenWindowsOf({ fiveHour: { usedPercent: 5, resetAt: NOW + 3 * HOUR } }, NOW),
      now: NOW,
    });
    should(other.seen.before).eql([{ resetAt: NOW + HOUR, usedPercent: 96 }]);
    should(other.seen.settled).be.true();
  });

  it('(SHOULD 1) should take out only the windows the record carries: A, then B, back to A, and B\u2019s idle redraw is still refused', () => {
    // B counted 12 while A's 96 stood "before"; the terminal goes back to A, whose own number then grows
    const atB: SeenSignIn = {
      format: 1,
      signIn: B,
      counted: [{ resetAt: NOW + 3 * HOUR, usedPercent: 12 }],
      before: [{ resetAt: NOW + HOUR, usedPercent: 96 }],
      settled: true,
    };

    const backToA = lookAtHostPassive({
      kept: atB,
      signIn: A,
      record: record({ usedPercent: 97, resetAt: NOW + HOUR }),
      now: NOW,
    });
    should(backToA.record?.fiveHour?.usedPercent).equal(97);
    should(backToA.seen.before).eql([{ resetAt: NOW + 3 * HOUR, usedPercent: 12 }]);
    should(backToA.seen.settled).be.true();

    // an idle ferret of B draws its status line again, higher than B's remembered number: refused, not taken for A's
    const redraw = lookAtHostPassive({
      kept: backToA.seen,
      signIn: A,
      record: record({ usedPercent: 13, resetAt: NOW + 3 * HOUR }),
      now: NOW,
    });
    should(redraw.record).be.undefined();
    should(redraw.refuse).be.true();
  });

  it('should write nothing when nothing changed', () => {
    const kept = countedFor(A, 64, NOW + HOUR);

    const look = lookAtHostPassive({
      kept,
      signIn: A,
      record: record({ usedPercent: 64, resetAt: NOW + HOUR }),
      now: NOW,
    });

    should(look.write).be.false();
  });
});
