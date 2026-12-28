import { describe, expect, test } from 'bun:test';
import { isPointerStep, pointerProblem } from '../../../../daemon/lib/topics/pointer-step.ts';

describe('a step that only sends the owner to another approval', () => {
  test.each([
    'Approve the plan for the shed on your agenda, then tick this',
    'Go and approve ^A12',
    'Please approve ^A12.',
    'Open your agenda and approve the plan',
    'Open ^A9 and say yes',
    '**Approve** the plan in the agenda',
    'First, accept the agenda item of the shed',
    ': , Please: open your agenda :: , and approve the plan',
  ])('is one: %s', words => expect(isPointerStep(words)).toBe(true));

  test.each([
    'Approve the sign-in on your phone',
    'Approve the merge of the pull request',
    'Read the plan on your agenda',
    'Tell me whether to approve ^A12',
    'Accept the agenda of the meeting',
    'Confirm the date with the baker',
    'Approved colours are in ^A12',
  ])('is none: %s', words => expect(isPointerStep(words)).toBe(false));

  test('is looked for in the steps of a todo and the need of a got-it, and in no other item', () => {
    const steps = [{ text: 'Buy paint' }, { text: 'Approve ^A12' }];
    expect(pointerProblem({ type: 'todo', steps })).toBe(
      '"Approve ^A12" only sends the owner to another item, and the Approve on that item is the approval: leave it out and wait for the answer there.',
    );
    expect(pointerProblem({ type: 'got-it', need: 'Approve ^A12, then press Got it.' })).toContain('leave it out');
    expect(pointerProblem({ type: 'todo', steps: steps.slice(0, 1) })).toBeUndefined();
    expect(pointerProblem({ type: 'got-it', need: 'Press Got it.' })).toBeUndefined();
    expect(pointerProblem({ type: 'got-it' })).toBeUndefined();
    expect(pointerProblem({ type: 'choice', need: 'Approve ^A12' })).toBeUndefined();
  });

  test('a long step is quoted short', () => {
    const problem = pointerProblem({ type: 'todo', steps: [{ text: `Approve ^A12 ${'x'.repeat(200)}` }] });
    expect(problem?.length).toBeLessThan(240);
    expect(problem).toContain('…"');
  });
});
