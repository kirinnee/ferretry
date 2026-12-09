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

  test('a step reference is its own card id, the card it sits under (or null) and its ferret; cited like any card, as &F9001', () => {
    const ref = { id: 'F9001', card: 'F8341', ferret: 'f-abc123' };
    should(StepRefSchema.parse(ref)).eql(ref);
    // A ferret with no card records a step under its ferret alone.
    should(StepRefSchema.parse({ ...ref, card: null })).eql({ ...ref, card: null });
    should(StepRefSchema.safeParse({ id: 'F9001', card: 'F8341' }).success).equal(false);
    should(StepRefSchema.safeParse({ id: 'F9001', ferret: 'f-abc123' }).success).equal(false);
    should(StepRefSchema.safeParse({ ...ref, id: 'x' }).success).equal(false);
    should(StepRefSchema.safeParse({ ...ref, card: '&F8341' }).success).equal(false);
    should(StepRefSchema.safeParse({ ...ref, extra: 1 }).success).equal(false);
  });
});
