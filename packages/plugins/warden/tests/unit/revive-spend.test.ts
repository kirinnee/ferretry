import { describe, it } from 'bun:test';
import should from 'should';
import { spendHeldReason } from '../../daemon/lib/revive-spend.ts';
import type { PackFleetFacts } from '../../daemon/lib/foreign-pack.ts';

const facts = (
  budget: unknown,
  runtimes = [{ name: 'work', wrapper: 'work-w', credential: { id: 'cred-1' } }],
): PackFleetFacts =>
  ({
    runtimes,
    credentials: [{ id: 'cred-1', ...(budget === undefined ? {} : { budget }) }],
  }) as unknown as PackFleetFacts;

describe('spend cap first', () => {
  it('should hold a login whose daily budget is over its trigger, naming when it resets', () => {
    // Arrange
    const held = facts({
      level: 'over_trigger',
      timeZone: 'America/Los_Angeles',
      daily: { level: 'over_trigger', resetsAt: '2026-12-20T08:00:00.000Z' },
    });

    // Act / Assert
    should(spendHeldReason(held, 'work')).equal(
      'its login cred-1 is over its daily budget, which resets at Sun 12:00 AM PST',
    );
    should(spendHeldReason(held, 'work-w')).not.equal(undefined);
  });

  it('should name the weekly period when it is the one that speaks', () => {
    // Arrange
    const held = facts({
      level: 'over_hard',
      daily: { level: 'ok', resetsAt: '2026-12-20T08:00:00.000Z' },
      weekly: { level: 'over_hard', resetsAt: '2026-12-21T00:00:00.000Z' },
    });

    // Act / Assert
    should(spendHeldReason(held, 'work')).equal(
      'its login cred-1 is over its weekly budget, which resets at Mon, Dec 21, 12:00 AM UTC',
    );
  });

  it('should say the end in the owner’s reported zone, else the budget’s zone, else UTC (named)', () => {
    // Arrange: a daily budget counted in Los Angeles, over its trigger, resetting 2026-12-20 08:00 UTC.
    const held = facts({
      level: 'over_trigger',
      timeZone: 'America/Los_Angeles',
      daily: { level: 'over_trigger', resetsAt: '2026-12-20T08:00:00.000Z' },
    });
    const noZone = facts({
      level: 'over_trigger',
      daily: { level: 'over_trigger', resetsAt: '2026-12-20T08:00:00.000Z' },
    });

    // Act / Assert
    should(spendHeldReason({ ...held, reportedZone: 'Asia/Singapore' }, 'work')).equal(
      'its login cred-1 is over its daily budget, which resets at Sun 4:00 PM GMT+8',
    );
    should(spendHeldReason(held, 'work')).endWith('which resets at Sun 12:00 AM PST');
    should(spendHeldReason(noZone, 'work')).endWith('which resets at Sun 8:00 AM UTC');
    should(spendHeldReason({ ...noZone, reportedZone: 'Asia/Singapore' }, 'work')).endWith(
      'which resets at Sun 4:00 PM GMT+8',
    );
  });

  it('should still hold when no period can be named', () => {
    // Act / Assert
    should(spendHeldReason(facts({ level: 'over_trigger' }), 'work')).equal(
      'its login cred-1 is over its spend budget',
    );
  });

  it('should allow a known login with no budget or an ok one, and hold unknown logins', () => {
    // Act / Assert
    should(spendHeldReason(facts(undefined), 'work')).equal(undefined);
    should(spendHeldReason(facts({ level: 'ok' }), 'work')).equal(undefined);
    should(spendHeldReason(facts({ level: 'over_trigger' }), 'elsewhere')).containEql('could not be checked');
    should(spendHeldReason({ ...facts(undefined), credentials: [] }, 'work')).containEql('could not be checked');
  });
});
