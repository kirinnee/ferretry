import { describe, it } from 'bun:test';
import should from 'should';
import { enabled, harness, journalTypes, no, triageable } from '../../sweep-harness.ts';
import { exactlyOneRequest, expectOwnerHeard, runProofTest } from '../owner-sink.ts';

/**
 * CHARACTERIZATION of case messages-6, "Duplicate notices" (site-warden messages.mdx), NOT a scenario. The site says
 * "Test: the same stuck case found twice. One Activity entry." and "Asks you: never ... nothing on your list": the owner
 * hears NOTHING. Today the Warden does the opposite: the same flag found on two sweeps is ONE episode (one escalation
 * written and journalled, not two), but that one escalation is a pinging owner notice (site conflict 40). This test pins
 * what the code does now so the change is seen when it comes.
 *
 * The case stays `pending` until slice 3 ("quiet the phone", PR 3528) moves the notice to Activity. That slice moves this
 * file to `scenarios/messages-6.test.ts`, flips the registry entry and changes the last line to `none()`.
 * Copied from `sweep-owner.test.ts` (the original still runs there).
 */

describe('messages-6 today: the same stuck case found twice', () => {
  it('should record one escalation and tell the owner one pinging request, where the site wants none', async () => {
    await runProofTest('messages-6 today', async () => {
      // Arrange: a ferret parked on its quota, and Jev 42 % sure it did not finish on purpose: handed on to the owner.
      const subject = harness({
        config: enabled({ layers: { jev: true, llm: false } }),
        fleet: [triageable('s1')],
        guard: [{ answers: { finished_on_purpose: no(0.42) } }],
      });

      // Act
      await subject.service.run({ force: false });
      await subject.service.run({ force: false });

      // Assert
      should(journalTypes(subject).filter(type => type === 'fleet.warden_escalated')).have.length(1);
      should(subject.sink.pushes).have.length(1);
      expectOwnerHeard(subject, exactlyOneRequest('quota_reset_passed'));
    });
  });
});
