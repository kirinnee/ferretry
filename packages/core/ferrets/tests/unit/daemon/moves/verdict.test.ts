import { describe, it } from 'bun:test';
import should from 'should';
import { verdictBlocksMove, worstVerdict } from '../../../../contract/command-safety/verdict.ts';

describe('move verdict policy', () => {
  it('should rank destructive work above unknown and safe work', () => {
    // Act
    const verdict = worstVerdict(['safe_to_kill', 're_armable', 'unknown', 'destructive_to_interrupt']);

    // Assert
    should(verdict).equal('destructive_to_interrupt');
  });

  it('should refuse unclassified or destructive work by default', () => {
    // Act + Assert
    should(verdictBlocksMove('safe_to_kill')).be.false();
    should(verdictBlocksMove('re_armable')).be.false();
    should(verdictBlocksMove('unknown')).be.true();
    should(verdictBlocksMove('destructive_to_interrupt')).be.true();
  });
});
