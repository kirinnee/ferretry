import { test } from 'bun:test';
import should from 'should';
import { stepBackLine } from '../../../../contract/index.ts';

test('the line on the task’s page is the owner’s sentence', () => {
  should(stepBackLine(3, { decision: 'redesign', invariant: 'one owner per row' })).equal(
    'Stepped back after round 3: redesign, invariant: one owner per row',
  );
});
