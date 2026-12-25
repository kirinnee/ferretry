import { describe, expect, test } from 'bun:test';
import { NO_HOLDS } from '../../../daemon/lib/work/holds.ts';
import {
  claimedGo,
  meansGo,
  messageWith,
  quotesIn,
  saysGo,
  startedOnHisWord,
} from '../../../daemon/lib/work/owner-go.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const NOW = '2026-12-24T12:00:00.000Z';
const REASON = 'the owner said: "just do it, no plan"';

describe('what counts as his "no plan"', () => {
  test('the quotes of a reason, straight and curly', () => {
    expect(quotesIn('he said "no plan" and “just do it”')).toEqual(['no plan', 'just do it']);
    expect(quotesIn('it is small')).toEqual([]);
  });

  test.each([
    ['just do it, no plan', true],
    ['Skip the plan please', true],
    ['build it without a plan', true],
    ["I don't need a spec for this", true],
    ['show the time first', false],
    ['go on', false],
    ['the plan is fine', false],
  ])('%s', (quote, expected) => {
    expect(saysGo(quote)).toBe(expected);
  });

  test('it has to stand in a message of his, by its words, and not after a "do not"', () => {
    const his = 'Show the time first. Just do it - no plan!';
    expect(messageWith('just do it, no plan', ['hello', his])).toBe(his);
    expect(messageWith('just do it, no plan', ['Show the time first.'])).toBeUndefined();
    expect(messageWith('just do it', ['Please do not just do it, ask me.'])).toBeUndefined();
    expect(messageWith('just do it', ["don't just do it"])).toBeUndefined();
    expect(messageWith('no plan', ['there is no planet'])).toBeUndefined();
    expect(messageWith('', ['anything'])).toBeUndefined();
  });

  test.each([
    ['no plan', 'Show the time first. No plan, please.', true],
    ['just do it', 'just do it', true],
    ['just do it, no plan', 'Just do it.\nNo plan!', true],
    ['no plan', 'why is there no plan?', false],
    ['no plan', 'There is no plan yet, so write one.', false],
    ['no plan', 'Why is there no plan? Fine, no plan then.', true],
    ['just do it', 'Should I say just do it?', false],
  ])('"%s" in "%s" is a wish: %p', (quote, message, expected) => {
    expect(meansGo(quote, message)).toBe(expected);
  });

  test('only a make task before work with no yes needs it', () => {
    const triaged = { triage: triage() };
    expect(claimedGo(workTask({ stage: 'triage', ...triaged }), 'work', REASON)).toBe('just do it, no plan');
    expect(claimedGo(workTask({ stage: 'triage', ...triaged }), 'spec', REASON)).toBeUndefined();
    expect(claimedGo(workTask({ stage: 'triage', ...triaged }), 'work', 'it is "small"')).toBeUndefined();
    expect(claimedGo(workTask({ stage: 'spec', ...triaged, spec: APPROVED_SPEC }), 'work', REASON)).toBeUndefined();
    expect(claimedGo(workTask({ kind: 'act', stage: 'triage', ...triaged }), 'work', REASON)).toBeUndefined();
    expect(claimedGo(workTask({ stage: 'built', ...triaged }), 'work', REASON)).toBeUndefined();
  });
});

describe('the move on his word', () => {
  test.each(['triage', 'spec'] as const)('from %s straight to work, with no plan and no quick mark', stage => {
    const begun = startedOnHisWord(workTask({ stage, triage: triage() }), REASON, NOW, [], NO_HOLDS);
    if (!begun.ok) throw new Error(begun.error.message);
    expect(begun.value).toMatchObject({ from: stage, to: 'work', reason: REASON });
    expect(begun.value.work.stage).toBe('work');
    expect(begun.value.work.spec).toBeUndefined();
    expect(begun.value.work.triage?.quick).toBeUndefined();
  });

  test('a plan he had not answered yet stays on the task, still without a yes', () => {
    const { approved: _yes, ...waiting } = APPROVED_SPEC;
    const begun = startedOnHisWord(
      workTask({ stage: 'spec', triage: triage(), spec: waiting }),
      REASON,
      NOW,
      [],
      NO_HOLDS,
    );
    expect(begun.ok && begun.value.work.spec).toEqual(waiting);
  });

  test('it lifts nothing else: a wait still holds the task, and one nobody triaged is triaged first', () => {
    const blocked = startedOnHisWord(
      workTask({ stage: 'triage', triage: triage() }),
      REASON,
      NOW,
      [{ ref: { id: 'F9' } }],
      NO_HOLDS,
    );
    expect(!blocked.ok && blocked.error.message).toContain('F9');
    const bare = startedOnHisWord(workTask({ stage: 'triage' }), REASON, NOW, [], NO_HOLDS);
    expect(!bare.ok && bare.error.message).toContain('fy task triage');
  });
});
