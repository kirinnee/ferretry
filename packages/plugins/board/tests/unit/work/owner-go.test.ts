import { describe, expect, test } from 'bun:test';
import { leaveNote, type Task, type TaskId } from '../../../contract/index.ts';
import { claimedGo, leaveIn, messageWith, quotesIn, saysGo } from '../../../daemon/lib/work/owner-go.ts';
import { correctedWork } from '../../../daemon/lib/work/stage-correction.ts';
import { stagedWork } from '../../../daemon/lib/work/stage-rules.ts';
import { APPROVED_SPEC, workTask, workWorld } from '../../support/work.ts';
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
    ['no plan needed', true],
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
    ['no plan', 'Show the time first. No plan, please.', 'No plan, please.'],
    ['just do it', 'ok just do it', 'ok just do it'],
    ['no plan', 'just do it, no plan', 'just do it, no plan'],
    ['just fix it', 'the button is broken, just fix it', 'the button is broken, just fix it'],
    ['just do it, no plan', 'Just do it.\nNo plan!', 'Just do it. No plan!'],
    ['no plan', 'Why is there no plan? Fine, no plan then.', 'Fine, no plan then.'],
    ['without a plan', 'You can build it without a plan', 'You can build it without a plan'],
    ['skip the plan', 'I do not need a plan for this, skip the plan', 'I do not need a plan for this, skip the plan'],
    ['no plan needed', 'no plan needed', 'no plan needed'],
    ['no plan', 'ok, small thing, no plan for this one', 'ok, small thing, no plan for this one'],
    ['no plan', 'ok no plan, go', 'ok no plan, go'],
    ['skip the plan', 'skip the plan for this one', 'skip the plan for this one'],
    ['just build it', 'yes just build it please', 'yes just build it please'],
    ['no plan', 'the badge is blue now, just do it, no plan', 'the badge is blue now, just do it, no plan'],
  ])('"%s" in "%s" is his leave, read as the whole sentence', (quote, message, whole) => {
    expect(leaveIn(quote, message)).toBe(whole);
  });

  test.each([
    // His own rule, and the pieces of it a ferret might pick.
    ['without a plan', 'nothing starts without a plan'],
    ['without a plan', 'no work without a plan'],
    ['without a plan', 'everything built without a plan is bad'],
    ['without a plan', 'work without a plan gets thrown away'],
    ['without a plan', 'ferrets that start without a plan annoy me'],
    ['skip the plan', 'skip the plan and you are fired'],
    ['without a plan', 'fix the one without a plan'],
    ['without a plan', 'you built it without a plan'],
    ['without a plan', 'You started without a plan again.'],
    ['without a plan', 'this was built without a plan, that is bad'],
    ['without a plan', 'I hate it when ferrets build without a plan'],
    ['without a plan', 'building without a plan is how we got the last mess'],
    ['without a plan', 'refuse work without a plan'],
    ['no plan', 'no plan yet'],
    ['no plan', 'still no plan!'],
    ['no plan', 'no plan here, please add one'],
    ['no plan', 'again no plan'],
    ['no plan', 'no plan = no work'],
    ['no plan', 'no plan, no work'],
    ['skip the plan', 'ferrets always skip the plan, that is wrong'],
    ['skip the plan', 'you skip the plan every time'],
    ['just fix it', 'you always just fix it, I want to see it'],
    ['just do it', 'they just do it and I find out later'],
    ['just do it', 'just do it as we agreed in the document'],
    ['just do it', 'Just do it for the button. The sign-in needs my look'],
    ['just do it', 'just do it, but show me the design'],
    ['no plan', 'No plan please. Ask me about the colours though'],
    ['no plan', 'make the badge blue, no plan'],
    ['no plan', 'do NOT start with no plan'],
    ['no plan', 'you have no plan for this. write it first'],
    ['no plan', 'you have no plan for this'],
    ['no plan', 'i see no plan, please write one'],
    ['just do it', 'you cant just do it without asking'],
    ['just do it', "you can't just do it"],
    ['just do it', 'you can’t just do it'],
    ['just build it', 'plan first, then just build it'],
    ['just build it', 'Plan first. Then just build it.'],
    ['just build it', 'just build it. but show me the plan'],
    ['just build it', 'just build it once I approved'],
    ['just do it', 'nothing starts without a plan. just do it'],
    ['just do it', 'just do it. wait, not yet'],
    ['just do it', 'never start without my yes. just do it'],
    ['just do it', 'just do it. No.'],
    ['just do it', 'just do it if it is small'],
    ['no plan', 'why is there no plan?'],
    ['no plan', 'There is no plan yet, so write one.'],
    ['just do it', 'Should I say just do it?'],
    ['just do it', 'show me the time first'],
  ])('"%s" in "%s" is none', (quote, message) => {
    expect(leaveIn(quote, message)).toBeUndefined();
  });

  test('only a make or an act task before work with no yes needs it', () => {
    const triaged = { triage: triage() };
    expect(claimedGo(workTask({ stage: 'triage', ...triaged }), 'work', REASON)).toBe('just do it, no plan');
    expect(claimedGo(workTask({ stage: 'triage', ...triaged }), 'spec', REASON)).toBeUndefined();
    expect(claimedGo(workTask({ stage: 'triage', ...triaged }), 'work', 'it is "small"')).toBeUndefined();
    expect(claimedGo(workTask({ stage: 'spec', ...triaged, spec: APPROVED_SPEC }), 'work', REASON)).toBeUndefined();
    expect(claimedGo(workTask({ kind: 'act', stage: 'triage', ...triaged }), 'work', REASON)).toBe(
      'just do it, no plan',
    );
    expect(claimedGo(workTask({ kind: 'find-out', stage: 'triage', ...triaged }), 'work', REASON)).toBeUndefined();
    expect(claimedGo(workTask({ stage: 'built', ...triaged }), 'work', REASON)).toBeUndefined();
  });
});

