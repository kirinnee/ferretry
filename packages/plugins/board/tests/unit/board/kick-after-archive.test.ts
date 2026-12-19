/** An archive that landed starts the task index job; one that wrote nothing does not (C65 E22 fix 12, holistic 1). */
import { describe, it } from 'bun:test';
import should from 'should';
import type { Archivable, RetentionOutcome } from '@ferretry/kernel/contract';
import { kickingAfterArchive } from '../../../daemon/lib/retention/index.ts';

const offering = (outcome: RetentionOutcome): Archivable => ({
  kind: 'task',
  due: async () => [],
  archive: async () => outcome,
  remove: async () => ({ done: true }),
});

describe('kickingAfterArchive', () => {
  it('should start the index job after an archive that landed, and say what the archive said', async () => {
    const kicks: string[] = [];
    const offer = kickingAfterArchive(offering({ done: true }), () => void kicks.push('kick'));
    should(await offer.archive('F1')).eql({ done: true });
    should(kicks).eql(['kick']);
  });

  it('should start nothing for an archive that wrote nothing', async () => {
    const kicks: string[] = [];
    const refused: RetentionOutcome = { done: false, why: 'refused', sentence: 'F1 is not closed' };
    const offer = kickingAfterArchive(offering(refused), () => void kicks.push('kick'));
    should(await offer.archive('F1')).eql(refused);
    should(kicks).eql([]);
  });

  it('should keep every other part of the offer', async () => {
    const offer = kickingAfterArchive(offering({ done: true }), () => undefined);
    should(offer.kind).equal('task');
    should(await offer.remove('F1')).eql({ done: true });
  });
});
