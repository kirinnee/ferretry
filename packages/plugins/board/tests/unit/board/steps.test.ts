import { describe, test } from 'bun:test';
import should from 'should';
import { isStep, STEP_VISIBILITY, StepRefSchema } from '../../../contract/index.ts';

describe('steps', () => {
  test('a step is a card with visibility private', () => {
    should(STEP_VISIBILITY).equal('private');
    should(isStep({ visibility: 'private' })).equal(true);
    should(isStep({ visibility: 'public' })).equal(false);
    // Absent reads by the daemon's own default rule, which is not this contract's to guess: not a step.
    should(isStep({})).equal(false);
  });

  test('a step reference is its own card id and the card it sits under; a step is cited like any card, as &F9001', () => {
    should(StepRefSchema.parse({ id: 'F9001', parent: 'F8341' })).eql({ id: 'F9001', parent: 'F8341' });
    should(StepRefSchema.safeParse({ id: 'F9001' }).success).equal(false);
    should(StepRefSchema.safeParse({ id: 'x', parent: 'F8341' }).success).equal(false);
    should(StepRefSchema.safeParse({ id: 'F9001', parent: '&F8341' }).success).equal(false);
    should(StepRefSchema.safeParse({ id: 'F9001', parent: 'F8341', extra: 1 }).success).equal(false);
  });
});
