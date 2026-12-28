import { describe, it } from 'bun:test';
import should from 'should';
import { MOVES_PER_LOOK, MoveLimiter } from '../../daemon/lib/move-limiter.ts';

describe('the one limiter of a look', () => {
  it('should have room for exactly three moves, and count them per target login', () => {
    const limiter = new MoveLimiter();
    should(MOVES_PER_LOOK).equal(3);
    should(limiter.room()).equal(true);
    limiter.take('claude-b-wrapper');
    limiter.take('claude-b-wrapper');
    limiter.take('claude-c-wrapper');
    should(limiter.placed('claude-b-wrapper')).equal(2);
    should(limiter.placed('claude-c-wrapper')).equal(1);
    should(limiter.placed('claude-d-wrapper')).equal(0);
    should(limiter.room()).equal(false);
  });

  it('should allow one question per source login in a look, and every one again in the next look', () => {
    const limiter = new MoveLimiter();
    should(limiter.mayAsk('claude-a-wrapper')).equal(true);
    limiter.asking('claude-a-wrapper');
    should(limiter.mayAsk('claude-a-wrapper')).equal(false);
    should(limiter.mayAsk('claude-b-wrapper')).equal(true);
    limiter.take('claude-b-wrapper');
    limiter.begin();
    should(limiter.mayAsk('claude-a-wrapper')).equal(true);
    should(limiter.room()).equal(true);
    should(limiter.placed('claude-b-wrapper')).equal(0);
  });
});
