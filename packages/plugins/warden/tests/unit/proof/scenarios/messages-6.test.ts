import { describe, it } from 'bun:test';
import should from 'should';
import { enabled, harness, journalTypes, no, triageable } from '../../sweep-harness.ts';
import { exactlyOneRequest, expectOwnerHeard, OwnerSink } from '../owner-sink.ts';

/**
 * Case messages-6, "Duplicate notices" (site-warden messages.mdx). Test: "the same stuck case found twice. One Activity
 * entry." The same flag found on two sweeps is ONE episode: one escalation written and journalled, and the owner hears
 * one request, not two. Migrated from `sweep-owner.test.ts`. Today that one entry is a pinging owner notice (site
 * conflict 40); the slice that moves it to Activity changes the last line to `none()`.
 */

describe('messages-6: the same stuck case found twice', () => {
  it('should record one escalation and tell the owner one request', async () => {
    // Arrange: a ferret parked on its quota, and Jev 42 % sure it did not finish on purpose: handed on to the owner.
    const sink = new OwnerSink();
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: false } }),
      fleet: [triageable('s1')],
      guard: [{ answers: { finished_on_purpose: no(0.42) } }],
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });
    sink.fromSweep(subject);

    // Assert
    should(journalTypes(subject).filter(type => type === 'fleet.warden_escalated')).have.length(1);
    expectOwnerHeard(sink, exactlyOneRequest('quota_reset_passed'));
  });
});