/** The move once his words were found in what he wrote. */
const startedOnHisWord = (task: Task, reason: string) =>
  correctedWork(task, { stage: 'work', reason }, NOW, { leave: true });

describe('the move on his word', () => {
  test.each(['triage', 'spec'] as const)('from %s straight to work, with no plan and no quick mark', stage => {
    const begun = startedOnHisWord(workTask({ stage, triage: triage() }), REASON);
    if (!begun.ok) throw new Error(begun.error.message);
    expect(begun.value).toMatchObject({ from: stage, to: 'work', reason: REASON });
    expect(begun.value.work.stage).toBe('work');
    expect(begun.value.work.spec).toBeUndefined();
    expect(begun.value.work.triage?.quick).toBeUndefined();
  });

  test('an act begins on his word too, and is done without a milestone', () => {
    const act = workTask({ kind: 'act', stage: 'triage', triage: triage({ kind: 'act' }) });
    const begun = startedOnHisWord(act, REASON);
    if (!begun.ok) throw new Error(begun.error.message);
    expect(stagedWork({ ...act, work: begun.value.work }, { stage: 'done' }, NOW).ok).toBe(true);
  });

  test('a plan he had not answered yet stays on the task, still without a yes', () => {
    const { approved: _yes, ...waiting } = APPROVED_SPEC;
    const begun = startedOnHisWord(workTask({ stage: 'spec', triage: triage(), spec: waiting }), REASON);
    expect(begun.ok && begun.value.work.spec).toEqual(waiting);
  });

  test('through the door: it begins without his yes, the waiting plan stays without a yes, and what follows is told once', async () => {
    const { approved: _yes, ...waiting } = APPROVED_SPEC;
    const begun: string[] = [];
    const id = 'F1' as TaskId;
    const world = workWorld(
      [workTask({ stage: 'spec', triage: triage(), spec: waiting }, { id, owner: 'lead', assignee: 'lead' })],
      { beforeMove: async () => async task => void begun.push(`${task.id} ${task.work.stage}`) },
    );
    await world.work.move(id, { stage: 'work', reason: REASON }, { kind: 'ferret', ferret: 'lead' });
    const task = world.store.cards.get(id);
    expect(task?.work.stage).toBe('work');
    expect(task?.work.spec?.approved).toBeUndefined();
    expect(begun).toEqual(['F1 work']);
  });

  test('the history shows his sentence, and a very long one cut', () => {
    expect(leaveNote('ok just do it, no plan')).toBe(
      'the owner\'s own words, taken as his leave to begin without a plan: "ok just do it, no plan"',
    );
    expect(leaveNote('a'.repeat(5_000)).length).toBeLessThan(1_200);
  });

  test('a wait does not stop it, it is named; one nobody triaged goes too, and says so', () => {
    const waits = correctedWork(
      workTask({ stage: 'triage', triage: triage() }),
      { stage: 'work', reason: REASON },
      NOW,
      {
        leave: true,
        waiting: [{ ref: { id: 'F9' } }],
      },
    );
    expect(waits.ok && waits.value.notes.join()).toContain('F9');
    const bare = startedOnHisWord(workTask({ stage: 'triage' }), REASON);
    expect(bare.ok && [bare.value.work.stage, ...bare.value.without].join()).toContain('work,a triage');
  });
});
