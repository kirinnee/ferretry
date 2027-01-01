/** What a person reads of each notice Ferretry types to a ferret: the texts come from the code that writes them. */
import { expect, test } from 'bun:test';
import { overQuestionText } from '@ferretry/core-ferrets/contract';
import { restNudgeMessage } from '../../../../../agenda/daemon/lib/rest-nudge.ts';
import {
  agendaNudgeMessage,
  answerNudgeMessage,
  discussionNudgeMessage,
  silentNudgeMessage,
} from '../../../../../agenda/daemon/lib/turn-nudge.ts';
import { refusalNudge, REFUSAL_HINTS, type RefusalKind } from '../../../../../warden/daemon/lib/command-judge.ts';
import { CommandOverrules } from '../../../../../warden/daemon/lib/command-overrules.ts';
import { DONE_ASK_MESSAGE } from '../../../../../warden/daemon/lib/done-check.ts';
import { wardenFixedNudge } from '../../../../../warden/daemon/lib/ferret-sentences.ts';
import { FY_RM_NUDGE } from '../../../../../warden/daemon/lib/fy-rm-hint.ts';
import { idleAlonePush } from '../../../../../warden/daemon/lib/idle-alone.ts';
import { NUDGE_MESSAGES } from '../../../../../warden/daemon/lib/jev.ts';
import { leadMessage } from '../../../../../warden/daemon/lib/lead-report.ts';
import { REFLEX_NUDGE_MESSAGE } from '../../../../../warden/daemon/lib/liveness.ts';
import { jevNudgeMessage } from '../../../../../warden/daemon/lib/remedy.ts';
import { coachMessage } from '../../../../../warden/daemon/lib/request-coaching.ts';
import { ferretryLine } from '../../../../app/composer/ferretry-sender.ts';

const QUESTION = 'Reminder: put the question on the agenda.';
const DECLINED = 'Warden declined a command: it did not run.';
const CHECKED = 'The Warden checked on it.';
const REST = { id: 'A5', title: 'The plan', repliedAt: '2026-10-18T01:00:00.000Z' };

test.each([
  ['a question in the chat alone', agendaNudgeMessage(['Which port?'], { mode: 'interactive' }, 'fy'), QUESTION],
  ['an answer in the chat alone', answerNudgeMessage('fy'), 'Reminder: put the answer on the agenda.'],
  ['a turn that ended without a word', silentNudgeMessage('fy'), 'Reminder: put the result on the agenda.'],
  ['a reply on an item', discussionNudgeMessage(['A5'], 'fy'), 'Reminder: answer on the agenda.'],
  ['a reply that rests', restNudgeMessage([REST as never], 'fy'), 'Reminder: answer on the agenda.'],
  ['a check that is new', '[attention check] Something new.', 'Reminder: look at the agenda.'],
  ['the coach', coachMessage(), QUESTION],
  ['a helper that said nothing', overQuestionText('fy'), 'Reminder: say if it is done or waits.'],
  ['the done check', DONE_ASK_MESSAGE, 'The Warden asked if it is done.'],
  ['the liveness check', REFLEX_NUDGE_MESSAGE, 'The Warden asked if it still works.'],
  ['a check with a flag', wardenFixedNudge('agent_frozen'), CHECKED],
  ['a check without one', wardenFixedNudge(undefined), CHECKED],
  ...Object.values(NUDGE_MESSAGES).map(text => ['a push that was chosen', jevNudgeMessage(text), CHECKED] as const),
  ['a turn that is over', idleAlonePush('fy', false, 'otis'), CHECKED],
  ['a turn the service cut off', idleAlonePush('fy', true), 'An error of the service cut off its last turn.'],
  ...(Object.keys(REFUSAL_HINTS) as RefusalKind[]).map(
    kind => ['a declined command', refusalNudge(kind), DECLINED] as const,
  ),
  ['a declined rm', FY_RM_NUDGE, DECLINED],
  ['tasks that stand still', 'Tasks of yours stand still:\n- &F1: it has not moved.', 'Reminder: move its task on.'],
])(
  '%s speaks to the ferret: one short sentence that ends, the words of the notice behind Show',
  (_name, text, says) => {
    expect(ferretryLine(text)).toEqual({ line: says, more: text });
    // One line beside its part's name on the narrowest phone.
    expect(says.length).toBeLessThanOrEqual(46);
    expect(says).toEndWith('.');
  },
);

test('the command the owner allowed in the Warden stands behind Show, as long as it is', async () => {
  const typed: string[] = [];
  let rows: object = {};
  const overrules = new CommandOverrules({
    store: {
      read: async () => rows,
      write: async (next: object) => {
        rows = next;
      },
    },
    nowMs: () => 1_000,
    monotonicMs: () => 1,
    id: () => 'once',
    launch: async () => 'L1',
    digest: async (command: string) => command,
    mask: async (command: string) => command,
    tell: async (_ferret: string, text: string) => typed.push(text) > 0,
  } as never);
  await overrules.remember('s1', 'L1', 'git push origin main', false, overrules.generation('s1'));
  await overrules.allow('once');
  expect(ferretryLine(typed[0] as string)).toEqual({ line: 'The owner allowed a command once.', more: typed[0] });
});

const HAPPENED = 'wren was not moved from one login to the other, although its login is at its usage limit.';
const WHY = 'The two logins do not both allow automatic moves, so the Warden asked the owner to approve this one.';

test('a report to a lead stands with what happened and why, whole; the steps and their commands are behind Show', () => {
  const text = leadMessage({
    kind: 'move_rejected',
    ferret: { id: 's-1', name: 'wren' },
    happened: HAPPENED,
    why: WHY,
    options: [{ label: 'Stop it', commands: ['fy stop s-1'] }],
  } as never);
  expect(ferretryLine(text)).toEqual({
    line: `Warden notice about your ferret wren (s-1): ${HAPPENED}\nWhy: ${WHY}`,
    more: text,
  });
});

test('a notice nobody listed stands whole, however long: what is new is never hidden and never cut', () => {
  const long = 'This was not done, and here is why. '.repeat(30).trim();
  expect(ferretryLine(long)).toEqual({ line: long });
  expect(ferretryLine('One.\nTwo.')).toEqual({ line: 'One.\nTwo.' });
});

test.each([
  ['a list', 'Two things are stuck:\n- one\n- two', 'Two things are stuck:'],
  ['a line that leads over to a list', 'It stopped.\nWhat you can do:\n1. Wait.', 'It stopped.'],
  ['marked lines', 'It is done.\n> made it', 'It is done.'],
  ['a fence', 'It is done.\n```\nmade it\n```', 'It is done.'],
  ['a second paragraph', 'You were resumed.\n\nYour task: the plan.', 'You were resumed.'],
])('%s is no sentence and stands behind Show', (_name, text, line) => {
  expect(ferretryLine(text)).toEqual({ line, more: text });
});
